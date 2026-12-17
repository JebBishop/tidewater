import { Vector2 } from '../engine/index.js';
import { UniformBlock, ShaderModule } from '../engine/webgpu.js';

// Patches of sea fog drifting with the wind: a low layer (exponential with height) whose cover is a
// thresholded two-octave value noise in the horizontal, scrolling downwind. AirHaze integrates it
// along every view ray (fogBanksDepth) and blends toward a grey of the horizon sky. The same noise
// runs on the CPU (coverAt / visibilityFactor) for the escorts' lookouts.
//
// WGSL (this.module, prefix fogBanks):
//   fn fogBanksCover( xz: vec2f ) -> f32                       0..1 fog cover at xz
//   fn fogBanksDepth( cam: vec3f, dir: vec3f, dist: f32 ) -> f32   optical depth along a ray
export class FogBanks {

	constructor() {

		this.uniforms = new UniformBlock( 'FogBanksParams', {
			offset: [ 'vec2f', new Vector2() ], // drift (m)
			scale: [ 'f32', 1 / 1100 ], // noise cycles per metre
			threshold: [ 'f32', 0.62 ], // lower: more of the sea is fogged
			density: [ 'f32', 0.006 ], // extinction inside a bank at sea level (1/m)
			height: [ 'f32', 70 ], // layer scale height (m)
		}, { label: 'fog banks' } );
		const U = this.uniforms.fields;
		this.offset = U.offset;
		this.scale = U.scale;
		this.threshold = U.threshold;
		this.density = U.density;
		this.height = U.height;
		this.wind = new Vector2( 2.2, 1.4 ); // drift (m/s)

		this.module = new ShaderModule( {
			name: 'fogBanks',
			uniforms: this.uniforms,
			uniformName: 'fogBanks',
			code: /* wgsl */`
fn fogBanksHash( p: vec2f ) -> f32 { return fract( sin( dot( p, vec2f( 127.1, 311.7 ) ) ) * 43758.5453 ); }
fn fogBanksNoise( p: vec2f ) -> f32 {
	let i = floor( p ); let f = fract( p );
	let u = f * f * ( 3.0 - 2.0 * f );
	let a = fogBanksHash( i ); let b = fogBanksHash( i + vec2f( 1.0, 0.0 ) );
	let c = fogBanksHash( i + vec2f( 0.0, 1.0 ) ); let d = fogBanksHash( i + vec2f( 1.0, 1.0 ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
fn fogBanksCover( xz: vec2f ) -> f32 {
	let p = ( xz - fogBanks.offset ) * fogBanks.scale;
	let n = fogBanksNoise( p ) * 0.65 + fogBanksNoise( p * 2.3 + vec2f( 17.0, 5.0 ) ) * 0.35;
	return smoothstep( fogBanks.threshold, fogBanks.threshold + 0.2, n );
}
fn fogBanksDepth( cam: vec3f, dir: vec3f, dist: f32 ) -> f32 {
	if ( fogBanks.density <= 0.0 ) { return 0.0; }
	let tMax = min( dist, 9000.0 );
	var tau = 0.0;
	for ( var i = 0; i < 14; i++ ) {
		let u = ( f32( i ) + 0.5 ) / 14.0;
		let t = u * u * tMax;
		let dt = u * ( 2.0 / 14.0 ) * tMax;
		let P = cam + dir * t;
		if ( P.y > fogBanks.height * 5.0 ) { break; }
		tau += fogBanksCover( P.xz ) * exp( - max( P.y, 0.0 ) / fogBanks.height ) * dt;
	}
	return tau * fogBanks.density;
}
`,
		} );

	}

	update( dt ) {

		this.offset.value.addScaledVector( this.wind, dt );

	}

	// ---- CPU mirror

	_hash( x, y ) {

		const s = Math.sin( x * 127.1 + y * 311.7 ) * 43758.5453;
		return s - Math.floor( s );

	}

	_noise( x, y ) {

		const ix = Math.floor( x ), iy = Math.floor( y );
		const fx = x - ix, fy = y - iy;
		const ux = fx * fx * ( 3 - 2 * fx ), uy = fy * fy * ( 3 - 2 * fy );
		const a = this._hash( ix, iy ), b = this._hash( ix + 1, iy ), c = this._hash( ix, iy + 1 ), d = this._hash( ix + 1, iy + 1 );
		return ( a + ( b - a ) * ux ) * ( 1 - uy ) + ( c + ( d - c ) * ux ) * uy;

	}

	coverAt( x, z ) {

		const o = this.offset.value, s = this.scale.value;
		const px = ( x - o.x ) * s, py = ( z - o.y ) * s;
		const n = this._noise( px, py ) * 0.65 + this._noise( px * 2.3 + 17, py * 2.3 + 5 ) * 0.35;
		const t = this.threshold.value;
		const k = Math.min( 1, Math.max( 0, ( n - t ) / 0.2 ) );
		return k * k * ( 3 - 2 * k );

	}

	// Transmittance of the fog along the sea-level line from a to b (Vector3-like, uses x / z).
	transmittance( a, b ) {

		const dx = b.x - a.x, dz = b.z - a.z;
		const L = Math.hypot( dx, dz );
		const n = 10;
		let tau = 0;
		for ( let i = 0; i < n; i ++ ) {

			const u = ( i + 0.5 ) / n;
			tau += this.coverAt( a.x + dx * u, a.z + dz * u ) * L / n;

		}

		return Math.exp( - tau * this.density.value );

	}

}
