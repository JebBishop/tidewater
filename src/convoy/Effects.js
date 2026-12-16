import { Vector3, Color } from '../engine/index.js';
import { P } from './Particles.js';
import { G } from '../core/Globals.js';

const _v = new Vector3(), _w = new Vector3();
const rnd = ( a, b ) => a + Math.random() * ( b - a );

// Explosions, fires and smoke, shell splashes, depth-charge eruptions, gun flashes and torpedo
// bubbles, from the particle system, the wake field (foam and bubbles on the sea), short-lived
// local lights and the audio.
export class Effects {

	constructor( { particles, wake, lights, audio = null } ) {

		this.p = particles;
		this.wake = wake;
		this.lights = lights;
		this.audio = audio;
		this.flashes = [];
		this.shake = 0;

	}

	// a short point light (always lit, also in daylight)
	flash( pos, intensity, range, duration, color = [ 1, 0.62, 0.3 ] ) {

		const src = this.lights.add( { position: pos.clone(), color: new Color( ...color ), intensity, range, kind: 'flash', always: true } );
		this.flashes.push( { src, t: 0, duration, intensity } );

	}

	// Torpedo hit. big: the hit that sinks her (the magazine / cargo goes up), else a smaller blast.
	explosion( pos, big, cameraPos ) {

		const s = big ? 1 : 0.55;
		// water column thrown up by the warhead under the hull
		const n = big ? 70 : 38;
		for ( let i = 0; i < n; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.random();
			this.p.spawn( P.WATER, {
				pos: _v.set( pos.x + Math.cos( a ) * r * 6 * s, pos.y + rnd( 0, 4 ), pos.z + Math.sin( a ) * r * 6 * s ),
				vel: _w.set( Math.cos( a ) * r * 7 * s, rnd( 18, 42 ) * s * ( 1 - r * 0.5 ), Math.sin( a ) * r * 7 * s ),
				size: rnd( 2.5, 5 ) * s, grow: rnd( 1.5, 3.5 ), life: rnd( 3, 5.5 ), color: [ 0.82, 0.85, 0.87 ], alpha: 0.85, drag: 0.35, gravity: 9.8, windK: 0.4,
			} );

		}

		// fireball and the flash
		const nf = big ? 26 : 12;
		for ( let i = 0; i < nf; i ++ ) {

			this.p.spawn( P.FIRE, {
				pos: _v.set( pos.x + rnd( - 4, 4 ) * s, pos.y + rnd( 1, 8 ) * s, pos.z + rnd( - 4, 4 ) * s ),
				vel: _w.set( rnd( - 6, 6 ) * s, rnd( 4, 16 ) * s, rnd( - 6, 6 ) * s ),
				size: rnd( 4, 9 ) * s, grow: rnd( 3, 7 ) * s, life: rnd( 0.9, 2.2 ), color: [ 9, 3.4, 0.9 ], alpha: 1, drag: 1.4, rise: 3, windK: 0.3,
			} );

		}

		this.p.spawn( P.FLASH, { pos, size: 30 * s, grow: 40 * s, life: 0.35, color: [ 30, 18, 9 ], alpha: 1, drag: 0 } );
		// black smoke billowing up
		const ns = big ? 40 : 18;
		for ( let i = 0; i < ns; i ++ ) {

			this.p.spawn( P.SMOKE, {
				pos: _v.set( pos.x + rnd( - 5, 5 ) * s, pos.y + rnd( 2, 10 ) * s, pos.z + rnd( - 5, 5 ) * s ),
				vel: _w.set( rnd( - 3, 3 ), rnd( 6, 14 ) * s, rnd( - 3, 3 ) ),
				size: rnd( 4, 8 ) * s, grow: rnd( 2, 4 ), life: rnd( 7, 14 ), color: [ 0.11, 0.1, 0.09 ], alpha: 0.6, drag: 0.6, rise: 0.8, heat: 0.6, cool: 1.2, fadeIn: 0.4,
			} );

		}

		this.flash( pos.clone().setY( pos.y + 6 ), big ? 9000 : 4000, big ? 900 : 500, big ? 1.4 : 0.8 );
		this.wake.disc( pos.x, pos.z, big ? 34 : 22, 1.6, 1.4 );
		if ( cameraPos ) {

			const d = cameraPos.distanceTo( pos );
			this.shake = Math.max( this.shake, ( big ? 1 : 0.5 ) * Math.min( 1, 600 / Math.max( d, 60 ) ) );

		}

		if ( this.audio ) this.audio.explosion( pos, big );

	}

	// an ammunition ship blowing up: a fireball hundreds of metres high, burning debris thrown in
	// arcs, a towering column of smoke, a flash that lights the whole convoy
	catastrophe( pos, cameraPos ) {

		for ( let i = 0; i < 90; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.random();
			this.p.spawn( P.FIRE, {
				pos: _v.set( pos.x + Math.cos( a ) * r * 25, pos.y + rnd( 2, 30 ), pos.z + Math.sin( a ) * r * 25 ),
				vel: _w.set( Math.cos( a ) * r * 22, rnd( 25, 75 ), Math.sin( a ) * r * 22 ),
				size: rnd( 14, 30 ), grow: rnd( 10, 22 ), life: rnd( 1.6, 3.6 ), color: [ 10, 3.6, 0.9 ], alpha: 1, drag: 1.1, rise: 6, windK: 0.2,
			} );

		}

		// burning wreckage thrown out in arcs
		for ( let i = 0; i < 60; i ++ ) {

			const a = Math.random() * Math.PI * 2;
			const h = rnd( 15, 45 );
			this.p.spawn( P.FIRE, {
				pos: _v.set( pos.x, pos.y + 6, pos.z ),
				vel: _w.set( Math.cos( a ) * h, rnd( 25, 60 ), Math.sin( a ) * h ),
				size: rnd( 1.5, 3.5 ), grow: 0, life: rnd( 3, 6 ), color: [ 8, 3.2, 1 ], alpha: 1, drag: 0.05, gravity: 9.8, windK: 0, fadeIn: 0.02,
			} );

		}

		// the column of white water around her
		for ( let i = 0; i < 90; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.random();
			this.p.spawn( P.WATER, {
				pos: _v.set( pos.x + Math.cos( a ) * ( 20 + r * 40 ), 0.5, pos.z + Math.sin( a ) * ( 20 + r * 40 ) ),
				vel: _w.set( Math.cos( a ) * 12, rnd( 15, 45 ), Math.sin( a ) * 12 ),
				size: rnd( 4, 8 ), grow: rnd( 2, 4 ), life: rnd( 4, 6 ), color: [ 0.84, 0.87, 0.89 ], alpha: 0.85, drag: 0.3, gravity: 9.8, windK: 0.4,
			} );

		}

		// the smoke: a dark mushroom climbing far above the convoy and slowly drifting downwind
		for ( let i = 0; i < 160; i ++ ) {

			const k = Math.random();
			this.p.spawn( P.SMOKE, {
				pos: _v.set( pos.x + rnd( - 18, 18 ), pos.y + rnd( 5, 40 ), pos.z + rnd( - 18, 18 ) ),
				vel: _w.set( rnd( - 6, 6 ), 12 + k * 38, rnd( - 6, 6 ) ),
				size: rnd( 12, 26 ), grow: rnd( 3, 7 ), life: rnd( 30, 50 ), color: [ 0.1, 0.09, 0.085 ], alpha: 0.7, drag: 0.22, rise: 0.4, heat: 1, cool: 0.6, fadeIn: 0.3, windK: 0.6,
			} );

		}

		this.p.spawn( P.FLASH, { pos, size: 160, grow: 220, life: 0.6, color: [ 40, 24, 12 ], alpha: 1, drag: 0 } );
		this.flash( pos.clone().setY( pos.y + 40 ), 90000, 4000, 3.5, [ 1, 0.75, 0.45 ] );
		this.wake.disc( pos.x, pos.z, 80, 2, 2 );
		if ( cameraPos ) {

			const d = cameraPos.distanceTo( pos );
			this.shake = Math.max( this.shake, 2.2 * Math.min( 1, 1400 / Math.max( d, 120 ) ) );

		}

		if ( this.audio ) {

			this.audio.explosion( pos, true );
			this.audio.explosion( pos, true );

		}

	}

	// a dud: a clang and a small splash, no explosion
	dud( pos ) {

		for ( let i = 0; i < 6; i ++ ) this.p.spawn( P.WATER, { pos, vel: _w.set( rnd( - 2, 2 ), rnd( 3, 6 ), rnd( - 2, 2 ) ), size: rnd( 0.6, 1.2 ), grow: 1, life: 1.5, color: [ 0.85, 0.88, 0.9 ], alpha: 0.7, gravity: 9.8 } );
		if ( this.audio ) this.audio.dud( pos );

	}

	// shell splash: a white column
	splash( pos, size = 1 ) {

		for ( let i = 0; i < 16; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.random();
			this.p.spawn( P.WATER, {
				pos: _v.set( pos.x + Math.cos( a ) * r * 1.5, 0.3, pos.z + Math.sin( a ) * r * 1.5 ),
				vel: _w.set( Math.cos( a ) * r * 3, rnd( 10, 22 ) * size * ( 1 - r * 0.4 ), Math.sin( a ) * r * 3 ),
				size: rnd( 0.8, 1.6 ) * size, grow: rnd( 0.8, 1.6 ), life: rnd( 2, 3.2 ), color: [ 0.86, 0.89, 0.91 ], alpha: 0.8, drag: 0.3, gravity: 9.8, windK: 0.5,
			} );

		}

		this.wake.disc( pos.x, pos.z, 5 * size, 1.0, 0.7 );
		if ( this.audio ) this.audio.splash( pos, size );

	}

	// depth charge exploding at depth: a dome, then a column of white water
	depthCharge( pos, cameraPos ) {

		const depthK = Math.max( 0.35, 1 - ( - pos.y ) / 120 );
		for ( let i = 0; i < 55; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.random();
			this.p.spawn( P.WATER, {
				pos: _v.set( pos.x + Math.cos( a ) * r * 8, 0.5, pos.z + Math.sin( a ) * r * 8 ),
				vel: _w.set( Math.cos( a ) * r * 6, rnd( 12, 30 ) * depthK * ( 1 - r * 0.6 ), Math.sin( a ) * r * 6 ),
				size: rnd( 2, 4 ), grow: rnd( 1.5, 3 ), life: rnd( 3, 5 ), color: [ 0.84, 0.87, 0.89 ], alpha: 0.85, drag: 0.3, gravity: 9.8, windK: 0.4,
			} );

		}

		this.wake.disc( pos.x, pos.z, 26, 1.5, 1.5 );
		// under water: a burst of bubbles and a flash where it went off
		for ( let i = 0; i < 30; i ++ ) this.p.spawn( P.BUBBLE, { pos: _v.set( pos.x + rnd( - 5, 5 ), pos.y + rnd( - 3, 3 ), pos.z + rnd( - 5, 5 ) ), vel: _w.set( rnd( - 3, 3 ), rnd( 2, 6 ), rnd( - 3, 3 ) ), size: rnd( 0.6, 1.8 ), grow: 0.3, life: 9, color: [ 0.8, 0.88, 0.9 ], alpha: 0.6, drag: 1, rise: 2, windK: 0 } );
		this.flash( pos, 3000, 120, 0.25, [ 1, 0.85, 0.6 ] );
		if ( cameraPos ) {

			const d = cameraPos.distanceTo( pos );
			this.shake = Math.max( this.shake, Math.min( 1.4, 90 / Math.max( d, 15 ) ) );

		}

		if ( this.audio ) this.audio.depthCharge( pos );

	}

	gunFlash( pos ) {

		this.p.spawn( P.FIRE, { pos, size: 2.5, grow: 6, life: 0.18, color: [ 14, 8, 3 ], alpha: 1, drag: 0 } );
		for ( let i = 0; i < 5; i ++ ) this.p.spawn( P.SMOKE, { pos, vel: _w.set( rnd( - 2, 2 ), rnd( 0.5, 2 ), rnd( - 2, 2 ) ), size: rnd( 1.2, 2 ), grow: 2.5, life: rnd( 3, 5 ), color: [ 0.5, 0.5, 0.5 ], alpha: 0.5, drag: 1.2 } );
		this.flash( pos, 1500, 150, 0.15 );
		if ( this.audio ) this.audio.gun( pos );

	}

	// Fires burning on a ship: smoke streaming downwind, flames at night show more. Called each frame.
	shipFires( ship, dt ) {

		for ( const f of ship.fires ) {

			if ( ship.state === 'sunk' ) break;
			f.acc = ( f.acc || 0 ) + dt * ( 5 + 9 * f.strength );
			const p = ship.toWorld( f.local, _v );
			if ( p.y < - 1 ) continue; // under water now
			while ( f.acc > 1 ) {

				f.acc -= 1;
				this.p.spawn( P.SMOKE, {
					pos: _w.set( p.x + rnd( - 2, 2 ), p.y + rnd( 0, 2 ), p.z + rnd( - 2, 2 ) ),
					vel: new Vector3( ship.velocity.x * 0.3, rnd( 3, 6 ), ship.velocity.z * 0.3 ),
					size: rnd( 2, 4 ) * ( 0.6 + f.strength ), grow: rnd( 1.5, 3 ), life: rnd( 12, 22 ), color: [ 0.12, 0.11, 0.1 ], alpha: 0.45, drag: 0.4, rise: 0.4, heat: 0.5 * f.strength, cool: 0.8, fadeIn: 0.6,
				} );
				if ( Math.random() < 0.55 ) this.p.spawn( P.FIRE, { pos: _w.set( p.x + rnd( - 2, 2 ), p.y + rnd( 0, 1.5 ), p.z + rnd( - 2, 2 ) ), vel: new Vector3( 0, rnd( 2, 5 ), 0 ), size: rnd( 1.2, 2.6 ) * ( 0.6 + f.strength ), grow: 1, life: rnd( 0.5, 1.1 ), color: [ 8, 2.8, 0.7 ], alpha: 0.9, drag: 1, windK: 0.5 } );

			}

		}

	}

	// funnel smoke from the merchants (thin, coal-fired ships smoke more)
	funnelSmoke( ship, dt ) {

		if ( ! ship.afloat ) return;
		ship._smokeAcc = ( ship._smokeAcc || 0 ) + dt * ( ship.escort ? 0.8 : 1.6 );
		if ( ship._smokeAcc < 1 ) return;
		ship._smokeAcc -= 1;
		const top = ship.funnelTop || ( ship.funnelTop = new Vector3( 0, ship.model.deckAt( 0 ) + 12, ship.cls === 'tanker' ? - 66 : ship.cls === 'bigFreighter' ? - 6 : - 2 ) );
		const p = ship.toWorld( top, _v );
		this.p.spawn( P.SMOKE, { pos: p, vel: _w.set( ship.velocity.x * 0.2, 2, ship.velocity.z * 0.2 ), size: rnd( 1.5, 2.5 ), grow: 1.4, life: rnd( 14, 22 ), color: [ 0.17, 0.165, 0.16 ], alpha: 0.32, drag: 0.5, fadeIn: 1.2 } );

	}

	// a torpedo's exhaust breaking the surface: small white boils along the track, the line a
	// lookout (or a periscope, low over the water) actually sees
	trackBoil( x, z ) {

		for ( let i = 0; i < 2; i ++ ) {

			this.p.spawn( P.WATER, {
				// (spray thrown up by the breaking bubbles: high enough to show over the crests between)
				pos: _v.set( x + rnd( - 1.2, 1.2 ), rnd( 0.5, 1.2 ) + 0.25 * Math.max( 0, G.windSpeed.value - 7 ), z + rnd( - 1.2, 1.2 ) ),
				vel: _w.set( rnd( - 0.3, 0.3 ), rnd( 0.2, 0.6 ), rnd( - 0.3, 0.3 ) ),
				size: rnd( 1.4, 2.4 ), grow: rnd( 0.3, 0.6 ), life: rnd( 5, 8 ), color: [ 0.92, 0.94, 0.96 ], alpha: 0.75, drag: 1.5, gravity: 0, windK: 0.15, fadeIn: 0.15,
			} );

		}

	}

	torpedoBubbles( pos, dt ) {

		if ( Math.random() < dt * 25 ) this.p.spawn( P.BUBBLE, { pos, vel: _w.set( rnd( - 0.3, 0.3 ), rnd( 0.3, 1 ), rnd( - 0.3, 0.3 ) ), size: rnd( 0.05, 0.16 ), grow: 0.02, life: 6, color: [ 0.85, 0.92, 0.95 ], alpha: 0.7, drag: 2, rise: 0.6, windK: 0, fadeIn: 0.05 } );

	}

	update( dt ) {

		for ( let i = this.flashes.length - 1; i >= 0; i -- ) {

			const f = this.flashes[ i ];
			f.t += dt;
			const k = Math.max( 0, 1 - f.t / f.duration );
			f.src.intensity = f.intensity * k * k;
			if ( f.t >= f.duration ) {

				const j = this.lights.sources.indexOf( f.src );
				if ( j >= 0 ) this.lights.sources.splice( j, 1 );
				this.flashes.splice( i, 1 );

			}

		}

		this.shake *= Math.exp( - dt * 2.2 );

	}

}
