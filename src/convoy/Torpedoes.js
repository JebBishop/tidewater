import { Mesh, Vector3, MathUtils } from '../engine/index.js';
import { torpedoGeometry, shipMaterial } from './ShipModels.js';
import { headingVector, wrapAngle } from './Ship.js';

const _q = new Vector3();
export const TORPEDO_SPEED = 23.1; // m/s (45 knots, Mk 14 high speed)
export const TORPEDO_RANGE = 4100; // m
export const GYRO_LIMIT = 100 * Math.PI / 180; // the gyro can angle a shot this far either side of the bow
const RUN_DEPTH = - 3.0;
const TRACK_DELAY = 2.5; // s for the bubbles to reach the surface
const TRACK_WIDTH = 3.5; // half-width of the surfaced bubble track (m)
const TURN_RATE = 0.45; // gyro turn rate (rad/s)
const LINE_GAIN = 55; // m: cross-track error that steers 45 degrees back toward the firing line
const DUD_CHANCE = 0.08;

const _v = new Vector3(), _p = new Vector3();

// Torpedoes: leave the bow tubes on the boat's heading, turn onto the firing line (the periscope's
// line of sight on the bearing it fired on: the fire-control computer corrects the gyro angle for
// the tubes being ahead of the periscope, so the fish runs down the periscope's centre line), settle
// at the running depth and run straight (or erratically, porpoising, in heavy seas) until they hit or run
// out. Each one draws its bubble track on the sea a few seconds behind it, as a real steam
// torpedo's exhaust does: the track points back at the submarine.
export class Torpedoes {

	constructor( { scene, game } ) {

		this.scene = scene;
		this.game = game;
		this.list = [];
		this.geometry = torpedoGeometry();
		this.track = []; // { x, z, px, pz, t } segments waiting to surface
		this.time = 0;
		this.duds = true;

	}

	get running() {

		return this.list.length;

	}

	clear() {

		for ( const t of this.list ) this.scene.remove( t.mesh );
		this.list.length = 0;
		this.track.length = 0;

	}

	// sub: Submarine; course: firing bearing (compass rad); erratic: chance of a broaching / erratic
	// run; origin: the point the firing line starts from (the periscope), default the bow
	fire( sub, course, erratic = 0, origin = null ) {

		const mesh = new Mesh( this.geometry, shipMaterial() );
		mesh.castShadow = false;
		mesh.rotation.order = 'YXZ';
		this.scene.add( mesh );
		const t = {
			mesh,
			position: sub.bow( new Vector3() ),
			heading: sub.heading,
			course,
			origin: origin ? { x: origin.x, z: origin.z } : null,
			speed: sub.speed + 2,
			run: 0,
			depth: sub.depth - 1,
			dud: this.duds && Math.random() < DUD_CHANCE,
			erratic: Math.random() < erratic,
			id: Math.random(),
			lastTrack: null,
			alive: true,
		};
		t.position.y = t.depth;
		this.list.push( t );
		return t;

	}

	update( dt, ships ) {

		this.time += dt;
		const game = this.game;
		for ( let i = this.list.length - 1; i >= 0; i -- ) {

			const t = this.list[ i ];
			t.speed = Math.min( TORPEDO_SPEED, t.speed + 6 * dt );
			// after 30 m the gyro steers onto the firing line
			if ( t.run > 30 ) {

				let target = t.course;
				if ( t.origin ) {

					// cross-track error from the line (positive: right of it, looking along it)
					const e = ( t.position.x - t.origin.x ) * Math.cos( t.course ) + ( t.position.z - t.origin.z ) * Math.sin( t.course );
					target -= Math.atan( e / LINE_GAIN );

				}

				// a faulty gyro: the fish wanders a little either side of its line
				if ( t.erratic ) target += Math.sin( this.time * 0.7 + t.id * 50 ) * 0.12;
				const err = wrapAngle( target - t.heading );
				t.heading = wrapAngle( t.heading + MathUtils.clamp( err, - TURN_RATE * dt, TURN_RATE * dt ) );

			}

			const f = headingVector( t.heading, _v );
			const step = t.speed * dt;
			t.run += step;
			// settle to the running depth; an erratic fish porpoises up to the surface
			let depthTarget = RUN_DEPTH;
			if ( t.erratic && t.run > 300 ) depthTarget = - 0.4 + Math.sin( t.run * 0.025 ) * 1.6;
			t.depth += MathUtils.clamp( depthTarget - t.depth, - 1.5 * dt, 1.5 * dt );
			// sample the step finely so a fast torpedo cannot skip through a narrow hull
			const nSub = Math.max( 1, Math.ceil( step / 2 ) );
			let hit = null;
			for ( let k = 1; k <= nSub && ! hit; k ++ ) {

				_p.copy( t.position ).addScaledVector( f, step * k / nSub );
				_p.y = t.depth;
				for ( const s of ships ) {

					if ( ! s.afloat ) continue;
					const u = s.hitTest( _p );
					if ( u >= 0 ) {

						hit = { ship: s, u, at: _p.clone() };
						break;

					}

				}

			}

			t.position.addScaledVector( f, step );
			t.position.y = t.depth;
			t.mesh.position.copy( t.position );
			t.mesh.rotation.set( 0, Math.PI - t.heading, 0 );
			t.mesh.updateMatrixWorld( true );

			// bubble track (surfaces TRACK_DELAY s later), bubbles around the propellers
			if ( ! t.lastTrack || Math.hypot( t.position.x - t.lastTrack.x, t.position.z - t.lastTrack.z ) > 4 ) {

				const p = { x: t.position.x, z: t.position.z };
				if ( t.lastTrack ) this.track.push( { x: p.x, z: p.z, px: t.lastTrack.x, pz: t.lastTrack.z, t: this.time + TRACK_DELAY } );
				t.lastTrack = p;

			}

			if ( t.depth > - 1 ) game.wakeField.stamp( t.position.x, t.position.z, t.position.x - f.x * 6, t.position.z - f.z * 6, 1.4, 1.2, 0.8 );
			game.effects.torpedoBubbles( _p.copy( t.position ).addScaledVector( f, - 3.4 ), dt );

			if ( ! t.missed && t.run > 250 && ( t.checkT = ( t.checkT || 0 ) - dt ) <= 0 ) {

				t.checkT = 0.5;
				t.missed = ! this.canStillHit( t, ships );
				if ( t.missed ) game.onTorpedoMissed( t );

			}

			if ( hit ) {

				this.remove( i );
				game.onTorpedoHit( t, hit.ship, hit.u, hit.at );

			} else if ( t.run > TORPEDO_RANGE ) {

				this.remove( i );
				game.onTorpedoMiss( t );

			}

		}

		// surfacing bubble tracks
		let w = 0;
		for ( let i = 0; i < this.track.length; i ++ ) {

			const s = this.track[ i ];
			if ( s.t <= this.time ) {

				game.wakeField.stamp( s.px, s.pz, s.x, s.z, TRACK_WIDTH, 1.0, 1.0 );
				game.effects.trackBoil( s.x, s.z );

			}
			else this.track[ w ++ ] = s;

		}

		this.track.length = w;

	}

	// Can this torpedo still reach any ship afloat? Not if every one is behind it, or so far off its
	// track that she could not steam into its path before it runs out.
	canStillHit( t, ships ) {

		// along the firing line it is settling onto, not its heading while it is still turning
		const f = headingVector( t.erratic ? t.heading : t.course, _q );
		const left = TORPEDO_RANGE - t.run;
		for ( const s of ships ) {

			if ( ! s.afloat ) continue;
			const dx = s.position.x - t.position.x, dz = s.position.z - t.position.z;
			const along = dx * f.x + dz * f.z;
			const half = s.length * 0.5;
			if ( along < - half - 10 || along > left + half ) continue;
			const tReach = Math.max( 0, along ) / TORPEDO_SPEED;
			const across = Math.abs( dx * f.z - dz * f.x );
			if ( across < half + 25 + Math.max( Math.abs( s.speed ), s.maxSpeed || 0 ) * tReach * 1.2 ) return true;

		}

		return false;

	}

	// running torpedoes still worth watching
	get live() {

		return this.list.filter( ( t ) => ! t.missed );

	}

	remove( i ) {

		const t = this.list[ i ];
		t.alive = false;
		this.scene.remove( t.mesh );
		this.list.splice( i, 1 );

	}

}
