import { Group, Mesh, Vector3, Matrix4, MathUtils } from '../engine/index.js';
import { SHIP_CLASSES, hitsToSink } from './rules.js';
import { shipGeometry, shipMaterial, ammoFlagGeometry } from './ShipModels.js';

const _v = new Vector3();
const _m = new Matrix4();

// compass heading (rad, 0 = north = -z, clockwise) -> unit vector on the sea
export function headingVector( h, out = new Vector3() ) {

	return out.set( Math.sin( h ), 0, - Math.cos( h ) );

}

export function headingTo( from, to ) {

	return Math.atan2( to.x - from.x, - ( to.z - from.z ) );

}

export function wrapAngle( a ) {

	return Math.atan2( Math.sin( a ), Math.cos( a ) );

}

// One ship of the convoy: steering, speed, riding the waves (four water-height samples, bow,
// stern and both beams, low-passed by the ship's size), damage, fires and sinking.
//
// Ship frame: +Z bow, +Y up, local +X is the port side (rotation.y = PI - heading).
export class Ship {

	constructor( { cls, variant = 0, name, scene } ) {

		this.cls = cls;
		this.spec = SHIP_CLASSES[ cls ];
		this.name = name;
		this.escort = this.spec.escort;
		const g = this.model = shipGeometry( cls, variant );
		this.group = new Group();
		this.group.rotation.order = 'YXZ';
		this.mesh = new Mesh( g.geometry, shipMaterial() );
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
		this.group.add( this.mesh );
		// close-range detail (rails, rigging, windows...): only drawn when she is big on screen
		this.detail = new Mesh( g.detail, shipMaterial() );
		this.detail.visible = false;
		this.group.add( this.detail );
		scene.add( this.group );
		this.scene = scene;

		this.position = new Vector3();
		this.velocity = new Vector3();
		// her course and speed as fire control would estimate them: averaged over about 12 s, so a
		// zig-zag or a change of revolutions comes through steadily, not frame by frame
		this.estVelocity = new Vector3();
		this.heading = 0;
		this.desiredHeading = 0;
		this.speed = 0;
		this.targetSpeed = 0;
		this.maxSpeed = this.spec.maxSpeed;
		this.turnRadius = this.escort ? this.spec.length * 3 : this.spec.length * 4.5;

		this.heave = 0; this.pitch = 0; this.roll = 0;
		this.heaveV = 0; this.pitchV = 0; this.rollV = 0;
		this.list = 0; this.trim = 0; this.sink = 0;
		this.hits = 0;
		this.state = 'afloat'; // afloat | sinking | sunk
		this.sinkT = 0;
		this.sinkDuration = 45;
		this.fires = []; // { local: Vector3, strength, radius, scorch, age }
		this.querySlot = - 1;
		this.samples = [ new Vector3( 0, 0, this.spec.length * 0.38 ), new Vector3( 0, 0, - this.spec.length * 0.38 ), new Vector3( this.spec.beam * 0.5, 0, 0 ), new Vector3( - this.spec.beam * 0.5, 0, 0 ) ];
		this.waterH = [ 0, 0, 0, 0 ];
		this.lastWake = null;
		this.seed = Math.random() * 1000;
		this.ammo = false;

	}

	// Show the detail mesh when the ship is large enough on screen for it to read: pxPerM is the
	// screen pixels per metre at unit distance (viewport height / (2 tan(fov / 2))), so the same rule
	// holds through the periscope at 1.5x and 6x. Hysteresis keeps it from flickering at the edge.
	updateDetail( cameraPos, pxPerM ) {

		const d = Math.max( 1, cameraPos.distanceTo( this.position ) );
		const ppm = pxPerM / d;
		this.detail.visible = this.state !== 'sunk' && ( this.detail.visible ? ppm > 3.8 : ppm > 4.5 );

	}

	// carrying ammunition: flies the red Bravo flag at the foremast head
	makeAmmo() {

		this.ammo = true;
		const fm = this.model.foremast;
		if ( ! fm ) return;
		this.flag = new Mesh( ammoFlagGeometry(), shipMaterial() );
		this.flag.position.set( 0.3, fm.top - 0.3, fm.z - 0.4 );
		this.group.add( this.flag );

	}

	get afloat() {

		return this.state === 'afloat';

	}

	get length() {

		return this.spec.length;

	}

	get forward() {

		return headingVector( this.heading, this._fwd || ( this._fwd = new Vector3() ) );

	}

	place( x, z, heading, speed ) {

		this.position.set( x, 0, z );
		this.heading = this.desiredHeading = heading;
		this.speed = this.targetSpeed = speed;
		headingVector( heading, this.estVelocity ).multiplyScalar( speed );
		this._apply();

	}

	// local (ship frame) -> world
	toWorld( local, out = new Vector3() ) {

		return out.copy( local ).applyMatrix4( this.group.matrixWorld );

	}

	toLocal( world, out = new Vector3() ) {

		return out.copy( world ).applyMatrix4( _m.copy( this.group.matrixWorld ).invert() );

	}

	// Is world point P inside the underwater hull (a torpedo's warhead)? Returns u (0 stern .. 1 bow) or -1.
	hitTest( P, margin = 0.4 ) {

		if ( this.state === 'sunk' ) return - 1;
		const L = this.spec.length;
		if ( Math.abs( P.x - this.position.x ) > L && Math.abs( P.z - this.position.z ) > L ) return - 1;
		const p = this.toLocal( P, _v );
		if ( Math.abs( p.z ) > L / 2 ) return - 1;
		if ( p.y < - this.spec.draft - 0.6 || p.y > this.spec.freeboard ) return - 1;
		if ( Math.abs( p.x ) > this.model.halfBeamAt( p.z ) + margin ) return - 1;
		return ( p.z + L / 2 ) / L;

	}

	queueQueries( q, lead ) {

		if ( this.querySlot < 0 || this.state === 'sunk' ) return;
		for ( let i = 0; i < 4; i ++ ) {

			this.toWorld( this.samples[ i ], _v ).addScaledVector( this.velocity, lead );
			q.setPoint( this.querySlot + i, _v.x, _v.z );

		}

	}

	readQueries( q ) {

		if ( this.querySlot < 0 || ! q.cpuValid ) return;
		for ( let i = 0; i < 4; i ++ ) {

			const h = q.cpu[ ( this.querySlot + i ) * 4 ];
			if ( Number.isFinite( h ) ) this.waterH[ i ] = h;

		}

	}

	// steering + speed toward desiredHeading / targetSpeed
	steer( dt ) {

		const err = wrapAngle( this.desiredHeading - this.heading );
		const maxRate = Math.max( this.speed, 1.5 ) / this.turnRadius;
		this.turnRate = MathUtils.clamp( err * 0.6, - maxRate, maxRate );
		this.heading = wrapAngle( this.heading + this.turnRate * dt );
		let ts = Math.min( this.targetSpeed, this.maxSpeed * ( this.hits > 0 && this.afloat ? 0.6 : 1 ) );
		if ( this.state === 'sinking' ) ts = 0;
		const acc = this.escort ? 0.35 : 0.12;
		this.speed += MathUtils.clamp( ts - this.speed, - acc * dt * 1.5, acc * dt );

	}

	update( dt ) {

		if ( this.state === 'sunk' ) return;
		this.steer( dt );
		const fwd = this.forward;
		this.velocity.copy( fwd ).multiplyScalar( this.speed );
		this.position.addScaledVector( this.velocity, dt );
		this.estVelocity.lerp( this.velocity, 1 - Math.exp( - dt / 12 ) );

		// ---- waves: spring-damper toward the sampled surface (slower for a longer ship)
		const [ hb, hs, hp, hstb ] = this.waterH;
		const L = this.spec.length, B = this.spec.beam;
		const tHeave = ( hb + hs + hp + hstb ) * 0.25;
		const tPitch = Math.atan2( hb - hs, L * 0.76 );
		const tRoll = Math.atan2( hp - hstb, B ) * 1.3;
		const w = 2 * Math.PI / ( 2.5 + L / 30 ); // natural frequency
		const z = 0.55;
		const spring = ( x, v, target ) => {

			const a = w * w * ( target - x ) - 2 * z * w * v;
			v += a * dt;
			return [ x + v * dt, v ];

		};

		[ this.heave, this.heaveV ] = spring( this.heave, this.heaveV, tHeave );
		[ this.pitch, this.pitchV ] = spring( this.pitch, this.pitchV, tPitch );
		[ this.roll, this.rollV ] = spring( this.roll, this.rollV, tRoll );

		// ---- sinking: settles by the head or the stern, lists, goes under
		if ( this.state === 'sinking' ) {

			this.sinkT += dt;
			const u = Math.min( 1, this.sinkT / this.sinkDuration );
			const e = u * u * ( 1.6 - 0.6 * u );
			this.sink = e * ( this.spec.freeboard + this.spec.draft + 30 );
			this.trim = this.sinkTrim * Math.min( 1, u * 1.6 );
			this.list = this.sinkList * Math.min( 1, u * 1.3 );
			if ( this.sinkT > this.sinkDuration ) this.state = 'sunk';

		} else if ( this.hits > 0 ) {

			// damaged: down by the hit end a little, a slight list
			this.trim += ( this.damageTrim - this.trim ) * Math.min( 1, dt * 0.2 );
			this.list += ( this.damageList - this.list ) * Math.min( 1, dt * 0.2 );
			this.sink += ( this.hits * 0.5 - this.sink ) * Math.min( 1, dt * 0.1 );

		}

		for ( const f of this.fires ) f.age += dt;
		this._apply();

	}

	_apply() {

		const g = this.group;
		g.position.set( this.position.x, this.heave - this.sink, this.position.z );
		g.rotation.set( - ( this.pitch + this.trim ), Math.PI - this.heading, this.roll + this.list );
		g.updateMatrixWorld( true );

	}

	// A torpedo struck at hull position u (0 stern .. 1 bow) on the side `sideX` (local x sign).
	// collision: rammed or ramming. Stove-in plating (a dark mark) and flooding, but no fire unless it
	// sinks her
	takeHit( u, sideX, final, collision = false ) {

		const L = this.spec.length;
		const zl = - L / 2 + u * L;
		const hb = this.model.halfBeamAt( zl );
		const local = new Vector3( Math.sign( sideX || 1 ) * hb * 0.9, 0.6, zl );
		if ( collision && ! final ) this.fires.push( { local, strength: 0, radius: this.spec.beam * 0.45, scorch: 0.45, age: 0 } );
		else this.fires.push( { local, strength: final ? 1 : 0.7, radius: final ? this.spec.beam * 0.9 : this.spec.beam * 0.6, scorch: 1, age: 0 } );
		const endSign = u > 0.5 ? 1 : - 1;
		this.damageTrim = - endSign * 0.012 * this.hits;
		this.damageList = - Math.sign( sideX || 1 ) * 0.035 * this.hits;
		if ( final ) {

			this.state = 'sinking';
			this.sinkT = 0;
			const mid = u > 0.3 && u < 0.7;
			// a midships hit breaks her back: she goes quickly, nearly level, with a heavy list
			this.sinkDuration = ( mid ? 30 : 48 ) * ( this.spec.size === 'small' ? 0.65 : this.spec.size === 'medium' ? 0.85 : 1 ) + Math.random() * 8;
			this.sinkTrim = mid ? ( Math.random() - 0.5 ) * 0.1 : - endSign * ( 0.22 + Math.random() * 0.12 );
			this.sinkList = - Math.sign( sideX || 1 ) * ( mid ? 0.55 : 0.2 + Math.random() * 0.2 );
			if ( this.ammo ) {

				// her cargo went up: what is left of her is gone in seconds, burning end to end
				this.sinkDuration = 11 + Math.random() * 3;
				this.sinkTrim = ( Math.random() - 0.5 ) * 0.3;
				this.sinkList = - Math.sign( sideX || 1 ) * 0.3;
				for ( const z of [ - 0.3, 0, 0.3 ] ) this.fires.push( { local: new Vector3( 0, this.model.deckAt( z * this.length ), z * this.length ), strength: 1, radius: this.spec.beam * 1.2, scorch: 1, age: 0 } );
				if ( this.flag ) this.flag.visible = false;

			}

		}

		return local;

	}

	dispose() {

		this.scene.remove( this.group );

	}

	static hitsToSink( cls ) {

		return hitsToSink( cls );

	}

}
