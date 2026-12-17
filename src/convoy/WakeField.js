import { Vector2 } from '../engine/index.js';
import { UniformBlock, Texture, StorageBuffer, ShaderModule, ComputeKernel, commonModule } from '../engine/webgpu.js';

const N = 2048; // cells per side
const CELL = 2.0; // m
const SIZE = N * CELL; // window (m)
const MAX_STAMPS = 256;

const f = ( x ) => {

	const s = String( x );
	return /[.e]/.test( s ) ? s : s + '.0';

};

// Foam and bubbles left on the open sea: torpedo tracks, ship wakes, explosion and depth-charge
// boils. A 2048^2 grid (2 m cells, 4 km) that follows the submarine, addressed toroidally like the
// island's WakeSim (world cell c lives in texel c mod N), so it scrolls without moving data.
//
// Each frame: the CPU queues "stamps" (capsules: segment p0 -> p1, radius, foam, aeration); one
// dispatch paints them into the state (max blend), a second diffuses and decays the state into the
// other buffer (a track widens and fades like a real bubble trail) and writes the display texture.
//
// It plugs into WaterSurface as `surface.wake` (same WGSL interface as WakeSim, prefix `wake`):
//   fn wakeDisplacement( xz: vec2f ) -> vec3f   (zero: bubble tracks do not lift the surface)
//   struct WakeFrag { slopes: vec2f, foam: f32, aeration: f32 }
//   fn wakeFragment( xz: vec2f ) -> WakeFrag
// The surface shades the foam (pattern, lace) and the aeration (milky bubble water).
export class WakeField {

	constructor() {

		this.kernelParams = new UniformBlock( 'WakeFieldKernel', {
			origin: [ 'vec2f', new Vector2() ], // min corner (cells)
			prev: [ 'vec2f', new Vector2() ],
			decay: [ 'vec2f', new Vector2( 1, 1 ) ], // per-step factors (foam, aeration)
			diffuse: [ 'f32', 0.05 ],
			reset: [ 'f32', 1 ],
			count: [ 'u32', 0 ],
		}, { label: 'wake field kernel' } );
		this.readerParams = new UniformBlock( 'WakeFieldParams', {
			center: [ 'vec2f', new Vector2() ], // window centre (m)
			gain: [ 'f32', 1 ],
		}, { label: 'wake field' } );

		this.foamLife = 55; // s (e-folding)
		this.aerLife = 80;

		this.stateA = new StorageBuffer( { label: 'wakeFieldA', count: N * N, type: 'u32' } ); // pack2x16float( foam, aeration )
		this.stateB = new StorageBuffer( { label: 'wakeFieldB', count: N * N, type: 'u32' } );
		this.stampBuf = new StorageBuffer( { label: 'wakeFieldStamps', count: MAX_STAMPS * 2, type: 'vec4f' } );
		this.stampData = new Float32Array( MAX_STAMPS * 8 );
		this.nStamps = 0;
		this.display = new Texture( { label: 'wakeFieldDisplay', width: N, height: N, format: 'rgba16float', usage: [ 'sample', 'storage' ], sampler: 'linearRepeat' } );

		this._build();
		this.center = new Vector2();
		this.origin = null;
		this.flip = 0;

	}

	// Queue a capsule from (x0, z0) to (x1, z1). Values are maxed into the field.
	stamp( x0, z0, x1, z1, radius, foam, aeration = foam ) {

		if ( this.nStamps >= MAX_STAMPS ) return;
		const o = this.nStamps * 8, d = this.stampData;
		d[ o ] = x0; d[ o + 1 ] = z0; d[ o + 2 ] = x1; d[ o + 3 ] = z1;
		d[ o + 4 ] = radius; d[ o + 5 ] = foam; d[ o + 6 ] = aeration; d[ o + 7 ] = 0;
		this.nStamps ++;

	}

	disc( x, z, radius, foam, aeration = foam ) {

		this.stamp( x, z, x, z, radius, foam, aeration );

	}

	_build() {

		const common = /* wgsl */`
const WF_N: i32 = ${ N };
const WF_CELL: f32 = ${ f( CELL ) };
fn wfMod( a: vec2i ) -> vec2i { return ( ( a % WF_N ) + WF_N ) % WF_N; }
fn wfIndex( t: vec2i ) -> i32 { return t.y * WF_N + t.x; }
`;
		const mk = ( src, dst ) => {

			const mod = new ShaderModule( {
				name: 'wakeFieldSim',
				deps: [ commonModule ],
				uniforms: this.kernelParams,
				uniformName: 'wfk',
				bindings: {
					wfSrc: { storage: src, access: 'read_write' },
					wfDst: { storage: dst, access: 'read_write' },
					wfStamps: { storage: this.stampBuf, access: 'read' },
				},
				code: common,
			} );
			const stampK = new ComputeKernel( {
				label: 'Wake Field Stamps',
				modules: [ mod ],
				workgroupSize: [ 64, 1, 1 ],
				code: /* wgsl */`
@compute @workgroup_size( WG_X, 1, 1 )
fn main( @builtin( workgroup_id ) wid: vec3u, @builtin( local_invocation_index ) li: u32 ) {
	if ( wid.x >= wfk.count ) { return; }
	let a = wfStamps[ wid.x * 2u ];
	let b = wfStamps[ wid.x * 2u + 1u ];
	let p0 = a.xy; let p1 = a.zw; let r = max( b.x, 0.5 );
	let mn = vec2i( floor( ( min( p0, p1 ) - r ) / WF_CELL ) );
	let mx = vec2i( ceil( ( max( p0, p1 ) + r ) / WF_CELL ) );
	let size = clamp( mx - mn + 1, vec2i( 1 ), vec2i( 96 ) );
	let total = size.x * size.y;
	let o = vec2i( wfk.origin );
	let seg = p1 - p0;
	let len2 = max( dot( seg, seg ), 1e-6 );
	for ( var i = i32( li ); i < total; i += 64 ) {
		let c = mn + vec2i( i % size.x, i / size.x );
		let rel = c - o;
		if ( any( rel < vec2i( 0 ) ) || any( rel >= vec2i( WF_N ) ) ) { continue; }
		let w = ( vec2f( c ) + 0.5 ) * WF_CELL;
		let h = clamp( dot( w - p0, seg ) / len2, 0.0, 1.0 );
		let d = length( w - p0 - seg * h );
		let k = 1.0 - smoothstep( r * 0.35, r, d );
		if ( k <= 0.0 ) { continue; }
		let idx = wfIndex( wfMod( c ) );
		let v = unpack2x16float( wfSrc[ idx ] );
		wfSrc[ idx ] = pack2x16float( min( max( v, b.yz * k ), vec2f( 2.0 ) ) );
	}
}
`,
			} );
			const stepK = new ComputeKernel( {
				label: 'Wake Field Step',
				modules: [ mod ],
				bindings: { wfDisplay: { storageTexture: this.display, access: 'write' } },
				workgroupSize: [ 8, 8, 1 ],
				code: /* wgsl */`
fn wfLoad( t: vec2i ) -> vec2f { return unpack2x16float( wfSrc[ wfIndex( wfMod( t ) ) ] ); }
@compute @workgroup_size( WG_X, WG_Y, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3u ) {
	let t = vec2i( gid.xy );
	if ( any( t >= vec2i( WF_N ) ) ) { return; }
	let o = vec2i( wfk.origin ); let p = vec2i( wfk.prev );
	// world cell of this texel in the current and in the previous window: a texel that changed
	// owner (the window scrolled over it) starts empty
	let wc = o + wfMod( t - o );
	let wp = p + wfMod( t - p );
	var v = vec2f( 0.0 );
	if ( wfk.reset < 0.5 && all( wc == wp ) ) {
		let c = wfLoad( t );
		let avg = ( wfLoad( t + vec2i( 1, 0 ) ) + wfLoad( t - vec2i( 1, 0 ) ) + wfLoad( t + vec2i( 0, 1 ) ) + wfLoad( t - vec2i( 0, 1 ) ) ) * 0.25;
		v = mix( c, avg, wfk.diffuse ) * wfk.decay;
		v = select( v, vec2f( 0.0 ), v < vec2f( 0.002 ) );
	}
	wfDst[ wfIndex( t ) ] = pack2x16float( v );
	textureStore( wfDisplay, t, vec4f( v, 0.0, 1.0 ) );
}
`,
			} );
			return { stampK, stepK };

		};

		this.kernels = [ mk( this.stateA, this.stateB ), mk( this.stateB, this.stateA ) ];

		this.module = new ShaderModule( {
			name: 'wakeField',
			deps: [ commonModule ],
			uniforms: this.readerParams,
			uniformName: 'wakeFieldParams',
			bindings: { wakeFieldTex: { texture: this.display } },
			code: /* wgsl */`
struct WakeFrag { slopes: vec2f, foam: f32, aeration: f32 }
fn wakeDisplacement( xz: vec2f ) -> vec3f { return vec3f( 0.0 ); }
fn wakeSample( xz: vec2f ) -> vec2f {
	let rel = abs( xz - wakeFieldParams.center );
	let edge = ${ f( SIZE / 2 ) } - max( rel.x, rel.y );
	if ( edge < 8.0 ) { return vec2f( 0.0 ); }
	return textureSampleLevel( wakeFieldTex, smpLinearRepeat, xz / ${ f( SIZE ) }, 0.0 ).xy * smoothstep( 8.0, 120.0, edge ) * wakeFieldParams.gain;
}
fn wakeFragment( xz: vec2f ) -> WakeFrag {
	var o: WakeFrag;
	let s = wakeSample( xz );
	o.slopes = vec2f( 0.0 );
	o.foam = min( s.x * 1.5, 1.2 ); // fresh bubble tracks read as white water, even at a periscope's grazing angle
	o.aeration = s.y * 0.6;
	return o;
}
`,
		} );

	}

	// Window follows (x, z); dt advances decay / diffusion; the queued stamps are applied first.
	update( dt, x, z ) {

		const K = this.kernelParams.fields;
		const ox = Math.floor( x / CELL ) - N / 2, oz = Math.floor( z / CELL ) - N / 2;
		if ( ! this.origin ) {

			this.origin = new Vector2( ox, oz );
			K.reset.value = 1;

		} else K.reset.value = 0;

		K.prev.value.copy( this.origin );
		// scroll in steps of 16 cells (fewer texels change owner)
		if ( Math.abs( ox - this.origin.x ) >= 16 || Math.abs( oz - this.origin.y ) >= 16 ) this.origin.set( ox, oz );
		K.origin.value.copy( this.origin );
		this.readerParams.fields.center.value.set( ( this.origin.x + N / 2 ) * CELL, ( this.origin.y + N / 2 ) * CELL );
		const h = Math.max( dt, 0 );
		K.decay.value.set( Math.exp( - h / this.foamLife ), Math.exp( - h / this.aerLife ) );
		K.diffuse.value = Math.min( 0.5, h * 0.9 );
		K.count.value = this.nStamps;

		const k = this.kernels[ this.flip ];
		if ( this.nStamps > 0 ) {

			this.stampBuf.write( this.stampData.subarray( 0, this.nStamps * 8 ) );
			k.stampK.dispatch( this.nStamps );

		}

		k.stepK.dispatch( k.stepK.groups( N, N ) );
		this.flip ^= 1;
		this.nStamps = 0;

	}

}

export const WAKE_FIELD = { N, CELL, SIZE };
