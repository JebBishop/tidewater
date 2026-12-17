import { BufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, Mesh, Vector3 } from '../engine/index.js';
import { Material } from '../engine/render/Material.js';
import { commonModule } from '../engine/render/wgsl/common.js';
import { LAYERS } from '../engine/render/SceneRenderer.js';

// Camera-facing puffs simulated on the CPU: smoke, fire, flashes, water columns and spray from
// explosions and shell splashes, bubbles under water. Two instanced quads meshes in the late
// (transparent) pass: alpha-blended (smoke, water, bubbles), sorted back to front, and additive
// (fire, flashes).

export const P = { SMOKE: 0, WATER: 1, FIRE: 2, FLASH: 3, BUBBLE: 4, STEAM: 5 };
const ADDITIVE = [ false, false, true, true, false, false ];

const MAX = 4096;

class Pool {

	constructor( additive, scene ) {

		this.additive = additive;
		this.list = [];
		const geo = new BufferGeometry();
		geo.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( [ - 0.5, - 0.5, 0, 0.5, - 0.5, 0, 0.5, 0.5, 0, - 0.5, 0.5, 0 ] ), 3 ) );
		geo.setIndex( [ 0, 1, 2, 0, 2, 3 ] );
		this.a = new InstancedBufferAttribute( new Float32Array( MAX * 4 ), 4 );
		this.b = new InstancedBufferAttribute( new Float32Array( MAX * 4 ), 4 );
		this.c = new InstancedBufferAttribute( new Float32Array( MAX * 4 ), 4 );
		geo.setAttribute( 'pA', this.a );
		geo.setAttribute( 'pB', this.b );
		geo.setAttribute( 'pC', this.c );
		geo.instanceCount = 0;
		this.geo = geo;
		const mat = new Material( {
			name: additive ? 'convoyParticlesAdd' : 'convoyParticles',
			lit: false,
			transparent: true,
			blending: additive ? 'additive' : 'normal',
			depthWrite: false,
			side: 'double',
			underwaterLighting: 'none',
			modules: [ commonModule ],
			attributes: { pA: 'vec4f', pB: 'vec4f', pC: 'vec4f' },
			varyings: { vUv: 'vec2f', vCol: 'vec4f', vInfo: 'vec4f' },
			vertex: /* wgsl */`
	let pa = v.pA; let pc = v.pC;
	let right = frame.invView[ 0 ].xyz;
	let up = frame.invView[ 1 ].xyz;
	let c = v.position.xy;
	let cs = cos( pc.x ); let sn = sin( pc.x );
	let q = vec2f( c.x * cs - c.y * sn, c.x * sn + c.y * cs ) * pa.w * 2.0;
	v.useWorld = true;
	v.worldPos = pa.xyz + right * q.x + up * q.y;
	v.prevWorldPos = v.worldPos;
	v.worldNormal = normalize( frame.cameraPos - pa.xyz );
	o.vUv = c + 0.5;
	o.vCol = v.pB;
	o.vInfo = pc;
`,
			surface: /* wgsl */`
	let uv = in.vs.vUv; let info = in.vs.vInfo; let col = in.vs.vCol;
	let kind = info.y;
	let d = length( uv - 0.5 ) * 2.0;
	let n = mx_noise_float2( uv * 2.6 + vec2f( info.z * 13.1, info.z * 7.7 ) );
	let n2 = mx_noise_float2( uv * 6.0 + vec2f( info.z * 3.3, 1.7 ) );
	// a soft puff broken up by noise (no hard disc edge)
	let fall = 1.0 - smoothstep( 0.0, 1.0, d + n * 0.45 + n2 * 0.2 );
	var a = fall * fall * col.a;
	var rad = col.rgb;
	if ( kind < 1.5 || kind > 3.5 ) {
		// smoke, water, bubbles, steam: lit by the sky and the sun (forward scattering toward the sun)
		let V = normalize( frame.cameraPos - in.P );
		let fwd = pow( max( dot( - V, frame.sunDir ), 0.0 ), 6.0 );
		let shade = 0.7 + 0.3 * ( 0.5 + 0.5 * n );
		rad = col.rgb * ( frame.skyIrradiance * 1.1 + frame.sunColor * ( 0.08 + 0.35 * fwd ) ) * shade;
		// the glowing underside of smoke over a fire
		rad += vec3f( 5.0, 1.5, 0.35 ) * info.w * ( 1.0 - d ) * ( 0.6 + 0.4 * n );
		if ( kind < 4.5 && kind > 3.5 ) { a *= 0.7; }
	} else {
		// fire and flashes: emissive, hotter in the middle
		let core = 1.0 - smoothstep( 0.0, 0.7, d );
		rad = col.rgb * ( 0.6 + 1.6 * core ) * ( 0.7 + 0.5 * n );
	}
	// fade where the puff sinks into the sea (bubbles live under water)
	if ( kind < 3.5 || kind > 4.5 ) { a *= smoothstep( -1.5, 1.0, in.P.y ); }
	s.albedo = rad;
	s.alpha = a;
`,
		} );
		this.mesh = new Mesh( geo, mat );
		this.mesh.frustumCulled = false;
		this.mesh.castShadow = false;
		this.mesh.layers.set( LAYERS.TRANSPARENT );
		scene.add( this.mesh );

	}

}

export class Particles {

	constructor( scene ) {

		this.blend = new Pool( false, scene );
		this.add = new Pool( true, scene );
		this.wind = new Vector3( 2, 0, 1 );
		this._tmp = [];

	}

	// o: { pos, vel, size, grow, life, color [r,g,b], alpha, drag, rise (buoyancy m/s^2), gravity, rot, spin, heat }
	spawn( kind, o ) {

		const pool = ADDITIVE[ kind ] ? this.add : this.blend;
		if ( pool.list.length >= MAX ) return null;
		const p = {
			kind,
			x: o.pos.x, y: o.pos.y, z: o.pos.z,
			vx: o.vel ? o.vel.x : 0, vy: o.vel ? o.vel.y : 0, vz: o.vel ? o.vel.z : 0,
			size: o.size ?? 1, grow: o.grow ?? 0, life: o.life ?? 2, age: 0,
			r: o.color ? o.color[ 0 ] : 1, g: o.color ? o.color[ 1 ] : 1, b: o.color ? o.color[ 2 ] : 1, alpha: o.alpha ?? 1,
			drag: o.drag ?? 0.5, rise: o.rise ?? 0, gravity: o.gravity ?? 0, rot: o.rot ?? Math.random() * 6.28, spin: o.spin ?? ( Math.random() - 0.5 ) * 0.6,
			heat: o.heat ?? 0, cool: o.cool ?? 1, seed: Math.random(), windK: o.windK ?? 1, fadeIn: o.fadeIn ?? 0.08,
		};
		pool.list.push( p );
		return p;

	}

	clear() {

		this.blend.list.length = 0;
		this.add.list.length = 0;

	}

	update( dt, camera ) {

		const cp = camera.position;
		for ( const pool of [ this.blend, this.add ] ) {

			const L = pool.list;
			let w = 0;
			for ( let i = 0; i < L.length; i ++ ) {

				const p = L[ i ];
				p.age += dt;
				if ( p.age >= p.life ) continue;
				const k = Math.exp( - p.drag * dt );
				p.vx = ( p.vx - this.wind.x * p.windK ) * k + this.wind.x * p.windK;
				p.vz = ( p.vz - this.wind.z * p.windK ) * k + this.wind.z * p.windK;
				p.vy = p.vy * k + ( p.rise - p.gravity ) * dt;
				p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
				if ( p.kind === P.BUBBLE && p.y > - 0.3 ) continue; // reached the surface
				p.size += p.grow * dt;
				p.rot += p.spin * dt;
				p.heat *= Math.exp( - p.cool * dt );
				p.d2 = ( p.x - cp.x ) ** 2 + ( p.y - cp.y ) ** 2 + ( p.z - cp.z ) ** 2;
				L[ w ++ ] = p;

			}

			L.length = w;
			if ( ! pool.additive ) L.sort( ( a, b ) => b.d2 - a.d2 );
			const A = pool.a.array, B = pool.b.array, C = pool.c.array;
			for ( let i = 0; i < L.length; i ++ ) {

				const p = L[ i ];
				const t = p.age / p.life;
				const fade = Math.min( 1, p.age / p.fadeIn ) * ( 1 - t * t );
				const o = i * 4;
				A[ o ] = p.x; A[ o + 1 ] = p.y; A[ o + 2 ] = p.z; A[ o + 3 ] = p.size;
				B[ o ] = p.r; B[ o + 1 ] = p.g; B[ o + 2 ] = p.b; B[ o + 3 ] = p.alpha * fade;
				C[ o ] = p.rot; C[ o + 1 ] = p.kind; C[ o + 2 ] = p.seed; C[ o + 3 ] = p.heat;

			}

			pool.geo.instanceCount = L.length;
			pool.mesh.visible = L.length > 0;
			if ( L.length ) {

				for ( const a of [ pool.a, pool.b, pool.c ] ) {

					a.clearUpdateRanges();
					a.addUpdateRange( 0, L.length * 4 );
					a.needsUpdate = true;

				}

			}

		}

	}

}
