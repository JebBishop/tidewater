import { BufferGeometry, Float32BufferAttribute, Vector3, Vector2, Vector4, LatheGeometry } from '../engine/index.js';
import { UniformBlock, ShaderModule, commonModule } from '../engine/webgpu.js';
import { standard } from '../materials/Materials.js';
import { GeoKit, box, cylinder, rod, sphere, mat4, roundedBox } from '../world/boat/GeoKit.js';
import { SHIP_CLASSES } from './rules.js';

// Procedural WWII ships for the convoy: escorts (Flower-class corvette, Treasury-class cutter,
// destroyer) and merchants (Liberty freighter, C3 cargo liner, T2 tanker), plus the submarine and its
// torpedo. Every model is one merged geometry in its own frame: +Z toward the bow, +Y up, the design
// waterline at y = 0. Colours are vertex colours (linear); aux = (roughness, metalness, pattern,
// scheme). Pattern 1 marks the hull: the shader paints red oxide below the waterline, a black boot
// top and the camouflage scheme (aux.w) above it.
//
// One material is shared by every ship (one pipeline); damage (scorched plating, fires) comes from a
// small uniform array of world-space spots (shipDamage) that the game updates every frame.

export const MAX_DAMAGE_SPOTS = 32;

export const damageUniforms = new UniformBlock( 'ShipDamage', {
	spot: [ `vec4f[${ MAX_DAMAGE_SPOTS }]`, Array.from( { length: MAX_DAMAGE_SPOTS }, () => new Vector4() ) ], // xyz, radius
	look: [ `vec4f[${ MAX_DAMAGE_SPOTS }]`, Array.from( { length: MAX_DAMAGE_SPOTS }, () => new Vector4() ) ], // scorch, fire glow
	count: [ 'u32', 0 ],
}, { label: 'ship damage' } );

const damageModule = new ShaderModule( {
	name: 'shipDamage',
	uniforms: damageUniforms,
	uniformName: 'shipDmg',
	code: /* wgsl */`
fn shipDamage( P: vec3f ) -> vec2f {
	var r = vec2f( 0.0 );
	for ( var i = 0u; i < shipDmg.count; i++ ) {
		let s = shipDmg.spot[ i ];
		let d = distance( P, s.xyz );
		let k = 1.0 - smoothstep( s.w * 0.25, s.w, d );
		r.x = max( r.x, k * shipDmg.look[ i ].x );
		r.y = max( r.y, ( 1.0 - smoothstep( 0.0, s.w * 0.45, d ) ) * shipDmg.look[ i ].y );
	}
	return r;
}

// camouflage schemes over the topsides (local position p, base colour c)
fn shipScheme( p: vec3f, scheme: f32, c: vec3f ) -> vec3f {
	// 1: Western Approaches (RN escorts): white with pale sea-blue and green panels
	if ( abs( scheme - 1.0 ) < 0.5 ) {
		let a = sin( p.z * 0.11 + p.y * 0.35 ) + sin( p.z * 0.047 - 1.3 );
		let b = sin( p.z * 0.083 - p.y * 0.5 + 2.0 );
		var o = vec3f( 0.78, 0.82, 0.8 );
		if ( a > 0.7 ) { o = vec3f( 0.33, 0.5, 0.56 ); }
		else if ( b > 0.55 ) { o = vec3f( 0.5, 0.62, 0.58 ); }
		return o;
	}
	// 2: US Measure 22: navy blue up to the lowest point of the main deck, haze grey above
	if ( abs( scheme - 2.0 ) < 0.5 ) {
		return select( vec3f( 0.21, 0.24, 0.27 ), vec3f( 0.035, 0.055, 0.09 ), p.y < 3.2 );
	}
	// 3: angular dazzle (black, grey and white wedges) on some merchants
	if ( abs( scheme - 3.0 ) < 0.5 ) {
		let w = fract( ( p.z + p.y * 1.7 ) / 23.0 );
		let v = fract( ( p.z * 0.6 - p.y * 2.3 ) / 31.0 );
		var o = vec3f( 0.36, 0.38, 0.39 );
		if ( w < 0.32 ) { o = vec3f( 0.04, 0.045, 0.05 ); }
		else if ( v < 0.25 ) { o = vec3f( 0.7, 0.72, 0.72 ); }
		return o;
	}
	return c;
}
`,
} );

let _material = null;
export function shipMaterial() {

	if ( _material ) return _material;
	_material = standard( {
		name: 'convoyShip',
		vertexColors: true,
		roughness: 0.7,
		modules: [ commonModule, damageModule ],
		attributes: { aux: 'vec4f' },
		varyings: { vAux: 'vec4f', vLocal: 'vec3f' },
		vertex: /* wgsl */`
	o.vAux = v.aux;
	o.vLocal = v.position;
`,
		surface: /* wgsl */`
	let aux = in.vs.vAux;
	let lp = in.vs.vLocal;
	var c = in.color.rgb;
	// how much fine detail this pixel can hold: 1 close up, 0 once a seam would be under a pixel
	// (derivatives first: they need uniform control flow)
	let fw = max( fwidth( lp.y ), fwidth( lp.z ) );
	let near = 1.0 - smoothstep( 0.05, 0.18, fw );
	let seamW = max( 0.03, fw * 0.9 ); // seams stay about a pixel wide (anti-aliased) as they recede
	let rivetK = 1.0 - smoothstep( 0.012, 0.03, fw );
	if ( abs( aux.z - 1.0 ) < 0.5 ) {
		if ( lp.y < -0.2 ) { c = vec3f( 0.2, 0.045, 0.03 ); }
		else if ( lp.y < 0.55 ) { c = vec3f( 0.018, 0.018, 0.02 ); }
		else { c = shipScheme( lp, aux.w, c ); }
		if ( near > 0.0 ) {
			// riveted shell plating: horizontal strakes 1.8 m deep, butts every 7.5 m staggered strake
			// to strake, each plate a slightly different tone, a rivet row along every seam
			let sy = ( lp.y + 4.0 ) / 1.8;
			let strake = floor( sy );
			let bz = ( lp.z + strake * 3.1 ) / 7.5;
			let plate = floor( bz );
			let dy = min( fract( sy ), 1.0 - fract( sy ) ) * 1.8;
			let dz = min( fract( bz ), 1.0 - fract( bz ) ) * 7.5;
			let seam = max( 1.0 - smoothstep( 0.0, seamW, dy ), 1.0 - smoothstep( 0.0, seamW, dz ) );
			let rv = vec2f( fract( lp.z / 0.16 ) - 0.5, ( dy - 0.09 ) / 0.16 );
			let rivet = ( 1.0 - smoothstep( 0.18, 0.32, length( rv ) ) ) * rivetK;
			let tone = fract( sin( strake * 12.9898 + plate * 78.233 ) * 43758.5453 ) - 0.5;
			c *= 1.0 + ( tone * 0.1 - seam * 0.28 + rivet * 0.12 ) * near;
			// rust weeping from the seams
			let weep = smoothstep( 0.6, 0.95, mx_noise_float2( vec2f( lp.z * 2.3, lp.y * 0.25 ) ) * 0.5 + 0.5 ) * seam;
			c = mix( c, vec3f( 0.2, 0.075, 0.03 ), weep * 0.5 * near );
		}
	}
	// weathering: grime and rust streaks running down from the deck edge and the scuppers
	let n = mx_noise_float3( lp * vec3f( 0.3, 0.12, 0.3 ) );
	let st = mx_noise_float2( vec2f( lp.z * 1.7 + lp.x * 0.9, lp.y * 0.08 ) );
	c *= 0.82 + 0.28 * n;
	let rust = smoothstep( 0.55, 0.85, st ) * select( 0.0, 0.6, lp.y > 0.5 );
	c = mix( c, vec3f( 0.16, 0.06, 0.025 ), rust * 0.45 );
	let dmg = shipDamage( in.P );
	c = mix( c, vec3f( 0.022, 0.019, 0.017 ), dmg.x );
	s.albedo = c;
	s.roughness = mix( aux.x, 0.95, dmg.x );
	s.metalness = aux.y * ( 1.0 - dmg.x );
	s.emissive = vec3f( 6.0, 2.2, 0.5 ) * dmg.y;
`,
	} );
	_material.underwaterLighting = 'lite';
	return _material;

}

// ------------------------------------------------------------------ hull

const HULL = 1;

function smooth( e0, e1, x ) {

	const t = Math.min( 1, Math.max( 0, ( x - e0 ) / ( e1 - e0 ) ) );
	return t * t * ( 3 - 2 * t );

}

// Hull lines: plan width, sheer, keel and the section shape (see hullGeometry)
function hullLines( o ) {

	const L = o.length, B = o.beam, D = o.draft, F = o.freeboard;
	const bowFrac = o.bowFrac ?? 0.22, sternFrac = o.sternFrac ?? 0.16;
	const transom = o.transom ?? 0.45; // half-beam at the stern / B / 2
	const width = ( u ) => {

		if ( u > 1 - bowFrac ) {

			const t = ( u - ( 1 - bowFrac ) ) / bowFrac;
			return Math.pow( Math.max( 0, 1 - Math.pow( t, o.bowPow ?? 1.8 ) ), 0.75 );

		}

		if ( u < sternFrac ) {

			const t = ( sternFrac - u ) / sternFrac;
			return transom + ( 1 - transom ) * Math.sqrt( Math.max( 0, 1 - t * t ) );

		}

		return 1;

	};
	// deck height above the waterline: sheer toward the bow, raised forecastle / poop (steps)
	const deck = ( u ) => {

		let y = F + ( o.sheer ?? 1.5 ) * Math.pow( smooth( 0.45, 1, u ), 2 ) + ( o.sheerAft ?? 0.6 ) * Math.pow( smooth( 0.35, 0, u ), 2 );
		if ( o.forecastle ) y += o.forecastle.h * smooth( o.forecastle.u - 0.004, o.forecastle.u + 0.004, u );
		if ( o.poop ) y += o.poop.h * smooth( o.poop.u + 0.004, o.poop.u - 0.004, u );
		return y;

	};
	const keel = ( u ) => D * ( 1 - ( o.cutaway ?? 0.35 ) * smooth( 1 - bowFrac * 0.7, 1, u ) - 0.35 * smooth( 0.07, 0, u ) );
	const z = ( u ) => - L / 2 + u * L;
	return { L, B, D, F, width, deck, keel, z, bilge: o.bilge ?? 0.45, rake: o.rake ?? 4, flare: o.flare ?? 0.06 };

}

function fixWinding( geo, test ) {

	geo.computeVertexNormals();
	if ( ! test( geo ) ) {

		const idx = geo.index.array;
		for ( let i = 0; i < idx.length; i += 3 ) {

			const t = idx[ i + 1 ];
			idx[ i + 1 ] = idx[ i + 2 ];
			idx[ i + 2 ] = t;

		}

		geo.computeVertexNormals();

	}

	return geo;

}

function makeGeo( pos, idx ) {

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( new Float32Array( pos ), 3 ) );
	g.setIndex( idx );
	return g;

}

// Sides, deck, bottom and transom as separate geometries (sharp edges between them).
function hullGeometry( lines, NU = 56, NV = 16 ) {

	const H = lines;
	const pt = ( u, v, side ) => {

		const yd = H.deck( u ), yk = - H.keel( u );
		const y = yd + ( yk - yd ) * v;
		let hw = H.B / 2 * H.width( u );
		// section: flare above the waterline, bilge rounding below
		const depth = Math.max( 0, - y );
		const kd = H.keel( u );
		const r = kd * 0.6;
		if ( depth > kd - r && r > 0 ) {

			const k = Math.min( 1, ( depth - ( kd - r ) ) / r );
			hw *= 1 - H.bilge * ( 1 - Math.sqrt( Math.max( 0, 1 - k * k ) ) );

		}

		if ( y > 0 ) hw *= 1 + H.flare * smooth( 0.6, 1, u ) * ( y / H.F );
		// raked stem: the bow end leans forward with height
		const zz = H.z( u ) + H.rake * smooth( 0.88, 1, u ) * ( ( y + kd ) / ( yd + kd ) - 0.6 );
		return [ side * hw, y, zz ];

	};

	const parts = [];
	for ( const side of [ 1, - 1 ] ) {

		const pos = [], idx = [];
		for ( let i = 0; i <= NU; i ++ ) for ( let j = 0; j <= NV; j ++ ) pos.push( ...pt( i / NU, j / NV, side ) );
		for ( let i = 0; i < NU; i ++ ) for ( let j = 0; j < NV; j ++ ) {

			const a = i * ( NV + 1 ) + j, b = a + NV + 1;
			idx.push( a, b, a + 1, b, b + 1, a + 1 );

		}

		const g = makeGeo( pos, idx );
		const mid = ( Math.floor( NU / 2 ) * ( NV + 1 ) + 2 ) * 3;
		parts.push( { geo: fixWinding( g, ( gg ) => gg.attributes.normal.array[ mid ] * side > 0 ), hull: true } );

	}

	// deck (between the sheer lines) and bottom (between the keel lines)
	for ( const [ v, up ] of [ [ 0, 1 ], [ 1, - 1 ] ] ) {

		const pos = [], idx = [];
		for ( let i = 0; i <= NU; i ++ ) {

			pos.push( ...pt( i / NU, v, 1 ), ...pt( i / NU, v, - 1 ) );

		}

		for ( let i = 0; i < NU; i ++ ) {

			const a = i * 2;
			idx.push( a, a + 1, a + 2, a + 1, a + 3, a + 2 );

		}

		const g = makeGeo( pos, idx );
		const mid = ( NU + 1 ) * 3; // a vertex near the middle
		parts.push( { geo: fixWinding( g, ( gg ) => gg.attributes.normal.array[ mid + 1 ] * up > 0 ), hull: v === 1, deck: v === 0 } );

	}

	// transom
	{

		const pos = [], idx = [];
		for ( let j = 0; j <= NV; j ++ ) pos.push( ...pt( 0, j / NV, 1 ), ...pt( 0, j / NV, - 1 ) );
		for ( let j = 0; j < NV; j ++ ) {

			const a = j * 2;
			idx.push( a, a + 1, a + 2, a + 1, a + 3, a + 2 );

		}

		const g = makeGeo( pos, idx );
		parts.push( { geo: fixWinding( g, ( gg ) => gg.attributes.normal.array[ 2 ] < 0 ), hull: true } );

	}

	return parts;

}

// ------------------------------------------------------------------ builder

const GREY = 0x6b7073, DARK = 0x3c4144, BUFF = 0x8a7a5c, DECK_STEEL = 0x4b4a46, WOOD = 0x6e5c46, BLACK = 0x1b1c1d, RUST = 0x5a3524;

class ShipBuilder {

	constructor( spec ) {

		this.kit = new GeoKit();
		this.lines = hullLines( spec );
		this.spec = spec;
		// what has been placed, for the close-range detail pass (buildDetail)
		this.rec = { blocks: [], masts: [], derricks: [], funnels: [], boats: [] };
		const s = spec.scheme ?? 0;
		for ( const p of hullGeometry( this.lines ) ) {

			this.kit.add( 'ship', p.geo, p.deck ? { color: spec.deckColor ?? DECK_STEEL, rough: 0.85, metal: 0.1 } : { color: spec.hullColor ?? DARK, rough: 0.6, metal: 0.25, pattern: HULL, anim: s } );

		}

	}

	// deck height at local z (m)
	deckAt( z ) {

		return this.lines.deck( ( z + this.lines.L / 2 ) / this.lines.L );

	}

	halfBeamAt( z ) {

		return this.lines.B / 2 * this.lines.width( ( z + this.lines.L / 2 ) / this.lines.L );

	}

	add( geo, color, x, y, z, { rough = 0.65, metal = 0.2, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx } = {} ) {

		this.kit.add( 'ship', geo, { color, rough, metal, matrix: mat4( x, y, z, rx, ry, rz, sx, sy, sz ) } );

	}

	// box standing on the deck at z
	block( w, h, d, z, color = GREY, { x = 0, y = null, ...o } = {} ) {

		const y0 = y ?? this.deckAt( z );
		this.add( box( w, h, d ), color, x, y0 + h / 2, z, o );
		this.rec.blocks.push( { w, h, d, z, x, y0, top: y0 + h, color } );
		return y0 + h;

	}

	funnel( z, r, h, { y = null, rake = 0.12, color = BUFF, band = BLACK, oval = 1.3 } = {} ) {

		const y0 = y ?? this.deckAt( z );
		this.rec.funnels.push( { z, r: r * oval, y0, h, color } );
		this.add( cylinder( r, r * 1.05, h, 16 ), color, 0, y0 + h / 2, z, { rx: - rake, sz: oval } );
		this.add( cylinder( r * 1.02, r * 1.02, h * 0.16, 16 ), band, 0, y0 + h * 0.93, z - Math.sin( rake ) * h * 0.45, { rx: - rake, sz: oval } );

	}

	mast( z, h, { y = null, yard = 0, color = GREY, r = 0.22 } = {} ) {

		const y0 = y ?? this.deckAt( z );
		this.kit.add( 'ship', rod( new Vector3( 0, y0, z ), new Vector3( 0, y0 + h, z - 0.4 ), r, 8, r * 0.45 ), { color, rough: 0.6, metal: 0.3 } );
		if ( yard ) this.kit.add( 'ship', rod( new Vector3( - yard / 2, y0 + h * 0.82, z - 0.33 ), new Vector3( yard / 2, y0 + h * 0.82, z - 0.33 ), r * 0.45, 6 ), { color, rough: 0.6, metal: 0.3 } );
		this.rec.masts.push( { z, y0, top: y0 + h, yard, color } );
		return y0 + h;

	}

	// a cargo boom from the mast foot reaching over a hatch
	derrick( zMast, zTip, x = 0, color = GREY ) {

		const y0 = this.deckAt( zMast ) + 1.2;
		this.kit.add( 'ship', rod( new Vector3( x * 0.4, y0, zMast ), new Vector3( x, y0 + 7, zTip ), 0.16, 6, 0.1 ), { color, rough: 0.6, metal: 0.3 } );
		this.rec.derricks.push( { zMast, tip: new Vector3( x, y0 + 7, zTip ) } );

	}

	gun( z, { y = null, size = 1, dir = 1, shield = true, color = GREY } = {} ) {

		const y0 = y ?? this.deckAt( z );
		this.add( cylinder( 1.1 * size, 1.3 * size, 0.6 * size, 14 ), color, 0, y0 + 0.3 * size, z );
		if ( shield ) this.add( roundedBox( 2.4 * size, 1.7 * size, 2.6 * size, 0.25 * size ), color, 0, y0 + 1.3 * size, z );
		this.kit.add( 'ship', rod( new Vector3( 0, y0 + 1.3 * size, z + dir * 1.0 * size ), new Vector3( 0, y0 + 1.55 * size, z + dir * 5.2 * size ), 0.13 * size, 8 ), { color: DARK, rough: 0.5, metal: 0.5 } );

	}

	hatch( z, w, d, cargo = false ) {

		const y0 = this.deckAt( z );
		this.add( box( w, 1.0, d ), DARK, 0, y0 + 0.5, z );
		if ( cargo ) {

			// deck cargo: crated trucks and a tarpaulined tank
			this.add( roundedBox( w * 0.42, 2.4, d * 0.8, 0.2 ), 0x4e5a3a, - w * 0.24, y0 + 2.2, z, { rough: 0.9, metal: 0 } );
			this.add( box( w * 0.38, 2.0, d * 0.65 ), 0x6b5c45, w * 0.24, y0 + 2.0, z, { rough: 0.95, metal: 0 } );

		}

	}

	lifeboats( z, y, x, n = 1 ) {

		for ( let i = 0; i < n; i ++ ) for ( const s of [ 1, - 1 ] ) {

			this.add( roundedBox( 1.9, 1.0, 7.2, 0.45 ), 0xb9b6ac, s * x, y + 0.6, z - i * 8, { rough: 0.8, metal: 0 } );
			this.rec.boats.push( { x: s * x, y, z: z - i * 8, side: s } );

		}

	}

	rails( z0, z1, y, x ) {

		for ( const s of [ 1, - 1 ] ) this.kit.add( 'ship', rod( new Vector3( s * x, y, z0 ), new Vector3( s * x, y, z1 ), 0.05, 4 ), { color: GREY, rough: 0.6, metal: 0.4 } );

	}

	geometry() {

		return this.kit.merged( 'ship' );

	}

	// ---- close-range detail (a second mesh, shown only when the ship is big on screen): rails,
	// portholes and bridge windows, rigging, ventilators, davits, anchors, bollards, radar

	dRod( a, b, r, color = GREY, rough = 0.6, metal = 0.35, radial = 4 ) {

		this.kit.add( 'detail', rod( a, b, r, radial ), { color, rough, metal } );

	}

	dAdd( geo, color, x, y, z, { rough = 0.6, metal = 0.3, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx } = {} ) {

		this.kit.add( 'detail', geo, { color, rough, metal, matrix: mat4( x, y, z, rx, ry, rz, sx, sy, sz ) } );

	}

	buildDetail() {

		const L = this.lines.L, spec = this.spec, rec = this.rec;
		const merchant = ! spec.escort;
		const RAIL = merchant ? 0x6b6f70 : 0x8a908f;
		const GLASS = 0x0c1114;
		const V = ( x, y, z ) => new Vector3( x, y, z );

		// guard rails along the deck edge: stanchions every 1.8 m, a top and a middle rail
		const zs = [];
		for ( let z = - L / 2 + 2.5; z < L / 2 - 2; z += 1.8 ) if ( this.halfBeamAt( z ) > 0.7 ) zs.push( z );
		for ( const sx of [ 1, - 1 ] ) {

			let prev = null;
			for ( const z of zs ) {

				const x = sx * ( this.halfBeamAt( z ) - 0.12 ), y = this.deckAt( z );
				this.dRod( V( x, y, z ), V( x, y + 1.0, z ), 0.035, RAIL );
				if ( prev ) {

					this.dRod( V( prev.x, prev.y + 1.0, prev.z ), V( x, y + 1.0, z ), 0.045, RAIL );
					this.dRod( V( prev.x, prev.y + 0.5, prev.z ), V( x, y + 0.5, z ), 0.035, RAIL );

				}

				prev = { x, y, z };

			}

		}

		// superstructure: portholes down the sides, windows across the front, rails round the tops
		const topZ = Math.max( ...rec.blocks.map( ( b ) => b.top ) );
		for ( const b of rec.blocks ) {

			if ( b.h < 1.5 ) continue;
			const yP = b.y0 + b.h * 0.58;
			const n = Math.floor( ( b.d - 1.2 ) / 2.4 );
			for ( let i = 0; i < n; i ++ ) {

				const z = b.z - ( n - 1 ) * 1.2 + i * 2.4;
				for ( const sx of [ 1, - 1 ] ) this.dAdd( cylinder( 0.24, 0.24, 0.06, 10 ), GLASS, b.x + sx * ( b.w / 2 + 0.03 ), yP, z, { rz: Math.PI / 2, rough: 0.12, metal: 0.7 } );

			}

			// the front: square windows, larger on the bridge (the highest tier)
			const bridge = b.top >= topZ - 0.01;
			const ww = bridge ? 0.95 : 0.5, wh = bridge ? 0.8 : 0.5, step = bridge ? 1.35 : 2.0;
			const m = Math.floor( ( b.w - 1 ) / step );
			for ( let i = 0; i < m; i ++ ) {

				const x = b.x - ( m - 1 ) * step / 2 + i * step;
				this.dAdd( box( ww, wh, 0.06 ), GLASS, x, b.y0 + b.h * 0.62, b.z + b.d / 2 + 0.03, { rough: 0.1, metal: 0.75 } );

			}

			// rails round an upper deck (not on the main-deck house, whose top is a boat deck with its own edge)
			if ( b.y0 > this.deckAt( b.z ) + 0.5 || b.top >= topZ - 0.01 ) {

				const y = b.top, hw = b.w / 2 - 0.1, hd = b.d / 2 - 0.1;
				const c = [ V( b.x - hw, y, b.z - hd ), V( b.x + hw, y, b.z - hd ), V( b.x + hw, y, b.z + hd ), V( b.x - hw, y, b.z + hd ) ];
				for ( let i = 0; i < 4; i ++ ) {

					const a = c[ i ], e = c[ ( i + 1 ) % 4 ];
					this.dRod( V( a.x, y + 1.0, a.z ), V( e.x, y + 1.0, e.z ), 0.045, RAIL );
					const len = a.distanceTo( e ), k = Math.max( 1, Math.round( len / 1.8 ) );
					for ( let j = 0; j < k; j ++ ) {

						const t = j / k;
						this.dRod( V( a.x + ( e.x - a.x ) * t, y, a.z + ( e.z - a.z ) * t ), V( a.x + ( e.x - a.x ) * t, y + 1.0, a.z + ( e.z - a.z ) * t ), 0.035, RAIL );

					}

				}

			}

		}

		// radar lantern on top of an escort's bridge, or a crow's nest on a merchant's foremast
		if ( ! merchant ) {

			const b = rec.blocks.filter( ( q ) => q.top >= topZ - 0.01 )[ 0 ];
			if ( b ) {

				this.dAdd( cylinder( 0.8, 0.8, 1.5, 14 ), GLASS, b.x, b.top + 0.95, b.z - b.d * 0.2, { rough: 0.15, metal: 0.6 } );
				this.dAdd( cylinder( 0.9, 0.85, 0.35, 14 ), DARK, b.x, b.top + 1.85, b.z - b.d * 0.2 );
				this.dAdd( cylinder( 0.95, 0.95, 0.3, 14 ), DARK, b.x, b.top + 0.1, b.z - b.d * 0.2 );
				// a searchlight on each bridge wing
				for ( const sx of [ 1, - 1 ] ) this.dAdd( cylinder( 0.35, 0.4, 0.6, 10 ), DARK, sx * ( b.w / 2 - 0.4 ), b.top + 0.45, b.z + b.d * 0.25, { rx: Math.PI / 2 } );

			}

		} else if ( this.foremast ) {

			const fm = this.foremast;
			this.dAdd( cylinder( 0.75, 0.65, 1.1, 12 ), DARK, 0, fm.top - 4.2, fm.z - 0.3 );

		}

		// rigging: forestay, backstay and two pairs of shrouds from every mast head
		for ( const m of rec.masts ) {

			const H = m.top - m.y0;
			if ( H < 8 ) continue;
			const head = V( 0, m.top - 0.6, m.z - 0.38 );
			const zf = Math.min( m.z + H * 0.95, L / 2 - 3 ), za = Math.max( m.z - H * 0.75, - L / 2 + 3 );
			this.dRod( head, V( 0, this.deckAt( zf ) + 1.0, zf ), 0.045, DARK, 0.7, 0.4, 4 );
			this.dRod( head, V( 0, this.deckAt( za ) + 1.0, za ), 0.045, DARK, 0.7, 0.4, 4 );
			for ( const sx of [ 1, - 1 ] ) for ( const dz of [ - 1.2, - 3.2 ] ) {

				const z = m.z + dz;
				this.dRod( V( 0, m.top - 1.8, m.z - 0.35 ), V( sx * ( this.halfBeamAt( z ) - 0.15 ), this.deckAt( z ) + 1.0, z ), 0.04, DARK, 0.7, 0.4, 4 );

			}

		}

		// topping lifts from each derrick head to its mast
		for ( const d of rec.derricks ) {

			const m = rec.masts.find( ( q ) => Math.abs( q.z - d.zMast ) < 0.5 );
			if ( m ) this.dRod( d.tip, V( 0, m.top - 2.5, m.z - 0.35 ), 0.04, DARK, 0.7, 0.4, 4 );

		}

		// funnels: a steam pipe up the front and, on merchants, ventilator cowls around the casing
		for ( const f of rec.funnels ) {

			this.dRod( V( 0, f.y0 + 0.4, f.z + f.r + 0.25 ), V( 0, f.y0 + f.h + 0.7, f.z + f.r + 0.05 ), 0.11, f.color, 0.5, 0.4, 6 );
			if ( merchant ) for ( const sx of [ 1, - 1 ] ) for ( const dz of [ f.r + 1.6, - f.r - 1.6 ] ) {

				const x = sx * ( f.r + 1.3 ), z = f.z + dz, y = f.y0;
				this.dAdd( cylinder( 0.32, 0.32, 2.6, 10 ), f.color, x, y + 1.3, z );
				// the cowl turned to face forward, dark inside
				this.dAdd( cylinder( 0.62, 0.36, 1.0, 12 ), f.color, x, y + 2.85, z + 0.25, { rx: Math.PI / 2.6 } );
				this.dAdd( cylinder( 0.5, 0.5, 0.05, 12 ), 0x3a1d14, x, y + 3.1, z + 0.72, { rx: Math.PI / 2.6, rough: 0.9, metal: 0 } );

			}

		}

		// lifeboat davits: a curved arm (two rods) at each end of every boat
		for ( const bt of rec.boats ) for ( const dz of [ - 2.9, 2.9 ] ) {

			const z = bt.z + dz, x0 = bt.x - bt.side * 0.9;
			this.dRod( V( x0, bt.y, z ), V( x0, bt.y + 2.4, z ), 0.08, RAIL, 0.6, 0.4, 5 );
			this.dRod( V( x0, bt.y + 2.4, z ), V( bt.x, bt.y + 2.0, z ), 0.07, RAIL, 0.6, 0.4, 5 );
			this.dRod( V( bt.x, bt.y + 2.0, z ), V( bt.x, bt.y + 1.1, z ), 0.015, DARK, 0.7, 0.3, 3 ); // fall

		}

		// anchors in their hawse pipes, and bollards along the deck
		const zh = L / 2 - L * 0.07;
		const hb = this.halfBeamAt( zh );
		if ( hb > 0.8 ) for ( const sx of [ 1, - 1 ] ) {

			const y = this.deckAt( zh ) - 1.4;
			this.dAdd( cylinder( 0.5, 0.5, 0.2, 12 ), 0x101213, sx * ( hb + 0.02 ), y, zh, { rz: Math.PI / 2, rough: 0.9 } );
			this.dAdd( box( 0.25, 1.7, 0.9 ), 0x1b1c1d, sx * ( hb + 0.12 ), y - 0.85, zh - 0.1, { rough: 0.8, metal: 0.5 } );
			this.dRod( V( sx * ( hb - 0.4 ), this.deckAt( zh ) + 0.1, zh - 0.6 ), V( 0, this.deckAt( zh ) + 0.5, zh - 4 ), 0.09, 0x1b1c1d, 0.8, 0.5, 4 ); // cable to the windlass

		}

		this.dAdd( box( 2.4, 0.9, 1.4 ), DARK, 0, this.deckAt( zh - 4.5 ) + 0.45, zh - 4.5 ); // windlass
		for ( const f of [ 0.4, 0.28, - 0.3, - 0.42 ] ) {

			const z = f * L, hz = this.halfBeamAt( z );
			if ( hz < 1.2 ) continue;
			for ( const sx of [ 1, - 1 ] ) for ( const dz of [ 0, 0.7 ] ) this.dAdd( cylinder( 0.2, 0.22, 0.6, 8 ), BLACK, sx * ( hz - 0.75 ), this.deckAt( z ) + 0.3, z + dz );

		}

	}

	detailGeometry() {

		this.buildDetail();
		return this.kit.merged( 'detail' );

	}

}

// ------------------------------------------------------------------ classes

function corvette() {

	const c = SHIP_CLASSES.corvette;
	const b = new ShipBuilder( { ...c, bowFrac: 0.3, sternFrac: 0.2, transom: 0.35, sheer: 2.2, forecastle: { u: 0.62, h: 1.6 }, bilge: 0.7, rake: 5, flare: 0.16, scheme: 1, hullColor: 0xc8d0cc, cutaway: 0.45 } );
	const W = 0xc9d2cf;
	const yB = b.block( 7, 2.6, 7, 9, W );
	b.block( 5.2, 2.0, 4.5, 9.6, W, { y: yB } );
	b.block( 3.4, 0.5, 2.6, 10.2, DARK, { y: yB + 2 } ); // compass platform
	b.mast( 13.2, 14, { yard: 6 } );
	b.funnel( 1, 1.25, 5.5, { color: W, band: BLACK, rake: 0.1, oval: 1.25 } );
	b.block( 5.5, 2.2, 14, - 6, W );
	b.gun( 22, { size: 0.9 } );
	b.add( cylinder( 1.6, 1.6, 1.4, 14 ), W, 0, b.deckAt( - 16 ) + 0.7, - 16 ); // pom-pom bandstand
	b.gun( - 16, { y: b.deckAt( - 16 ) + 1.4, size: 0.6, shield: false } );
	// depth charge rails and throwers at the stern
	for ( const s of [ 1, - 1 ] ) for ( let i = 0; i < 4; i ++ ) b.add( cylinder( 0.32, 0.32, 0.9, 10 ), BLACK, s * 1.4, b.deckAt( - 28 ) + 0.5, - 24 - i * 1.4, { rz: Math.PI / 2 } );
	b.lifeboats( 2, b.deckAt( 2 ) + 1.6, 3.6 );
	return b;

}

function cutter() {

	const c = SHIP_CLASSES.cutter;
	const b = new ShipBuilder( { ...c, bowFrac: 0.26, sternFrac: 0.14, transom: 0.4, sheer: 1.8, bilge: 0.65, rake: 6, flare: 0.12, scheme: 2, hullColor: 0x3e464c } );
	const G = 0x5b6166;
	const y1 = b.block( 9, 2.6, 22, 14, G );
	const y2 = b.block( 7, 2.4, 8, 20, G, { y: y1 } );
	b.block( 5, 0.6, 3, 21, DARK, { y: y2 } );
	b.mast( 15, 16, { y: y2, yard: 7 } );
	b.funnel( 2, 1.6, 5.5, { y: y1, color: G, band: DARK, rake: 0.08 } );
	b.block( 8, 2.2, 18, - 12, G );
	b.gun( 34, { size: 1.0 } );
	b.gun( 28, { y: b.deckAt( 28 ) + 1.5, size: 1.0 } );
	b.gun( - 26, { size: 1.0, dir: - 1 } );
	b.lifeboats( 6, y1, 4.6, 2 );
	for ( const s of [ 1, - 1 ] ) for ( let i = 0; i < 5; i ++ ) b.add( cylinder( 0.32, 0.32, 0.9, 10 ), BLACK, s * 1.6, b.deckAt( - 44 ) + 0.5, - 38 - i * 1.4, { rz: Math.PI / 2 } );
	return b;

}

function destroyer() {

	const c = SHIP_CLASSES.destroyer;
	const b = new ShipBuilder( { ...c, bowFrac: 0.3, sternFrac: 0.12, transom: 0.5, sheer: 1.4, forecastle: { u: 0.6, h: 2.2 }, bilge: 0.75, rake: 7, flare: 0.15, scheme: 2, hullColor: 0x3d454b, cutaway: 0.4 } );
	const G = 0x596066;
	const y1 = b.block( 8, 2.6, 9, 22, G );
	const y2 = b.block( 6.5, 2.4, 6, 23, G, { y: y1 } );
	b.block( 4.2, 1.2, 2.8, 23.5, DARK, { y: y2 } ); // director
	b.mast( 18, 15, { y: y1, yard: 6 } );
	b.funnel( 9, 1.3, 6, { color: G, band: DARK, rake: 0.06 } );
	b.funnel( - 3, 1.3, 5.5, { color: G, band: DARK, rake: 0.06 } );
	b.gun( 38, { size: 1.05 } );
	b.gun( 31, { y: b.deckAt( 31 ) + 1.6, size: 1.05 } );
	b.block( 6, 2.0, 7, - 26, G );
	b.gun( - 28, { y: b.deckAt( - 28 ) + 2.0, size: 1.05, dir: - 1 } );
	b.gun( - 37, { size: 1.05, dir: - 1 } );
	// torpedo tube mounts amidships
	for ( const z of [ 2, - 12 ] ) {

		b.add( cylinder( 1.4, 1.4, 0.5, 12 ), G, 0, b.deckAt( z ) + 0.3, z );
		for ( const x of [ - 0.6, 0, 0.6 ] ) b.kit.add( 'ship', rod( new Vector3( x, b.deckAt( z ) + 1.0, z - 3.5 ), new Vector3( x, b.deckAt( z ) + 1.0, z + 3.5 ), 0.28, 8 ), { color: DARK, rough: 0.5, metal: 0.5 } );

	}

	for ( const s of [ 1, - 1 ] ) for ( let i = 0; i < 6; i ++ ) b.add( cylinder( 0.32, 0.32, 0.9, 10 ), BLACK, s * 1.5, b.deckAt( - 48 ) + 0.5, - 44 - i * 1.3, { rz: Math.PI / 2 } );
	return b;

}

function freighter( scheme = 0 ) {

	const c = SHIP_CLASSES.freighter;
	const b = new ShipBuilder( { ...c, bowFrac: 0.2, sternFrac: 0.13, transom: 0.55, sheer: 2.0, forecastle: { u: 0.88, h: 2.4 }, poop: { u: 0.1, h: 2.2 }, bilge: 0.3, rake: 5, flare: 0.05, scheme, hullColor: scheme ? 0x55595b : 0x45494b } );
	const H = scheme ? 0x6a6e70 : 0x5e6264;
	// midships house, three tiers, funnel on top
	const y1 = b.block( 15, 2.7, 24, 2, H );
	const y2 = b.block( 13, 2.5, 16, 4, H, { y: y1 } );
	const y3 = b.block( 10, 2.3, 7, 8, H, { y: y2 } );
	b.block( 13, 0.4, 2.5, 10, DARK, { y: y3 } ); // bridge wings
	b.funnel( - 2, 1.7, 7, { y: y2, color: H, band: BLACK, rake: 0.05, oval: 1.1 } );
	b.lifeboats( 0, y1, 6.6, 2 );
	// holds, masts and booms
	for ( const [ z, cargo ] of [ [ 48, false ], [ 33, true ], [ 19, false ], [ - 22, true ], [ - 37, false ] ] ) b.hatch( z, 9, 10, cargo );
	for ( const [ zm, zt ] of [ [ 40, 50 ], [ 26, 18 ], [ - 30, - 22 ], [ - 30, - 39 ] ] ) {

		b.derrick( zm, zt, 2.5 );
		b.derrick( zm, zt, - 2.5 );

	}

	b.foremast = { z: 40, top: b.mast( 40, 18, { yard: 4 } ) };
	b.mast( 26, 16 );
	b.mast( - 30, 17, { yard: 4 } );
	// stern 4-inch gun tub and a bow 3-inch
	b.add( cylinder( 2.4, 2.4, 1.2, 14 ), H, 0, b.deckAt( - 62 ) + 0.6, - 61 );
	b.gun( - 61, { y: b.deckAt( - 62 ) + 1.2, size: 0.9, dir: - 1 } );
	b.gun( 62, { size: 0.7, shield: false } );
	return b;

}

function bigFreighter() {

	const c = SHIP_CLASSES.bigFreighter;
	const b = new ShipBuilder( { ...c, bowFrac: 0.24, sternFrac: 0.16, transom: 0.35, sheer: 2.4, forecastle: { u: 0.86, h: 2.4 }, bilge: 0.35, rake: 7, flare: 0.08, scheme: 3, hullColor: 0x4e5254 } );
	const H = 0x63676a;
	const y1 = b.block( 18, 2.8, 30, - 2, H );
	const y2 = b.block( 15, 2.6, 20, 0, H, { y: y1 } );
	const y3 = b.block( 11, 2.4, 8, 5, H, { y: y2 } );
	b.block( 16, 0.4, 2.5, 8, DARK, { y: y3 } );
	b.funnel( - 6, 2.4, 7.5, { y: y2, color: H, band: BLACK, rake: 0.1, oval: 1.25 } );
	b.lifeboats( - 4, y1, 8, 2 );
	for ( const [ z, cargo ] of [ [ 55, false ], [ 40, true ], [ 25, false ], [ - 30, true ], [ - 45, false ], [ - 58, false ] ] ) b.hatch( z, 11, 11, cargo );
	for ( const zm of [ 47, 32, - 38, - 52 ] ) {

		b.derrick( zm, zm + 7, 3 );
		b.derrick( zm, zm - 7, - 3 );
		b.add( box( 0.6, 12, 0.6 ), H, 3.5, b.deckAt( zm ) + 6, zm );
		b.add( box( 0.6, 12, 0.6 ), H, - 3.5, b.deckAt( zm ) + 6, zm );

	}

	b.foremast = { z: 47, top: b.mast( 47, 22, { yard: 5 } ) };
	b.mast( - 38, 20, { yard: 5 } );
	b.gun( - 68, { size: 0.9, dir: - 1 } );
	return b;

}

function tanker() {

	const c = SHIP_CLASSES.tanker;
	const b = new ShipBuilder( { ...c, bowFrac: 0.2, sternFrac: 0.12, transom: 0.45, sheer: 2.0, forecastle: { u: 0.9, h: 2.2 }, poop: { u: 0.14, h: 2.6 }, bilge: 0.25, rake: 6, flare: 0.04, hullColor: 0x2e3133 } );
	const H = 0x5d6163;
	// bridge house forward of midships
	const y1 = b.block( 16, 2.6, 13, 26, H );
	const y2 = b.block( 13, 2.4, 9, 27, H, { y: y1 } );
	const y3 = b.block( 10, 2.2, 5, 28, H, { y: y2 } );
	b.block( 15, 0.4, 2.2, 30, DARK, { y: y3 } );
	// engine house aft with the funnel
	const ya = b.block( 18, 2.8, 22, - 62, H );
	const ya2 = b.block( 14, 2.4, 14, - 63, H, { y: ya } );
	b.funnel( - 66, 2.2, 7.5, { y: ya2, color: H, band: BLACK, rake: 0.06, oval: 1.2 } );
	b.lifeboats( - 58, ya, 8, 2 );
	// flying catwalk fore and aft, pipes and valves on the main deck
	const yc = b.deckAt( 0 ) + 3.2;
	b.add( box( 1.4, 0.25, 70 ), DARK, 0, yc, - 16 );
	for ( let z = - 50; z <= 18; z += 10 ) b.add( box( 0.25, 3.2, 0.25 ), DARK, 0, yc - 1.6, z );
	for ( const x of [ - 2.5, - 1.6, 1.6, 2.5 ] ) b.kit.add( 'ship', rod( new Vector3( x, b.deckAt( 0 ) + 0.5, - 50 ), new Vector3( x, b.deckAt( 0 ) + 0.5, 18 ), 0.22, 6 ), { color: RUST, rough: 0.8, metal: 0.2 } );
	for ( let z = - 44; z <= 14; z += 12 ) b.add( cylinder( 1.0, 1.0, 0.5, 10 ), DARK, 4, b.deckAt( z ) + 0.25, z );
	b.foremast = { z: 52, top: b.mast( 52, 15, { yard: 4 } ) };
	b.mast( - 4, 12 );
	b.derrick( - 4, 6, 2.6 );
	b.derrick( - 4, - 14, - 2.6 );
	b.gun( - 74, { y: b.deckAt( - 74 ) + 0.2, size: 0.9, dir: - 1 } );
	return b;

}

const BUILDERS = { corvette, cutter, destroyer, freighter, bigFreighter, tanker };

const _cache = new Map();
// Shared geometry per class (variant: freighter paint scheme). Returns { geometry, detail (the
// close-range extras), lines, foremast, deckAt, halfBeamAt }
export function shipGeometry( cls, variant = 0 ) {

	const key = cls + ':' + variant;
	if ( ! _cache.has( key ) ) {

		const b = cls === 'freighter' ? freighter( variant ) : BUILDERS[ cls ]();
		_cache.set( key, { geometry: b.geometry(), detail: b.detailGeometry(), lines: b.lines, foremast: b.foremast || null, deckAt: ( z ) => b.deckAt( z ), halfBeamAt: ( z ) => b.halfBeamAt( z ) } );

	}

	return _cache.get( key );

}

// ------------------------------------------------------------------ submarine and torpedo

// A Gato-class fleet boat: pressure hull with saddle tanks (a lathe about the long axis), flat casing
// deck, the conning tower fairwater with the periscope shears, deck gun. Waterline at y = 0 when
// surfaced; the game puts it under.
export function submarineGeometry() {

	const kit = new GeoKit();
	const L = 95;
	const prof = [];
	const N = 40;
	for ( let i = 0; i <= N; i ++ ) {

		const u = i / N; // stern -> bow
		const z = - L / 2 + u * L;
		let r = 4.1;
		if ( u < 0.25 ) r *= Math.pow( Math.sin( ( u / 0.25 ) * Math.PI / 2 ), 0.9 );
		if ( u > 0.82 ) r *= Math.pow( Math.cos( ( ( u - 0.82 ) / 0.18 ) * Math.PI / 2 ), 0.6 );
		prof.push( new Vector2( Math.max( r, 0.02 ), z ) );

	}

	const hull = new LatheGeometry( prof, 28 );
	hull.rotateX( Math.PI / 2 );
	hull.scale( 1, 0.88, 1 );
	kit.add( 'sub', hull, { color: 0x1c2024, rough: 0.55, metal: 0.3 } );
	// casing deck and the tower
	kit.add( 'sub', box( 3.2, 0.5, 70 ), { color: 0x2a2d2f, rough: 0.8, metal: 0.1, matrix: mat4( 0, 3.75, 2 ) } );
	kit.add( 'sub', roundedBox( 3.4, 4.6, 14, 1.0 ), { color: 0x23272a, rough: 0.6, metal: 0.25, matrix: mat4( 0, 6.0, 6 ) } );
	kit.add( 'sub', roundedBox( 2.6, 1.4, 5, 0.5 ), { color: 0x23272a, rough: 0.6, metal: 0.25, matrix: mat4( 0, 8.8, 8.5 ) } );
	// periscope shears (tops 1.5 m under the surface at periscope depth: only the raised periscope shows)
	for ( const z of [ 4.5, 6.4 ] ) kit.add( 'sub', rod( new Vector3( 0, 8, z ), new Vector3( 0, 10.5, z ), 0.32, 10 ), { color: 0x2a2e31, rough: 0.5, metal: 0.4 } );
	// deck gun forward of the tower
	kit.add( 'sub', cylinder( 0.6, 0.7, 1.2, 12 ), { color: 0x2a2d2f, rough: 0.6, metal: 0.3, matrix: mat4( 0, 4.6, 18 ) } );
	kit.add( 'sub', rod( new Vector3( 0, 5.2, 18 ), new Vector3( 0, 5.6, 23 ), 0.14, 8 ), { color: 0x1a1c1d, rough: 0.5, metal: 0.5 } );
	// planes and rudder
	for ( const s of [ 1, - 1 ] ) {

		kit.add( 'sub', box( 4.2, 0.2, 1.6 ), { color: 0x1c2024, rough: 0.6, metal: 0.3, matrix: mat4( s * 4.6, 0, - 40 ) } );
		kit.add( 'sub', box( 3.6, 0.2, 1.4 ), { color: 0x1c2024, rough: 0.6, metal: 0.3, matrix: mat4( s * 4.2, 1.6, 38 ) } );

	}

	kit.add( 'sub', box( 0.25, 4.2, 2.4 ), { color: 0x1c2024, rough: 0.6, metal: 0.3, matrix: mat4( 0, - 0.5, - 46 ) } );
	return kit.merged( 'sub' );

}

// the red "B" (Bravo) flag an ammunition ship flies: dangerous cargo. Origin at the halyard's
// top, flag hanging below it and streaming aft (-Z)
export function ammoFlagGeometry() {

	const kit = new GeoKit();
	kit.add( 'f', box( 0.06, 1.7, 2.6 ), { color: 0xc4231c, rough: 0.8, metal: 0, matrix: mat4( 0, - 0.95, - 1.35 ) } );
	kit.add( 'f', rod( new Vector3( 0, 0, 0 ), new Vector3( 0, - 1.9, 0 ), 0.03, 4 ), { color: 0x222222, rough: 0.8, metal: 0 } );
	return kit.merged( 'f' );

}

// periscope head (the only part above water at periscope depth): tube + head window
export function periscopeGeometry() {

	const kit = new GeoKit();
	kit.add( 'p', cylinder( 0.18, 0.18, 10, 12 ), { color: 0x2a2e31, rough: 0.45, metal: 0.5, matrix: mat4( 0, - 5, 0 ) } );
	kit.add( 'p', cylinder( 0.1, 0.17, 0.6, 12 ), { color: 0x2a2e31, rough: 0.45, metal: 0.5, matrix: mat4( 0, 0.3, 0 ) } );
	return kit.merged( 'p' );

}

export function torpedoGeometry() {

	const kit = new GeoKit();
	const prof = [];
	const L = 6.25, R = 0.267;
	const N = 20;
	for ( let i = 0; i <= N; i ++ ) {

		const u = i / N;
		let r = R;
		if ( u > 0.9 ) r *= Math.sqrt( Math.max( 0, 1 - Math.pow( ( u - 0.9 ) / 0.1, 2 ) ) );
		if ( u < 0.15 ) r *= 0.35 + 0.65 * ( u / 0.15 );
		prof.push( new Vector2( Math.max( r, 0.01 ), - L / 2 + u * L ) );

	}

	const g = new LatheGeometry( prof, 14 );
	g.rotateX( Math.PI / 2 );
	kit.add( 't', g, { color: 0x5d625c, rough: 0.35, metal: 0.7 } );
	kit.add( 't', box( 0.9, 0.04, 0.3 ), { color: 0x3b3e3b, rough: 0.5, metal: 0.6, matrix: mat4( 0, 0, - L / 2 + 0.3 ) } );
	kit.add( 't', box( 0.04, 0.9, 0.3 ), { color: 0x3b3e3b, rough: 0.5, metal: 0.6, matrix: mat4( 0, 0, - L / 2 + 0.3 ) } );
	kit.add( 't', cylinder( 0.22, 0.22, 0.05, 10 ), { color: 0x8c7240, rough: 0.4, metal: 0.8, matrix: mat4( 0, 0, - L / 2 - 0.1, Math.PI / 2 ) } );
	return kit.merged( 't' );

}
