import { Group, Mesh, Vector3, MathUtils } from '../engine/index.js';
import { submarineGeometry, periscopeGeometry, shipMaterial } from './ShipModels.js';
import { headingVector, wrapAngle } from './Ship.js';

export const PERISCOPE_DEPTH = - 12; // hull axis (m) at periscope depth
export const DEEP = - 65;
const SPEEDS = [ - 1.5, 0, 1.6, 3.0, 4.4 ]; // astern, stop, slow, half, full (m/s, submerged)
export const SPEED_NAMES = [ 'Back slow', 'All stop', 'Ahead slow', 'Ahead half', 'Ahead full' ];
const TOWER_Z = 7; // periscope shears (m forward of the hull centre)

// The submarine: course, speed (telegraph orders), depth (periscope depth or deep), the periscope's
// height and bearing, and the hull's integrity. Its model is seen in the chase view.
export class Submarine {

	constructor( scene ) {

		this.group = new Group();
		this.group.rotation.order = 'YXZ';
		this.mesh = new Mesh( submarineGeometry(), shipMaterial() );
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
		this.group.add( this.mesh );
		this.scope = new Mesh( periscopeGeometry(), shipMaterial() );
		this.scope.castShadow = true;
		scene.add( this.group );
		scene.add( this.scope );
		this.reset();

	}

	reset() {

		this.position = new Vector3( 0, PERISCOPE_DEPTH, 0 );
		this.velocity = new Vector3();
		this.heading = 0;
		this.speed = 0;
		this.order = 2;
		this.turn = 0; // rudder -1..1
		this.depth = PERISCOPE_DEPTH;
		this.targetDepth = PERISCOPE_DEPTH;
		this.raise = 0.5; // periscope extension 0..1
		this.bearing = 0; // periscope bearing (compass, rad)
		this.tilt = 0;
		this.hull = 1;
		this.pitch = 0;

	}

	get deep() {

		return this.targetDepth < PERISCOPE_DEPTH - 5;

	}

	get atPeriscopeDepth() {

		return Math.abs( this.depth - PERISCOPE_DEPTH ) < 1.5 && ! this.deep;

	}

	get speedName() {

		return SPEED_NAMES[ this.order ];

	}

	setOrder( o ) {

		this.order = MathUtils.clamp( o, 0, SPEEDS.length - 1 );

	}

	toggleDeep() {

		this.targetDepth = this.deep ? PERISCOPE_DEPTH : DEEP;

	}

	// periscope head height above the mean sea (m): -3 housed .. +6 fully raised
	get headY() {

		return this.depth + 9 + this.raise * 9; // up to 6 m above the mean surface at periscope depth

	}

	periscopeHead( out = new Vector3() ) {

		const f = headingVector( this.heading, out );
		return out.set( this.position.x + f.x * TOWER_Z, this.headY, this.position.z + f.z * TOWER_Z );

	}

	bow( out = new Vector3() ) {

		const f = headingVector( this.heading, out );
		return out.set( this.position.x + f.x * 44, this.depth - 1, this.position.z + f.z * 44 );

	}

	update( dt ) {

		const target = SPEEDS[ this.order ];
		this.speed += MathUtils.clamp( target - this.speed, - 0.25 * dt, 0.18 * dt );
		// rudder: turning needs steerage way
		const rate = this.turn * 0.035 * MathUtils.clamp( Math.abs( this.speed ) / 2, 0.15, 1 );
		this.heading = wrapAngle( this.heading + rate * dt * Math.sign( this.speed || 1 ) );
		const f = headingVector( this.heading, this.velocity );
		this.velocity.multiplyScalar( this.speed );
		this.position.addScaledVector( this.velocity, dt );
		// depth: ~1.2 m/s with the planes; the periscope comes down when going deep
		const dz = this.targetDepth - this.depth;
		const v = MathUtils.clamp( dz * 0.25, - 1.3, 1.0 );
		this.depth += v * dt;
		this.pitch += ( MathUtils.clamp( - v * 0.06, - 0.08, 0.08 ) - this.pitch ) * Math.min( 1, dt * 0.8 );
		if ( this.deep || this.depth < PERISCOPE_DEPTH - 2 ) this.raise = Math.max( 0, this.raise - dt * 0.35 );
		this.position.y = this.depth;

		const g = this.group;
		g.position.copy( this.position );
		g.rotation.set( this.pitch, Math.PI - this.heading, 0 );
		g.updateMatrixWorld( true );
		this.scope.position.copy( this.periscopeHead( new Vector3() ) );
		this.scope.updateMatrixWorld( true );
		return f;

	}

}
