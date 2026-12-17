import { Vector3, MathUtils } from '../engine/index.js';
import { Ship, headingVector, headingTo, wrapAngle } from './Ship.js';

const _a = new Vector3(), _b = new Vector3();

const MERCHANT_NAMES = [ 'Empire Heron', 'Cape Race', 'Stanvac Cairo', 'Hatimura', 'Fort Lamy', 'Ocean Vigour', 'Saint Usk', 'Jeremiah Van Rensselaer',
	'Pan Norway', 'Athelqueen', 'Kingsbury', 'Daghestan', 'Esso Bolivar', 'Mount Taygetus', 'Bonneville', 'Henry R. Mallory', 'Gloucester City', 'Glenapp' ];
const ESCORT_NAMES = { corvette: [ 'HMS Periwinkle', 'HMS Gladiolus', 'HMCS Sackville', 'HMS Snowflake', 'HMS Loosestrife' ], cutter: [ 'USCGC Spencer', 'USCGC Campbell', 'USCGC Ingham' ], destroyer: [ 'HMS Harvester', 'USS Ludlow', 'HMS Vanoc', 'HMS Keppel' ] };
const ESCORT_STATIONS = [ [ 0, 750 ], [ 620, 250 ], [ - 620, 250 ], [ 560, - 450 ], [ - 560, - 450 ], [ 0, - 850 ] ]; // (across, along) from the convoy centre

// The convoy: merchant columns steaming on a common (zig-zagging) course, escorts screening them.
// Escorts hunt the submarine when they see it (periscope, torpedo tracks) or hear it (ASDIC):
// they run in at full speed firing their guns, drop depth-charge patterns over its estimated
// position, open out and come back while they hold contact; without contact for a while they return
// to their stations.
export class Convoy {

	constructor( { scene, game } ) {

		this.scene = scene;
		this.game = game;
		this.ships = [];
		this.center = new Vector3();
		this.course = 0;
		this.baseCourse = 0;
		this.speed = 6.5;
		this.legT = 0;
		this.legLen = 120;
		this.alarm = 0; // > 0: general alarm, seconds left
		this.contacts = new Map(); // ship pair → time of last contact

	}

	clear() {

		this.contacts = new Map();

		for ( const s of this.ships ) s.dispose();
		this.ships.length = 0;

	}

	// A new convoy for this sea state, crossing ahead of the submarine at `sub`.
	spawn( sea, sub, rng = Math.random ) {

		this.clear();
		this.sea = sea;
		this.speed = sea.convoySpeed;
		// course across the submarine's bow, passing 900-1300 m from it
		const side = rng() < 0.5 ? 1 : - 1;
		this.baseCourse = this.course = rng() * Math.PI * 2;
		const fwd = headingVector( this.course, new Vector3() );
		const right = new Vector3( - fwd.z, 0, fwd.x ); // starboard of the course
		const cpa = 950 + rng() * 350;
		const start = 1400 + rng() * 400;
		this.center.copy( sub ).addScaledVector( right, side * cpa ).addScaledVector( fwd, - start );
		this.legT = 0;
		this.legLen = 90 + rng() * 60;
		this.zigSign = rng() < 0.5 ? 1 : - 1;
		this.alarm = 0;

		// merchants in columns
		const nM = sea.merchants;
		const cols = nM <= 6 ? 2 : 3;
		const rows = Math.ceil( nM / cols );
		const types = [ 'freighter', 'tanker', 'freighter', 'bigFreighter', 'freighter', 'tanker', 'freighter', 'bigFreighter' ];
		const names = [ ...MERCHANT_NAMES ].sort( () => rng() - 0.5 );
		let k = 0;
		for ( let r = 0; r < rows; r ++ ) for ( let c = 0; c < cols && k < nM; c ++, k ++ ) {

			const cls = types[ ( k + Math.floor( rng() * 3 ) ) % types.length ];
			const ship = new Ship( { cls, variant: cls === 'freighter' ? ( rng() < 0.35 ? 3 : 0 ) : 0, name: names[ k % names.length ], scene: this.scene } );
			ship.station = new Vector3( ( c - ( cols - 1 ) / 2 ) * 340 + ( rng() - 0.5 ) * 40, 0, ( ( rows - 1 ) / 2 - r ) * 300 + ( rng() - 0.5 ) * 40 ); // (across, 0, along)
			this.ships.push( ship );

		}

		// the ammunition ship: a freighter in the middle of the convoy, where the columns shelter her
		const cargo = this.ships.filter( ( s ) => s.cls !== 'tanker' );
		const pool = cargo.length ? cargo : this.ships;
		pool.sort( ( a, b ) => a.station.lengthSq() - b.station.lengthSq() )[ 0 ].makeAmmo();

		// escorts
		const ecls = [ 'destroyer', 'corvette', 'corvette', 'cutter', 'corvette', 'destroyer' ];
		const used = {};
		for ( let i = 0; i < sea.escorts; i ++ ) {

			const cls = ecls[ i ];
			used[ cls ] = ( used[ cls ] || 0 ) + 1;
			const ship = new Ship( { cls, name: ESCORT_NAMES[ cls ][ ( used[ cls ] - 1 ) % ESCORT_NAMES[ cls ].length ], scene: this.scene } );
			const [ ax, al ] = ESCORT_STATIONS[ i ];
			ship.station = new Vector3( ax, 0, al );
			ship.ai = { state: 'screen', weave: rng() * 100, known: new Vector3(), contactT: - 1e9, gunT: 3 + rng() * 3, gunErr: 140, dcT: 0, runOut: 0, lastSeen: - 1e9 };
			this.ships.push( ship );

		}

		for ( const s of this.ships ) {

			this.stationPoint( s, _a );
			s.place( _a.x, _a.z, this.course, this.speed );

		}

	}

	// world position of a ship's station
	stationPoint( ship, out ) {

		const fwd = headingVector( this.course, _b );
		const ax = ship.station.x, al = ship.station.z;
		// across = starboard of the course: (-fwd.z, fwd.x)
		return out.set( this.center.x + fwd.x * al - fwd.z * ax, 0, this.center.z + fwd.z * al + fwd.x * ax );

	}

	get merchants() {

		return this.ships.filter( ( s ) => ! s.escort );

	}

	get escorts() {

		return this.ships.filter( ( s ) => s.escort );

	}

	raiseAlarm( seconds = 90 ) {

		this.alarm = Math.max( this.alarm, seconds );
		// a general alarm: the convoy turns away from the threat (an emergency turn)
		if ( ! this._turnedAway ) {

			this._turnedAway = true;
			const sub = this.game.sub.position;
			const away = headingTo( sub, this.center );
			const d = wrapAngle( away - this.baseCourse );
			this.baseCourse = wrapAngle( this.baseCourse + MathUtils.clamp( d, - 0.6, 0.6 ) * 0.6 );

		}

	}

	// Torpedo tracks or an explosion give away roughly where the submarine is: the nearest escorts
	// (up to `n`) within `radius` run in to search there.
	alertEscorts( estimate, err, time, n = 2, radius = 3500 ) {

		const list = this.escorts.filter( ( e ) => e.afloat && e.position.distanceTo( estimate ) < radius ).sort( ( a, b ) => a.position.distanceTo( estimate ) - b.position.distanceTo( estimate ) );
		for ( const e of list.slice( 0, n ) ) {

			const ai = e.ai;
			ai.known.copy( estimate ).add( _a.set( ( Math.random() - 0.5 ) * err, 0, ( Math.random() - 0.5 ) * err ) );
			ai.knownVel = null;
			ai.contactT = time;
			if ( ai.state === 'screen' ) {

				ai.state = 'hunt';
				ai.gunErr = 160;
				this.game.onEscortContact( e, 'tracks' );

			}

		}

		this.raiseAlarm( 90 );

	}

	update( dt, time ) {

		// ---- course: zig-zag legs about the base course
		this.legT += dt;
		if ( this.legT > this.legLen ) {

			this.legT = 0;
			this.legLen = 80 + Math.random() * 70;
			this.zigSign = - this.zigSign;

		}

		const zig = MathUtils.degToRad( this.sea.zigzag ) * this.zigSign;
		const targetCourse = wrapAngle( this.baseCourse + zig );
		this.course = wrapAngle( this.course + MathUtils.clamp( wrapAngle( targetCourse - this.course ), - 0.004 * dt * 60, 0.004 * dt * 60 ) );
		const fwd = headingVector( this.course, _b );
		const alarmBoost = this.alarm > 0 ? 1.12 : 1;
		this.center.addScaledVector( fwd, this.speed * alarmBoost * dt );
		if ( this.alarm > 0 ) this.alarm -= dt;

		for ( const s of this.ships ) {

			if ( s.state !== 'afloat' ) continue;
			if ( s.escort ) this.updateEscort( s, dt, time );
			else this.keepStation( s, this.speed * alarmBoost );

		}

		this.avoid();
		for ( const s of this.ships ) if ( s.state !== 'sunk' ) s.update( dt );
		this.collide( time );

		// ships sunk long ago are removed from the scene
		for ( const s of this.ships ) if ( s.state === 'sunk' && s.group.parent ) s.dispose();

	}

	// ------------------------------------------------------------------ ships and each other

	// Rule of the road, roughly: a ship that will pass within a hull length or so of another in the
	// next minute turns away from it and, if the other is ahead, eases her speed. Applied on top of
	// whatever course the station keeping or the escort's hunt asked for.
	avoid() {

		const list = this.ships.filter( ( s ) => s.state !== 'sunk' );
		for ( const s of list ) {

			if ( ! s.afloat ) continue;
			const fs = s.forward;
			let turn = 0, slow = 1;
			for ( const o of list ) {

				if ( o === s ) continue;
				const dx = o.position.x - s.position.x, dz = o.position.z - s.position.z;
				const reach = ( s.length + o.length ) * 0.5;
				if ( dx * dx + dz * dz > ( reach * 6 ) ** 2 ) continue;
				// closest approach on present courses
				const vx = o.velocity.x - s.velocity.x, vz = o.velocity.z - s.velocity.z;
				const vv = vx * vx + vz * vz;
				const t = vv > 1e-4 ? MathUtils.clamp( - ( dx * vx + dz * vz ) / vv, 0, 60 ) : 0;
				const cx = dx + vx * t, cz = dz + vz * t;
				const miss = Math.hypot( cx, cz );
				const safe = reach * 0.55 + ( s.spec.beam + o.spec.beam ) + 25;
				if ( miss > safe ) continue;
				const urgency = ( 1 - t / 60 ) * ( 1 - miss / safe );
				// the other ship's side of us: to starboard (+) or port (-)
				const side = dx * Math.cos( s.heading ) + dz * Math.sin( s.heading );
				turn -= Math.sign( side || 1 ) * urgency;
				if ( dx * fs.x + dz * fs.z > 0 ) slow = Math.min( slow, 1 - 0.6 * urgency );

			}

			if ( turn !== 0 ) s.desiredHeading = wrapAngle( s.heading + MathUtils.clamp( turn, - 1, 1 ) * 0.9 );
			s.targetSpeed *= slow;

		}

	}

	// Hulls cannot pass through each other: each is a capsule (its length, its beam) in the horizontal.
	// Overlapping pairs are pushed apart (the lighter ship moves more) and both lose way; the first
	// contact of a pair is a collision, which damages both ships (ConvoyGame.onCollision).
	collide( time ) {

		const list = this.ships.filter( ( s ) => s.state !== 'sunk' && s.sink < s.spec.draft + s.spec.freeboard );
		for ( let i = 0; i < list.length; i ++ ) for ( let j = i + 1; j < list.length; j ++ ) {

			const a = list[ i ], b = list[ j ];
			const ra = a.spec.beam * 0.5, rb = b.spec.beam * 0.5;
			const dx = b.position.x - a.position.x, dz = b.position.z - a.position.z;
			if ( dx * dx + dz * dz > ( ( a.length + b.length ) * 0.5 + ra + rb ) ** 2 ) continue;
			const c = closestOnCapsules( a, b );
			if ( c.dist >= ra + rb ) continue;
			const nx = c.nx, nz = c.nz;
			const overlap = ra + rb - c.dist;
			const ma = a.length * a.spec.beam, mb = b.length * b.spec.beam;
			const ka = mb / ( ma + mb ), kb = ma / ( ma + mb );
			a.position.x -= nx * overlap * ka; a.position.z -= nz * overlap * ka;
			b.position.x += nx * overlap * kb; b.position.z += nz * overlap * kb;
			// closing speed along the normal, before the shove
			const closing = ( a.velocity.x - b.velocity.x ) * nx + ( a.velocity.z - b.velocity.z ) * nz;
			a.speed *= 0.97; b.speed *= 0.97;
			const key = a.seed < b.seed ? `${ a.seed }|${ b.seed }` : `${ b.seed }|${ a.seed }`;
			const last = this.contacts.get( key );
			this.contacts.set( key, time );
			if ( last !== undefined && time - last < 20 ) continue; // the same scrape, still going on
			if ( closing < 0.3 ) continue; // touching, not striking
			a.speed *= 0.5; b.speed *= 0.5;
			const at = new Vector3( ( c.ax + c.bx ) * 0.5, 0.5, ( c.az + c.bz ) * 0.5 );
			this.game.onCollision( a, b, at, closing );

		}

	}

	keepStation( s, speed ) {

		this.stationPoint( s, _a );
		const fwd = headingVector( this.course, new Vector3() );
		// aim at a point ahead of the station; speed up / slow down for the along-track error
		_a.addScaledVector( fwd, 260 );
		s.desiredHeading = headingTo( s.position, _a );
		const along = ( _a.x - s.position.x ) * fwd.x + ( _a.z - s.position.z ) * fwd.z - 260;
		s.targetSpeed = MathUtils.clamp( speed + along * 0.01, speed * 0.6, s.maxSpeed );

	}

	// ------------------------------------------------------------------ escorts

	updateEscort( s, dt, time ) {

		const ai = s.ai;
		const game = this.game;
		const sub = game.sub;
		const sea = this.sea;
		const range = s.position.distanceTo( sub.position );

		// ---- lookouts and ASDIC, twice a second
		ai.senseT = ( ai.senseT ?? Math.random() * 0.5 ) - dt;
		if ( ai.senseT <= 0 ) {

			ai.senseT = 0.5;
			const vis = game.subVisibility( s.position, range ); // 0..1 chance per second of a sighting
			const asdic = sub.depth > - 5 ? 0 : 0.12 * sea.lookout * ( 1 - MathUtils.smoothstep( range, 350, 1500 ) ) * ( sub.speed > 3 ? 1.4 : 0.8 ) * ( 1 - 0.08 * ( sea.beaufort - 4 ) );
			let detected = null;
			if ( Math.random() < vis * 0.5 ) detected = 'sight';
			else if ( Math.random() < asdic * 0.5 ) detected = 'asdic';
			if ( detected ) {

				const err = detected === 'sight' ? 25 + range * 0.02 : 60 + range * 0.05;
				ai.known.copy( sub.position ).add( _a.set( ( Math.random() - 0.5 ) * err, 0, ( Math.random() - 0.5 ) * err ) );
				ai.knownVel = sub.velocity.clone();
				ai.contactT = time;
				if ( detected === 'sight' ) ai.lastSeen = time;
				if ( ai.state === 'screen' ) {

					ai.state = 'hunt';
					ai.gunErr = 140;
					game.onEscortContact( s, detected );
					this.raiseAlarm( 60 );

				}

			}

		}

		if ( ai.state !== 'screen' && time - ai.contactT > 50 ) {

			ai.state = 'screen';
			game.onEscortLostContact( s );

		}

		if ( ai.state === 'screen' ) {

			// weave about the station
			this.stationPoint( s, _a );
			const fwd = headingVector( this.course, new Vector3() );
			const across = new Vector3( - fwd.z, 0, fwd.x );
			_a.addScaledVector( across, Math.sin( time * 0.05 + ai.weave ) * 180 ).addScaledVector( fwd, 300 );
			s.desiredHeading = headingTo( s.position, _a );
			const along = ( _a.x - s.position.x ) * fwd.x + ( _a.z - s.position.z ) * fwd.z - 300;
			s.targetSpeed = MathUtils.clamp( this.speed + along * 0.012, this.speed * 0.7, s.maxSpeed * 0.8 );
			return;

		}

		// an alarm (torpedo track, explosion) without a contact: search around the estimated position
		// ---- hunting: run at the estimated position (led by the last known motion)
		const age = time - ai.contactT;
		const target = _a.copy( ai.known );
		if ( ai.knownVel ) target.addScaledVector( ai.knownVel, Math.min( age, 30 ) );
		const dTarget = Math.hypot( target.x - s.position.x, target.z - s.position.z );

		if ( ai.state === 'hunt' ) {

			s.desiredHeading = headingTo( s.position, target );
			s.targetSpeed = dTarget > 300 ? s.maxSpeed : s.maxSpeed * 0.75;
			// guns: only while the periscope (or the boat) is in sight
			ai.gunT -= dt;
			if ( ai.gunT <= 0 && time - ai.lastSeen < 6 && range < 4000 && range > 250 ) {

				ai.gunT = 3.5 + Math.random() * 2.5;
				game.escortFires( s, ai.gunErr );
				ai.gunErr = Math.max( 10, ai.gunErr * 0.72 );

			}

			if ( dTarget < 70 ) {

				// over the target: a pattern of depth charges, then open out to turn and come back
				game.dropPattern( s, sea.beaufort >= 7 ? 7 : 5 );
				ai.state = 'open';
				ai.runOut = 650;

			}

		} else if ( ai.state === 'open' ) {

			s.targetSpeed = s.maxSpeed;
			ai.runOut -= s.speed * dt;
			if ( ai.runOut <= 0 ) ai.state = 'hunt';

		}

	}

}

// closest points between two ships' hull capsules (horizontal): the keel lines from stern to bow,
// shortened by half a beam at each end
function closestOnCapsules( a, b ) {

	const fa = a.forward, fb = b.forward;
	const ha = Math.max( 0, a.length * 0.5 - a.spec.beam * 0.5 ), hb = Math.max( 0, b.length * 0.5 - b.spec.beam * 0.5 );
	const p1x = a.position.x - fa.x * ha, p1z = a.position.z - fa.z * ha;
	const d1x = fa.x * 2 * ha, d1z = fa.z * 2 * ha;
	const p2x = b.position.x - fb.x * hb, p2z = b.position.z - fb.z * hb;
	const d2x = fb.x * 2 * hb, d2z = fb.z * 2 * hb;
	const rx = p1x - p2x, rz = p1z - p2z;
	const A = d1x * d1x + d1z * d1z, E = d2x * d2x + d2z * d2z, F = d2x * rx + d2z * rz;
	let s = 0, t = 0;
	const C = d1x * rx + d1z * rz, B = d1x * d2x + d1z * d2z;
	const den = A * E - B * B;
	s = den > 1e-6 ? MathUtils.clamp( ( B * F - C * E ) / den, 0, 1 ) : 0;
	t = E > 1e-6 ? ( B * s + F ) / E : 0;
	if ( t < 0 ) { t = 0; s = A > 1e-6 ? MathUtils.clamp( - C / A, 0, 1 ) : 0; }
	else if ( t > 1 ) { t = 1; s = A > 1e-6 ? MathUtils.clamp( ( B - C ) / A, 0, 1 ) : 0; }
	const ax = p1x + d1x * s, az = p1z + d1z * s, bx = p2x + d2x * t, bz = p2z + d2z * t;
	let nx = bx - ax, nz = bz - az;
	let dist = Math.hypot( nx, nz );
	if ( dist < 1e-4 ) { nx = - fa.z; nz = fa.x; dist = 1e-4; } else { nx /= dist; nz /= dist; }
	return { ax, az, bx, bz, nx, nz, dist };

}
