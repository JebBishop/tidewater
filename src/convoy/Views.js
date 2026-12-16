import { Vector3, MathUtils } from '../engine/index.js';
import { headingVector, headingTo, wrapAngle } from './Ship.js';
import { TORPEDO_SPEED, TORPEDO_RANGE, GYRO_LIMIT } from './Torpedoes.js';

const DEG = Math.PI / 180;
const _v = new Vector3(), _w = new Vector3(), _f = new Vector3();
const FOV_LOW = 26, FOV_HIGH = 7; // periscope vertical field of view, low (1.5x) / high (6x) power
const VIEW_LABEL = { periscope: 'Attack periscope', chase: 'Outside view', free: 'Free camera', torpedo: 'Torpedo camera' };

// Camera rigs (periscope, outside view behind the boat, torpedo camera) and the 2D overlay drawn
// over the 3D view: periscope optics (mask, reticle, bearing ring, lead marker) and the sonar scope.
export class Views {

	constructor( game ) {

		this.game = game;
		this.camera = game.app.camera;
		this.camera.rotation.order = 'YXZ';
		this.mode = 'periscope';
		this.prevMode = 'periscope';
		this.zoom = false;
		this.sonar = false;
		this.skyPan = { x: 0, y: 0 }; // m, the sky view's centre from the boat, heading-up frame (x right, y ahead)
		this.sky = false; // T a second time: looking straight down from above the boat
		this.skyAlt = 700;
		// free camera: pos, the look it is easing toward (tYaw, tPitch), its velocity, and an optional
		// orbit round a ship ({ ship, yaw, pitch, dist })
		this.free = { pos: new Vector3(), vel: new Vector3(), yaw: 0, pitch: 0, tYaw: 0, tPitch: 0, speed: 25, orbit: null };
		this.orbitYaw = 0.35;
		this.orbitPitch = 0.12;
		this.orbitDist = 85;
		this.canvas = document.getElementById( 'overlay' );
		this.ctx = this.canvas.getContext( '2d' );
		this.sweep = 0;
		this.blips = new Map();
		this.impactHold = 0;
		this.impact = new Vector3();
		this.target = null;
		this.resize();
		window.addEventListener( 'resize', () => this.resize() );

	}

	resize() {

		const dpr = Math.min( window.devicePixelRatio || 1, 2 );
		this.canvas.width = Math.floor( window.innerWidth * dpr );
		this.canvas.height = Math.floor( window.innerHeight * dpr );
		this.dpr = dpr;

	}

	get label() {

		return this.sonar ? 'Sonar' : this.sky ? 'Sky view' : VIEW_LABEL[ this.mode ];

	}

	cycle() {

		const order = [ 'periscope', 'chase', 'free', 'torpedo' ];
		let i = ( order.indexOf( this.mode ) + 1 ) % order.length;
		if ( order[ i ] === 'torpedo' && ! this.game.torpedoes.live.length && this.impactHold <= 0 ) i = 0;
		this.setMode( order[ i ] );

	}

	setMode( m ) {

		if ( m === this.mode ) return;
		if ( m === 'free' ) {

			// start where the camera is now, looking the same way
			const fr = this.free;
			fr.pos.copy( this.camera.position );
			fr.pos.y = Math.max( fr.pos.y, 4 );
			fr.yaw = fr.tYaw = - this.camera.rotation.y;
			fr.pitch = fr.tPitch = MathUtils.clamp( this.camera.rotation.x, - 1.5, 1.5 );
			fr.vel.set( 0, 0, 0 );
			fr.orbit = null;

		}

		if ( m === 'torpedo' ) this.prevMode = this.mode === 'torpedo' ? this.prevMode : this.mode;
		this.mode = m;
		this.sonar = false;
		this.sky = false;

	}

	// Torpedo struck (or ran out) here: the torpedo camera holds on the spot for a few seconds.
	holdImpact( pos ) {

		this.impact.copy( pos );
		this.impactHold = this.mode === 'torpedo' ? 6 : 0;

	}

	update( dt, realDt, input ) {

		const g = this.game;
		const sub = g.sub;
		const cam = this.camera;
		const look = input.consumeLook();
		const wheel = input.consumeWheel();
		const k = ( c ) => input.down( c );

		if ( this.sky ) {

			// from above: the mouse pans, the wheel (or ↑ ↓) zooms, ← → swing the periscope (the torpedo
			// line), R recentres on the boat
			const mPerPx = 2 * this.skyAlt * Math.tan( 25 * DEG ) / innerHeight; // fov 50
			const sp = this.skyPan;
			sp.x += look.x * mPerPx;
			sp.y -= look.y * mPerPx;
			const lim = 8000;
			sp.x = MathUtils.clamp( sp.x, - lim, lim ); sp.y = MathUtils.clamp( sp.y, - lim, lim );
			const rate = 30 * DEG * realDt * ( k( 'ShiftLeft' ) || k( 'ShiftRight' ) ? 3 : 1 );
			if ( k( 'ArrowLeft' ) ) sub.bearing = wrapAngle( sub.bearing - rate );
			if ( k( 'ArrowRight' ) ) sub.bearing = wrapAngle( sub.bearing + rate );
			if ( k( 'ArrowUp' ) ) this.skyAlt = Math.max( 150, this.skyAlt * ( 1 - realDt * 1.2 ) );
			if ( k( 'ArrowDown' ) ) this.skyAlt = Math.min( 6000, this.skyAlt * ( 1 + realDt * 1.2 ) );
			if ( wheel ) this.skyAlt = MathUtils.clamp( this.skyAlt * ( 1 + wheel * 0.12 ), 150, 6000 );
			if ( input.hit( 'KeyR' ) ) { sp.x = 0; sp.y = 0; }

		} else if ( this.mode === 'periscope' || this.sonar ) {

			const fov = this.zoom ? FOV_HIGH : FOV_LOW;
			const sens = 0.0022 * fov / FOV_LOW;
			sub.bearing = wrapAngle( sub.bearing + look.x * sens );
			sub.tilt = MathUtils.clamp( sub.tilt - look.y * sens, - 0.35, 1.0 );
			const rate = ( this.zoom ? 7 : 30 ) * DEG * realDt * ( k( 'ShiftLeft' ) || k( 'ShiftRight' ) ? 3 : 1 );
			if ( k( 'ArrowLeft' ) ) sub.bearing = wrapAngle( sub.bearing - rate );
			if ( k( 'ArrowRight' ) ) sub.bearing = wrapAngle( sub.bearing + rate );
			if ( k( 'ArrowUp' ) ) sub.tilt = Math.min( 1.0, sub.tilt + rate * 0.6 );
			if ( k( 'ArrowDown' ) ) sub.tilt = Math.max( - 0.35, sub.tilt - rate * 0.6 );
			if ( wheel ) this.zoom = wheel < 0;

		} else if ( this.mode === 'free' ) {

			this.updateFree( realDt, look, wheel, k, input );

		} else if ( this.mode === 'chase' ) {

			// the periscope controls turn the boat; the mouse orbits the camera
			this.orbitYaw = wrapAngle( this.orbitYaw - look.x * 0.004 );
			this.orbitPitch = MathUtils.clamp( this.orbitPitch + look.y * 0.003, - 0.45, 0.9 );
			this.orbitDist = MathUtils.clamp( this.orbitDist * ( 1 + wheel * 0.08 ), 35, 260 );

		}

		// ---- cameras
		const shake = g.effects.shake;
		const sx = ( Math.random() - 0.5 ) * shake * 0.02, sy = ( Math.random() - 0.5 ) * shake * 0.02;
		sub.scope.visible = this.mode !== 'periscope';
		if ( this.mode === 'periscope' ) {

			cam.fov = this.zoom ? FOV_HIGH : FOV_LOW;
			sub.periscopeHead( cam.position );
			cam.rotation.set( sub.tilt + sy, - sub.bearing + sx, 0 );

		} else if ( this.mode === 'chase' ) {

			cam.fov = 55;
			const target = _v.copy( sub.position ).add( _w.set( 0, 5, 0 ) );
			const yaw = sub.heading + Math.PI + this.orbitYaw;
			const d = this.orbitDist;
			const dir = _f.set( Math.sin( yaw ) * Math.cos( this.orbitPitch ), Math.sin( this.orbitPitch ), - Math.cos( yaw ) * Math.cos( this.orbitPitch ) );
			const want = _w.copy( target ).addScaledVector( dir, d );
			// a little lag so the camera feels attached by a spring
			if ( ! this._chaseInit ) {

				cam.position.copy( want );
				this._chaseInit = true;

			} else cam.position.lerp( want, 1 - Math.exp( - realDt * 4 ) );
			cam.lookAt( target );
			cam.rotation.x += sy;
			cam.rotation.y += sx;

		} else if ( this.mode === 'free' ) {

			cam.fov = 60;
			cam.position.copy( this.free.pos );
			cam.rotation.set( this.free.pitch + sy, - this.free.yaw + sx, 0 );

		} else if ( this.mode === 'torpedo' ) {

			cam.fov = 60;
			const list = g.torpedoes.live;
			const t = list[ list.length - 1 ];
			if ( t ) {

				const f = headingVector( t.heading, _f );
				const want = _v.copy( t.position ).addScaledVector( f, - 10 ).add( _w.set( 0, 1.4, 0 ) );
				cam.position.copy( want );
				cam.lookAt( _w.copy( t.position ).addScaledVector( f, 25 ).add( _v.set( 0, 0.5, 0 ) ) );
				this.impactHold = 0;

			} else if ( this.impactHold > 0 ) {

				this.impactHold -= realDt;
				// pull back above the water to watch the explosion
				if ( ! this._holdSet ) {

					const away = headingTo( this.impact, sub.position );
					const f = headingVector( away, _f );
					this._holdPos = this.impact.clone().addScaledVector( f, 220 ).setY( 9 );
					this._holdSet = true;

				}

				cam.position.lerp( this._holdPos, 1 - Math.exp( - realDt * 3 ) );
				cam.lookAt( _w.copy( this.impact ).setY( 12 ) );

			} else {

				this._holdSet = false;
				this.mode = this.prevMode || 'periscope';

			}

			if ( this.impactHold <= 0 ) this._holdSet = false;

		}

		if ( this.sky ) {

			// straight down over the boat, her bow at the top of the screen
			cam.fov = 50;
			// panned: the offset is in the boat's frame (x to starboard, y ahead)
			const f = headingVector( sub.heading, _f ), sp = this.skyPan;
			cam.position.set( sub.position.x + f.x * sp.y - f.z * sp.x, this.skyAlt, sub.position.z + f.z * sp.y + f.x * sp.x );
			cam.rotation.set( - Math.PI / 2 + 1e-4, - sub.heading, 0 );
			sub.scope.visible = true;

		}

		if ( this.mode !== 'chase' || this.sky ) this._chaseInit = false;
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld( true );
		this.sweep = ( this.sweep + realDt * Math.PI * 2 / 4 ) % ( Math.PI * 2 );

	}

	// ------------------------------------------------------------------ fire control

	// The ship nearest the periscope's line of sight (within a few degrees), and a firing solution.
	solution() {

		const g = this.game;
		const sub = g.sub;
		const origin = sub.periscopeHead( _v ); // torpedoes run down the periscope's line of sight
		const win = ( this.zoom ? 3.5 : 8 ) * DEG;
		let best = null, bestErr = win;
		// hold the ship already being tracked while the periscope stays near her or her lead (aiming at
		// the lead puts the crosshair ahead of her, often nearer another ship)
		const held = this.target;
		if ( held && held.afloat && g.app.fog.transmittance( origin, held.position ) >= 0.08 ) {

			const err = Math.abs( wrapAngle( headingTo( origin, held.position ) - sub.bearing ) );
			if ( err < win * 1.5 + ( this._leadAngle || 0 ) ) {

				best = held;
				bestErr = - 1;

			}

		}

		if ( ! best ) for ( const s of g.convoy.ships ) {

			if ( ! s.afloat ) continue;
			const d = Math.hypot( s.position.x - origin.x, s.position.z - origin.z );
			if ( d > 6000 ) continue;
			const err = Math.abs( wrapAngle( headingTo( origin, s.position ) - sub.bearing ) );
			// ships hidden in fog cannot be locked
			if ( g.app.fog.transmittance( origin, s.position ) < 0.08 ) continue;
			if ( err < bestErr ) {

				bestErr = err;
				best = s;

			}

		}

		this.target = best;
		if ( ! best ) return null;
		// intercept: |S + V t - O| = v t
		const rx = best.position.x - origin.x, rz = best.position.z - origin.z;
		const vx = best.estVelocity.x, vz = best.estVelocity.z;
		const a = vx * vx + vz * vz - TORPEDO_SPEED * TORPEDO_SPEED;
		const b = 2 * ( rx * vx + rz * vz );
		const c = rx * rx + rz * rz;
		const disc = b * b - 4 * a * c;
		let t = - 1;
		if ( disc >= 0 ) {

			const t1 = ( - b - Math.sqrt( disc ) ) / ( 2 * a ), t2 = ( - b + Math.sqrt( disc ) ) / ( 2 * a );
			t = Math.min( ...[ t1, t2 ].filter( ( x ) => x > 0 ) );

		}

		const range = Math.sqrt( c );
		const aob = wrapAngle( headingTo( best.position, origin ) - best.heading );
		const sol = { ship: best, range, speed: Math.hypot( vx, vz ), aob, time: Number.isFinite( t ) && t > 0 ? t : null };
		this._leadAngle = 0;
		if ( sol.time ) {

			sol.point = new Vector3( best.position.x + vx * t, 0, best.position.z + vz * t );
			sol.bearing = headingTo( origin, sol.point );
			this._leadAngle = Math.abs( wrapAngle( sol.bearing - headingTo( origin, best.position ) ) );

		}

		return sol;

	}

	// ------------------------------------------------------------------ overlay

	draw( hud ) {

		const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, dpr = this.dpr;
		ctx.clearRect( 0, 0, W, H );
		const g = this.game;
		if ( ! g.started ) return;
		if ( this.sonar ) {

			this.drawSonar( ctx, W, H, dpr );
			return;

		}

		if ( this.sky ) this.drawSky( ctx, W, H, dpr );
		else if ( this.mode === 'periscope' ) this.drawPeriscope( ctx, W, H, dpr, hud );
		else if ( this.mode === 'chase' ) this.drawCompass( ctx, W, H, dpr );
		else if ( this.mode === 'free' ) this.drawFreeHelp( ctx, W, H, dpr );

	}

	drawPeriscope( ctx, W, H, dpr ) {

		const g = this.game, sub = g.sub;
		const cx = W / 2, cy = H / 2;
		const R = Math.min( W, H ) * 0.46;
		// optics: black outside the field, a soft dark rim
		ctx.save();
		ctx.fillStyle = '#000';
		ctx.beginPath();
		ctx.rect( 0, 0, W, H );
		ctx.arc( cx, cy, R, 0, Math.PI * 2, true );
		ctx.fill( 'evenodd' );
		const rim = ctx.createRadialGradient( cx, cy, R * 0.78, cx, cy, R );
		rim.addColorStop( 0, 'rgba(0,0,0,0)' );
		rim.addColorStop( 1, 'rgba(0,0,0,0.85)' );
		ctx.fillStyle = rim;
		ctx.beginPath();
		ctx.arc( cx, cy, R + 1, 0, Math.PI * 2 );
		ctx.fill();

		// reticle: fine black cross with mil ticks
		ctx.strokeStyle = 'rgba(8,10,10,0.85)';
		ctx.lineWidth = 1.4 * dpr;
		ctx.beginPath();
		ctx.moveTo( cx - R, cy ); ctx.lineTo( cx - 14 * dpr, cy );
		ctx.moveTo( cx + 14 * dpr, cy ); ctx.lineTo( cx + R, cy );
		ctx.moveTo( cx, cy - R ); ctx.lineTo( cx, cy - 14 * dpr );
		ctx.moveTo( cx, cy + 14 * dpr ); ctx.lineTo( cx, cy + R );
		const fov = this.camera.fov * DEG;
		const pxPerRad = ( H / 2 ) / Math.tan( fov / 2 );
		const tickStep = ( this.zoom ? 0.5 : 2 ) * DEG;
		for ( let i = - 40; i <= 40; i ++ ) {

			if ( i === 0 ) continue;
			const x = cx + Math.tan( i * tickStep ) * pxPerRad;
			if ( Math.abs( x - cx ) > R * 0.96 ) continue;
			const L = ( i % 5 === 0 ? 10 : 5 ) * dpr;
			ctx.moveTo( x, cy - L ); ctx.lineTo( x, cy + L );

		}

		for ( let i = - 20; i <= 20; i ++ ) {

			if ( i === 0 ) continue;
			const y = cy + Math.tan( i * tickStep ) * pxPerRad;
			if ( Math.abs( y - cy ) > R * 0.96 ) continue;
			const L = ( i % 5 === 0 ? 8 : 4 ) * dpr;
			ctx.moveTo( cx - L, y ); ctx.lineTo( cx + L, y );

		}

		ctx.stroke();

		// bearing ring along the top of the field
		ctx.font = `${ 11 * dpr }px 'JetBrains Mono', monospace`;
		ctx.textAlign = 'center';
		ctx.fillStyle = 'rgba(230,225,200,0.85)';
		const brgDeg = ( ( sub.bearing / DEG ) % 360 + 360 ) % 360;
		const step = this.zoom ? 1 : 5;
		for ( let d = Math.floor( ( brgDeg - 40 ) / step ) * step; d <= brgDeg + 40; d += step ) {

			const rel = ( d - brgDeg ) * DEG;
			if ( Math.abs( rel ) > fov * 0.7 ) continue;
			const x = cx + Math.tan( rel ) * pxPerRad;
			if ( Math.abs( x - cx ) > R * 0.7 ) continue;
			// along the bottom of the field, as on a real attack periscope
			const yBot = cy + Math.sqrt( Math.max( 0, R * R - ( x - cx ) ** 2 ) ) - 30 * dpr;
			const major = d % ( step * 2 ) === 0;
			ctx.fillRect( x - 0.5 * dpr, yBot, 1 * dpr, ( major ? 10 : 6 ) * dpr );
			if ( major ) ctx.fillText( String( ( ( d % 360 ) + 360 ) % 360 ).padStart( 3, '0' ), x, yBot - 4 * dpr );

		}

		// where the bow is: a marker on the bearing scale, or an arrow at the edge pointing round to it
		const relBow = wrapAngle( sub.heading - sub.bearing ); // bow relative to the line of sight
		{

			const yScale = cy + R - 30 * dpr;
			ctx.font = `600 ${ 11 * dpr }px 'JetBrains Mono', monospace`;
			const xb = cx + Math.tan( relBow ) * pxPerRad;
			if ( Math.abs( relBow ) < fov * 0.7 && Math.abs( xb - cx ) < R * 0.7 ) {

				const yb = cy + Math.sqrt( Math.max( 0, R * R - ( xb - cx ) ** 2 ) ) - 52 * dpr;
				ctx.fillStyle = 'rgba(140,220,255,0.95)';
				ctx.beginPath();
				ctx.moveTo( xb, yb - 8 * dpr ); ctx.lineTo( xb + 7 * dpr, yb + 4 * dpr ); ctx.lineTo( xb - 7 * dpr, yb + 4 * dpr ); ctx.closePath();
				ctx.fill();
				ctx.fillText( 'BOW', xb, yb - 12 * dpr );

			} else {

				const left = relBow < 0;
				const xa = cx + ( left ? - 1 : 1 ) * R * 0.62;
				const ya = yScale - 52 * dpr;
				ctx.fillStyle = 'rgba(140,220,255,0.95)';
				ctx.beginPath();
				const d = left ? - 1 : 1;
				ctx.moveTo( xa + d * 12 * dpr, ya ); ctx.lineTo( xa, ya - 7 * dpr ); ctx.lineTo( xa, ya + 7 * dpr ); ctx.closePath();
				ctx.fill();
				ctx.textAlign = left ? 'left' : 'right';
				ctx.fillText( `BOW ${ Math.round( Math.abs( relBow ) / DEG ) }°`, xa - d * 6 * dpr, ya + 4 * dpr );
				ctx.textAlign = 'center';

			}

		}

		// outside the gyro limits the torpedoes cannot be angled onto this line: say so
		const inArc = Math.abs( relBow ) <= GYRO_LIMIT;
		if ( ! inArc ) {

			const msg = 'OUTSIDE FIRING ARC: TURN THE BOAT (A / D)';
			ctx.font = `600 ${ 13 * dpr }px 'JetBrains Mono', monospace`;
			const tw = ctx.measureText( msg ).width;
			ctx.fillStyle = 'rgba(0,0,0,0.55)';
			ctx.fillRect( cx - tw / 2 - 10 * dpr, cy - R * 0.55 - 17 * dpr, tw + 20 * dpr, 25 * dpr );
			ctx.fillStyle = 'rgba(255,130,100,1)';
			ctx.fillText( msg, cx, cy - R * 0.55 );

		}

		this.drawBoatDial( ctx, Math.min( W - 62 * dpr, cx + R + 66 * dpr ), cy, 46 * dpr, dpr, relBow, fov, inArc );

		// readouts below the field
		const relBrg = ( ( wrapAngle( sub.bearing - sub.heading ) / DEG ) + 360 ) % 360;
		ctx.font = `600 ${ 15 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(240,232,200,0.95)';
		ctx.fillText( `BRG ${ String( Math.round( brgDeg ) % 360 ).padStart( 3, '0' ) }°   REL ${ String( Math.round( relBrg ) % 360 ).padStart( 3, '0' ) }°   ${ this.zoom ? '6×' : '1.5×' }   TORPS ${ g.rules.torpedoes }`, cx, cy + R + 26 * dpr > H - 8 * dpr ? H - 12 * dpr : cy + R + 26 * dpr );

		// periscope height gauge (left edge)
		const gx = cx - R - 34 * dpr, gy = cy - 80 * dpr, gh = 160 * dpr;
		if ( gx > 10 * dpr ) {

			ctx.fillStyle = 'rgba(255,255,255,0.12)';
			ctx.fillRect( gx, gy, 8 * dpr, gh );
			const head = sub.headY, water = g.app.cameraWaterHeight;
			const toY = ( h ) => gy + gh * ( 1 - MathUtils.clamp( ( h + 4 ) / 8, 0, 1 ) );
			ctx.fillStyle = 'rgba(80,140,170,0.7)';
			ctx.fillRect( gx, toY( water ), 8 * dpr, gy + gh - toY( water ) );
			ctx.fillStyle = head > water ? '#e9d27c' : '#8fb3c4';
			ctx.fillRect( gx - 4 * dpr, toY( head ) - 1.5 * dpr, 16 * dpr, 3 * dpr );
			ctx.save();
			ctx.translate( gx - 10 * dpr, gy + gh / 2 );
			ctx.rotate( - Math.PI / 2 );
			ctx.font = `${ 10 * dpr }px 'JetBrains Mono', monospace`;
			ctx.fillStyle = 'rgba(220,225,215,0.6)';
			ctx.fillText( 'PERISCOPE', 0, 0 );
			ctx.restore();

		}

		// fire-control: target, range, lead marker (assist)
		const sol = this.solution();
		const assist = g.sea.assist;
		if ( sol && this.game.app.camera.position.y > g.app.cameraWaterHeight - 0.2 ) {

			const s = sol.ship;
			const p = _v.copy( s.position ).setY( s.spec.freeboard + 8 );
			if ( this.project( p, _w ) ) {

				ctx.strokeStyle = 'rgba(240,210,120,0.75)';
				ctx.lineWidth = 1.2 * dpr;
				const x = _w.x * W, y = _w.y * H;
				ctx.beginPath();
				ctx.moveTo( x - 9 * dpr, y - 18 * dpr ); ctx.lineTo( x, y - 9 * dpr ); ctx.lineTo( x + 9 * dpr, y - 18 * dpr );
				ctx.stroke();

			}

			const rangeEst = assist ? sol.range : sol.range * ( 1 + ( this._rangeNoise ??= ( Math.random() - 0.5 ) * 0.25 ) );
			// her red Bravo flag gives the ammunition ship away, if you can make it out
			const flagSeen = s.ammo && s.state === 'afloat' && ( this.zoom || sol.range < 1800 );
			const lines = [ s.name.toUpperCase(), s.spec.label + ( s.escort ? ' · ESCORT' : '' ) + ( flagSeen ? ' · AMMUNITION' : '' ), `RANGE ${ Math.round( rangeEst / 10 ) * 10 } m${ assist ? '' : ' (est.)' }` ];
			if ( assist ) {

				lines.push( `SPEED ${ ( sol.speed * 1.944 ).toFixed( 0 ) } kn   AOB ${ Math.abs( Math.round( sol.aob / DEG ) ) }° ${ sol.aob > 0 ? 'STBD' : 'PORT' }` );
				if ( sol.time ) lines.push( `RUN ${ Math.round( sol.time ) } s` );

			}

			ctx.textAlign = 'left';
			ctx.font = `${ 12 * dpr }px 'JetBrains Mono', monospace`;
			const tx = cx + R * 0.42, ty = cy + R * 0.48;
			ctx.fillStyle = 'rgba(0,0,0,0.45)';
			ctx.fillRect( tx - 8 * dpr, ty - 16 * dpr, 250 * dpr, ( lines.length * 16 + 10 ) * dpr );
			ctx.fillStyle = 'rgba(240,232,200,0.92)';
			lines.forEach( ( l, i ) => ctx.fillText( l, tx, ty + i * 16 * dpr ) );

			// the lead: where to aim so the torpedo meets her (easy levels only)
			if ( assist && sol.point ) {

				const lp = _v.copy( sol.point ).setY( 4 );
				if ( this.project( lp, _w ) ) {

					const x = _w.x * W, y = _w.y * H;
					ctx.strokeStyle = 'rgba(255,120,80,0.95)';
					ctx.lineWidth = 2 * dpr;
					ctx.beginPath();
					ctx.moveTo( x, y - 22 * dpr ); ctx.lineTo( x, y - 6 * dpr );
					ctx.moveTo( x - 6 * dpr, y - 12 * dpr ); ctx.lineTo( x, y - 6 * dpr ); ctx.lineTo( x + 6 * dpr, y - 12 * dpr );
					ctx.stroke();
					ctx.textAlign = 'center';
					ctx.font = `600 ${ 10 * dpr }px 'JetBrains Mono', monospace`;
					ctx.fillStyle = 'rgba(255,140,100,0.95)';
					ctx.fillText( 'LEAD', x, y - 26 * dpr );

				}

			}

		} else this._rangeNoise = undefined;

		// running torpedoes: a marker where each one is, and the time to the end of its run
		if ( this.game.app.camera.position.y > g.app.cameraWaterHeight - 0.2 ) {

			ctx.textAlign = 'center';
			ctx.font = `600 ${ 10 * dpr }px 'JetBrains Mono', monospace`;
			for ( const t of g.torpedoes.list ) {

				if ( ! this.project( _v.set( t.position.x, 0.3, t.position.z ), _w ) ) continue;
				const x = _w.x * W, y = _w.y * H;
				if ( Math.hypot( x - cx, y - cy ) > R - 6 * dpr ) continue;
				ctx.strokeStyle = 'rgba(255,236,170,0.95)';
				ctx.lineWidth = 1.6 * dpr;
				ctx.beginPath();
				ctx.moveTo( x, y - 5 * dpr ); ctx.lineTo( x + 5 * dpr, y ); ctx.lineTo( x, y + 5 * dpr ); ctx.lineTo( x - 5 * dpr, y ); ctx.closePath();
				ctx.stroke();
				ctx.fillStyle = 'rgba(255,236,170,0.9)';
				ctx.fillText( `${ Math.max( 0, Math.round( ( TORPEDO_RANGE - t.run ) / TORPEDO_SPEED ) ) }s`, x, y - 9 * dpr );

			}

		}

		ctx.restore();

	}

	// world -> overlay (0..1). false when behind the camera
	// screen position (0..1) of a world point; false when behind the camera or, unless `loose`, well
	// off the screen
	project( p, out, loose = false ) {

		const cam = this.camera;
		_f.copy( p ).applyMatrix4( cam.matrixWorldInverse );
		if ( _f.z > - 1 ) return false;
		out.copy( p ).project( cam );
		out.set( out.x * 0.5 + 0.5, - out.y * 0.5 + 0.5, 0 );
		return loose || ( out.x > - 0.2 && out.x < 1.2 && out.y > - 0.2 && out.y < 1.2 );

	}

	// The boat seen from above, bow up: the firing arc either side of the bow (the gyro limits), the
	// periscope's field of view, and the line the torpedoes will run down
	drawBoatDial( ctx, x, y, r, dpr, relBow, fov, inArc ) {

		const look = - relBow; // periscope direction relative to the bow, clockwise
		const up = - Math.PI / 2; // canvas angle of the bow
		ctx.save();
		ctx.fillStyle = 'rgba(6,10,12,0.72)';
		ctx.beginPath(); ctx.arc( x, y, r + 8 * dpr, 0, Math.PI * 2 ); ctx.fill();
		// firing arc (green) and the blind arc astern (red)
		ctx.lineWidth = 5 * dpr;
		ctx.strokeStyle = 'rgba(110,200,120,0.55)';
		ctx.beginPath(); ctx.arc( x, y, r, up - GYRO_LIMIT, up + GYRO_LIMIT ); ctx.stroke();
		ctx.strokeStyle = 'rgba(220,90,70,0.5)';
		ctx.beginPath(); ctx.arc( x, y, r, up + GYRO_LIMIT, up - GYRO_LIMIT + Math.PI * 2 ); ctx.stroke();
		// the field of view: a wedge
		ctx.fillStyle = 'rgba(240,232,200,0.16)';
		ctx.beginPath(); ctx.moveTo( x, y ); ctx.arc( x, y, r - 4 * dpr, up + look - fov * 0.5, up + look + fov * 0.5 ); ctx.closePath(); ctx.fill();
		// the line of sight (the torpedoes' track when in the arc)
		ctx.strokeStyle = inArc ? 'rgba(255,214,120,0.95)' : 'rgba(255,120,90,0.95)';
		ctx.lineWidth = 2 * dpr;
		ctx.beginPath(); ctx.moveTo( x, y ); ctx.lineTo( x + Math.cos( up + look ) * ( r + 6 * dpr ), y + Math.sin( up + look ) * ( r + 6 * dpr ) ); ctx.stroke();
		// the boat: a slim hull, bow up
		ctx.fillStyle = 'rgba(140,220,255,0.95)';
		const L = r * 0.62, B = r * 0.13;
		ctx.beginPath();
		ctx.moveTo( x, y - L );
		ctx.quadraticCurveTo( x + B * 1.4, y - L * 0.35, x + B, y + L * 0.55 );
		ctx.lineTo( x, y + L );
		ctx.lineTo( x - B, y + L * 0.55 );
		ctx.quadraticCurveTo( x - B * 1.4, y - L * 0.35, x, y - L );
		ctx.fill();
		ctx.font = `600 ${ 10 * dpr }px 'JetBrains Mono', monospace`;
		ctx.textAlign = 'center';
		ctx.fillStyle = 'rgba(140,220,255,0.9)';
		ctx.fillText( 'BOW', x, y - r - 12 * dpr );
		ctx.fillStyle = inArc ? 'rgba(170,230,160,0.95)' : 'rgba(255,130,100,0.95)';
		ctx.fillText( inArc ? 'IN ARC' : 'NO SHOT', x, y + r + 22 * dpr );
		ctx.restore();

	}

	// a line on the sea surface from `from` along a compass course, from d0 to d1 metres, with a label
	drawWaterLine( ctx, W, H, dpr, from, course, d0, d1, color, dash, label ) {

		const f = headingVector( course, new Vector3() );
		const pts = [];
		for ( let i = 0; i <= 40; i ++ ) {

			const d = d0 + ( d1 - d0 ) * ( i / 40 ) ** 1.6;
			const p = new Vector3( from.x + f.x * d, 0.3, from.z + f.z * d );
			const o = new Vector3();
			pts.push( this.project( p, o, true ) ? o : null );

		}

		ctx.strokeStyle = color;
		ctx.lineWidth = 2 * dpr;
		ctx.setLineDash( dash );
		ctx.beginPath();
		let pen = false;
		for ( const q of pts ) {

			if ( ! q ) { pen = false; continue; }
			const x = q.x * W, y = q.y * H;
			if ( pen ) ctx.lineTo( x, y ); else ctx.moveTo( x, y );
			pen = true;

		}

		ctx.stroke();
		ctx.setLineDash( [] );
		const lab = pts.find( ( q, i ) => q && i >= 6 );
		if ( lab && label ) {

			ctx.font = `600 ${ 10 * dpr }px 'JetBrains Mono', monospace`;
			ctx.textAlign = 'left';
			ctx.fillStyle = color;
			ctx.fillText( label, lab.x * W + 8 * dpr, lab.y * H - 6 * dpr );

		}

	}

	// The sky view's chart marks: range rings round the boat, her heading and the torpedo line, the
	// ships' names, and the torpedoes running
	drawSky( ctx, W, H, dpr ) {

		const g = this.game, sub = g.sub;
		ctx.save();
		const c = new Vector3();
		if ( ! this.project( _v.set( sub.position.x, 0, sub.position.z ), c, true ) ) { ctx.restore(); return; }
		const sx = c.x * W, sy = c.y * H;
		// metres to pixels at sea level
		const pxPerM = ( H / 2 ) / Math.tan( this.camera.fov * DEG / 2 ) / this.skyAlt;
		ctx.strokeStyle = 'rgba(240,232,200,0.25)';
		ctx.lineWidth = 1 * dpr;
		ctx.font = `${ 10 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(240,232,200,0.6)';
		ctx.textAlign = 'left';
		const ringStep = this.skyAlt > 1600 ? 1000 : this.skyAlt > 600 ? 500 : 200;
		for ( let r = ringStep; r * pxPerM < Math.hypot( W, H ); r += ringStep ) {

			ctx.beginPath(); ctx.arc( sx, sy, r * pxPerM, 0, Math.PI * 2 ); ctx.stroke();
			ctx.fillText( r >= 1000 ? `${ r / 1000 } km` : `${ r } m`, sx + 4 * dpr, sy - r * pxPerM - 4 * dpr );

		}

		const relBow = wrapAngle( sub.heading - sub.bearing );
		const inArc = Math.abs( relBow ) <= GYRO_LIMIT;
		const bow = sub.bow( new Vector3() ), head = sub.periscopeHead( new Vector3() );
		this.drawWaterLine( ctx, W, H, dpr, bow, sub.heading, 0, Math.max( 300, this.skyAlt * 0.5 ), 'rgba(140,220,255,0.85)', [ 10 * dpr, 8 * dpr ], 'HEADING' );
		this.drawWaterLine( ctx, W, H, dpr, head, sub.bearing, 0, 4100, inArc ? 'rgba(255,214,120,0.9)' : 'rgba(255,120,90,0.8)', [], inArc ? 'TORPEDO LINE' : 'OUTSIDE ARC' );
		// the boat: a marker (she is under water and hard to see from up here)
		const L = Math.max( 9 * dpr, 67 * 0.5 * pxPerM ), B = Math.max( 3 * dpr, L * 0.18 );
		ctx.fillStyle = 'rgba(140,220,255,0.95)';
		ctx.beginPath();
		ctx.moveTo( sx, sy - L ); ctx.lineTo( sx + B, sy + L * 0.6 ); ctx.lineTo( sx, sy + L ); ctx.lineTo( sx - B, sy + L * 0.6 ); ctx.closePath();
		ctx.fill();
		// ships
		ctx.textAlign = 'center';
		for ( const s of g.convoy.ships ) {

			if ( s.state === 'sunk' ) continue;
			if ( ! this.project( _v.set( s.position.x, 0, s.position.z ), _w ) ) continue;
			const x = _w.x * W, y = _w.y * H;
			if ( x < - 50 || x > W + 50 || y < - 50 || y > H + 50 ) continue;
			ctx.fillStyle = ! s.afloat ? 'rgba(200,200,200,0.6)' : s.escort ? 'rgba(255,140,110,0.95)' : s.ammo ? 'rgba(255,200,90,0.95)' : 'rgba(240,232,200,0.9)';
			const tag = s.afloat ? ( s.escort ? 'escort' : s.ammo ? 'AMMUNITION' : s.hits ? `${ s.hits } hit` : '' ) : 'sinking';
			ctx.fillText( s.name, x, y - ( s.length * 0.5 * pxPerM + 10 * dpr ) );
			if ( tag ) ctx.fillText( tag, x, y + s.length * 0.5 * pxPerM + 16 * dpr );

		}

		// torpedoes
		ctx.fillStyle = 'rgba(255,214,120,1)';
		for ( const t of g.torpedoes.list ) {

			if ( ! this.project( _v.set( t.position.x, 0, t.position.z ), _w ) ) continue;
			const x = _w.x * W, y = _w.y * H, r = 5 * dpr;
			ctx.beginPath(); ctx.moveTo( x, y - r ); ctx.lineTo( x + r, y ); ctx.lineTo( x, y + r ); ctx.lineTo( x - r, y ); ctx.closePath(); ctx.fill();

		}

		ctx.font = `600 ${ 13 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(240,232,200,0.9)';
		const hdg = ( ( sub.heading / DEG ) % 360 + 360 ) % 360, brg = ( ( sub.bearing / DEG ) % 360 + 360 ) % 360;
		ctx.font = `${ 11 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(240,232,200,0.7)';
		ctx.fillText( 'mouse pan   wheel · ↑ ↓ zoom   ← → periscope   R recentre', W / 2, H - 62 * dpr );
		ctx.font = `600 ${ 13 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(240,232,200,0.9)';
		ctx.fillText( `HDG ${ String( Math.round( hdg ) % 360 ).padStart( 3, '0' ) }°   BRG ${ String( Math.round( brg ) % 360 ).padStart( 3, '0' ) }°   ALT ${ Math.round( this.skyAlt ) } m   ${ inArc ? 'IN ARC' : 'NO SHOT' }   TORPS ${ g.rules.torpedoes }`, W / 2, H - 22 * dpr );
		ctx.restore();

	}

	// Free camera. Flying: the mouse and arrows look, W A S D move, Q / E down / up, Shift 4× faster,
	// Ctrl slower, the wheel sets the speed (which also grows with height). Movement and look ease in
	// and out. O orbits the ship nearest the middle of the view (Tab: the next ship), R comes back to
	// the boat.
	updateFree( dt, look, wheel, k, input ) {

		const g = this.game, fr = this.free;
		const fast = k( 'ShiftLeft' ) || k( 'ShiftRight' ) ? 4 : k( 'ControlLeft' ) || k( 'ControlRight' ) ? 0.25 : 1;
		const lr = 1.4 * dt;
		const ax = ( k( 'ArrowRight' ) ? 1 : 0 ) - ( k( 'ArrowLeft' ) ? 1 : 0 ), ay = ( k( 'ArrowUp' ) ? 1 : 0 ) - ( k( 'ArrowDown' ) ? 1 : 0 );
		const mf = ( k( 'KeyW' ) ? 1 : 0 ) - ( k( 'KeyS' ) ? 1 : 0 );
		const mr = ( k( 'KeyD' ) ? 1 : 0 ) - ( k( 'KeyA' ) ? 1 : 0 );
		const mu = ( k( 'KeyE' ) ? 1 : 0 ) - ( k( 'KeyQ' ) ? 1 : 0 );
		const afloat = g.convoy.ships.filter( ( s ) => s.state !== 'sunk' );

		if ( input.hit( 'KeyR' ) ) {

			// back to the boat: behind and above her, looking along her course
			const f = headingVector( g.sub.heading, _f );
			fr.pos.set( g.sub.position.x - f.x * 70, 28, g.sub.position.z - f.z * 70 );
			fr.tYaw = fr.yaw = g.sub.heading;
			fr.tPitch = fr.pitch = - 0.3;
			fr.vel.set( 0, 0, 0 );
			fr.orbit = null;

		}

		if ( input.hit( 'KeyO' ) ) {

			if ( fr.orbit ) fr.orbit = null;
			else {

				// the ship nearest the middle of the view, else the nearest
				let best = null, bestE = 25 * DEG;
				for ( const s of afloat ) {

					const d = _v.copy( s.position ).sub( fr.pos );
					const e = Math.abs( wrapAngle( Math.atan2( d.x, - d.z ) - fr.yaw ) );
					if ( e < bestE ) { bestE = e; best = s; }

				}

				if ( ! best ) best = afloat.slice().sort( ( a, b ) => a.position.distanceTo( fr.pos ) - b.position.distanceTo( fr.pos ) )[ 0 ];
				if ( best ) this.orbitShip( best );

			}

		}

		if ( fr.orbit && input.hit( 'Tab' ) && afloat.length ) {

			const i = afloat.indexOf( fr.orbit.ship );
			this.orbitShip( afloat[ ( i + 1 ) % afloat.length ] );

		}

		if ( fr.orbit && fr.orbit.ship.state === 'sunk' ) fr.orbit = null;

		if ( fr.orbit ) {

			// round the ship: the mouse / arrows / A D swing round, Q E up and down, W S / wheel in and out
			const o = fr.orbit;
			o.yaw = wrapAngle( o.yaw + look.x * 0.004 + ( ax + mr ) * lr );
			o.pitch = MathUtils.clamp( o.pitch + look.y * 0.003 + ( ay + mu ) * lr * 0.6, - 0.05, 1.45 );
			o.dist = MathUtils.clamp( o.dist * ( 1 + wheel * 0.1 ) * ( 1 - mf * dt * 1.2 ), o.ship.length * 0.45, 4000 );
			const c = _w.copy( o.ship.position ).setY( o.ship.spec.freeboard + 4 );
			const want = _v.set( Math.sin( o.yaw ) * Math.cos( o.pitch ), Math.sin( o.pitch ), - Math.cos( o.yaw ) * Math.cos( o.pitch ) ).multiplyScalar( o.dist ).add( c );
			fr.pos.lerp( want, 1 - Math.exp( - dt * 6 ) );
			const d = _f.copy( c ).sub( fr.pos );
			fr.yaw = fr.tYaw = Math.atan2( d.x, - d.z );
			fr.pitch = fr.tPitch = Math.asin( MathUtils.clamp( d.y / Math.max( d.length(), 1e-3 ), - 1, 1 ) );
			fr.vel.set( 0, 0, 0 );

		} else {

			fr.tYaw = wrapAngle( fr.tYaw + look.x * 0.0022 + ax * lr );
			fr.tPitch = MathUtils.clamp( fr.tPitch - look.y * 0.0022 + ay * lr, - 1.5, 1.5 );
			// ease the look toward where the mouse put it
			const e = 1 - Math.exp( - dt * 14 );
			fr.yaw = wrapAngle( fr.yaw + wrapAngle( fr.tYaw - fr.yaw ) * e );
			fr.pitch += ( fr.tPitch - fr.pitch ) * e;
			if ( wheel ) fr.speed = MathUtils.clamp( fr.speed * ( 1 - wheel * 0.15 ), 3, 400 );
			// faster high up, gentle near the water
			const v = fr.speed * fast * MathUtils.clamp( fr.pos.y / 30, 0.4, 6 );
			const fx = Math.sin( fr.yaw ) * Math.cos( fr.pitch ), fy = Math.sin( fr.pitch ), fz = - Math.cos( fr.yaw ) * Math.cos( fr.pitch );
			const rx = Math.cos( fr.yaw ), rz = Math.sin( fr.yaw );
			const want = _v.set( fx * mf + rx * mr, fy * mf + mu, fz * mf + rz * mr );
			if ( want.lengthSq() > 1 ) want.normalize();
			want.multiplyScalar( v );
			fr.vel.lerp( want, 1 - Math.exp( - dt * ( mf || mr || mu ? 4 : 3 ) ) );
			fr.pos.addScaledVector( fr.vel, dt );

		}

		// stays above the sea: clear of the wave under the camera (its height comes from the GPU water
		// query, a frame late, hence the margin)
		const floor = Math.max( 2, ( g.app.cameraWaterHeight || 0 ) + 1.5 );
		if ( fr.pos.y < floor ) { fr.pos.y = floor; if ( fr.vel.y < 0 ) fr.vel.y = 0; }
		fr.pos.y = Math.min( fr.pos.y, 3000 );

	}

	orbitShip( s ) {

		const fr = this.free;
		const d = _v.copy( fr.pos ).sub( s.position );
		const dist = MathUtils.clamp( Math.hypot( d.x, d.z ), s.length * 0.9, s.length * 1.6 );
		fr.orbit = { ship: s, yaw: Math.atan2( d.x, - d.z ), pitch: MathUtils.clamp( Math.atan2( Math.max( d.y, 5 ), Math.hypot( d.x, d.z ) ), 0.08, 0.6 ), dist };

	}

	drawFreeHelp( ctx, W, H, dpr ) {

		const o = this.free.orbit;
		const lines = o ? [ `ORBITING ${ o.ship.name.toUpperCase() }`, 'mouse · A D swing round   Q E height   W S · wheel distance   Tab next ship   O fly free' ]
			: [ `FREE CAMERA · ${ Math.round( this.free.speed ) } (wheel)`, 'mouse look   W A S D fly   Q E down / up   Shift fast   Ctrl slow   O orbit a ship   R back to boat' ];
		ctx.save();
		ctx.textAlign = 'center';
		ctx.font = `600 ${ 11 * dpr }px 'JetBrains Mono', monospace`;
		const w = Math.max( ...lines.map( ( l ) => ctx.measureText( l ).width ) );
		const y = 140 * dpr;
		ctx.fillStyle = 'rgba(0,0,0,0.35)';
		ctx.fillRect( W / 2 - w / 2 - 10 * dpr, y - 14 * dpr, w + 20 * dpr, 40 * dpr );
		ctx.fillStyle = 'rgba(240,232,200,0.9)';
		lines.forEach( ( l, i ) => ctx.fillText( l, W / 2, y + i * 16 * dpr ) );
		ctx.restore();

	}

	drawCompass( ctx, W, H, dpr ) {

		const sub = this.game.sub;
		ctx.save();
		// on the water, when the camera is above it: the boat's heading (blue, dashed) and the line the
		// torpedoes will run down (amber; red when it is outside the firing arc)
		if ( this.camera.position.y > this.game.app.cameraWaterHeight ) {

			const relBow = wrapAngle( sub.heading - sub.bearing );
			const inArc = Math.abs( relBow ) <= GYRO_LIMIT;
			const bow = sub.bow( new Vector3() ), head = sub.periscopeHead( new Vector3() );
			this.drawWaterLine( ctx, W, H, dpr, bow, sub.heading, 10, 320, 'rgba(140,220,255,0.85)', [ 10 * dpr, 8 * dpr ], 'HEADING' );
			this.drawWaterLine( ctx, W, H, dpr, head, sub.bearing, 0, 2500, inArc ? 'rgba(255,214,120,0.85)' : 'rgba(255,120,90,0.75)', [], inArc ? 'TORPEDO LINE' : 'OUTSIDE ARC' );

		}

		ctx.font = `600 ${ 13 * dpr }px 'JetBrains Mono', monospace`;
		ctx.textAlign = 'center';
		ctx.fillStyle = 'rgba(240,232,200,0.9)';
		const hdg = ( ( sub.heading / DEG ) % 360 + 360 ) % 360;
		ctx.fillText( `HDG ${ String( Math.round( hdg ) % 360 ).padStart( 3, '0' ) }°   RUDDER ${ sub.turn < 0 ? 'LEFT' : sub.turn > 0 ? 'RIGHT' : 'AMIDSHIPS' }`, W / 2, H - 22 * dpr );
		ctx.restore();

	}

	drawSonar( ctx, W, H, dpr ) {

		const g = this.game, sub = g.sub;
		const cx = W / 2, cy = H / 2;
		const R = Math.min( W, H ) * 0.42;
		const RANGE = 5000; // what the hydrophones can hear
		const view = RANGE, k = R / view; // px per metre
		const ox = cx, oy = cy; // the boat, at the centre
		const toScope = ( rel, r ) => [ ox + Math.sin( rel ) * r * k, oy - Math.cos( rel ) * r * k ];
		ctx.save();
		ctx.fillStyle = 'rgba(2,8,6,0.94)';
		ctx.fillRect( 0, 0, W, H );
		const bg = ctx.createRadialGradient( cx, cy, 0, cx, cy, R );
		bg.addColorStop( 0, 'rgba(10,40,26,1)' );
		bg.addColorStop( 1, 'rgba(4,18,12,1)' );
		ctx.fillStyle = bg;
		ctx.beginPath(); ctx.arc( cx, cy, R, 0, Math.PI * 2 ); ctx.fill();
		ctx.strokeStyle = 'rgba(90,220,140,0.25)';
		ctx.lineWidth = 1 * dpr;
		// bearing ticks round the rim (directions, heading up)
		ctx.font = `${ 10 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(110,230,150,0.55)';
		ctx.textAlign = 'center';
		for ( let d = 0; d < 360; d += 10 ) {

			const a = d * DEG - sub.heading;
			const x0 = cx + Math.sin( a ) * R, y0 = cy - Math.cos( a ) * R;
			const x1 = cx + Math.sin( a ) * ( R + ( d % 30 === 0 ? 10 : 5 ) * dpr ), y1 = cy - Math.cos( a ) * ( R + ( d % 30 === 0 ? 10 : 5 ) * dpr );
			ctx.beginPath(); ctx.moveTo( x0, y0 ); ctx.lineTo( x1, y1 ); ctx.stroke();
			if ( d % 30 === 0 ) ctx.fillText( String( d ).padStart( 3, '0' ), cx + Math.sin( a ) * ( R + 22 * dpr ), cy - Math.cos( a ) * ( R + 22 * dpr ) + 4 * dpr );

		}

		// everything else inside the scope only
		ctx.beginPath(); ctx.arc( cx, cy, R, 0, Math.PI * 2 ); ctx.clip();
		// range rings round the boat, at a step that suits the zoom
		const step = [ 100, 200, 250, 500, 1000, 2000 ].find( ( st ) => view / st <= 6 ) || 2000;
		ctx.textAlign = 'left';
		for ( let r = step; r <= RANGE; r += step ) {

			ctx.beginPath(); ctx.arc( ox, oy, r * k, 0, Math.PI * 2 ); ctx.stroke();
			ctx.fillText( r >= 1000 ? `${ r / 1000 } km` : `${ r } m`, ox + 4 * dpr, oy - r * k + 12 * dpr );

		}

		// sweep with an afterglow
		const sw = this.sweep;
		for ( let i = 0; i < 24; i ++ ) {

			const a = sw - i * 0.03;
			ctx.strokeStyle = `rgba(120,255,170,${ 0.5 * ( 1 - i / 24 ) })`;
			const [ ex, ey ] = toScope( a, RANGE );
			ctx.beginPath(); ctx.moveTo( ox, oy ); ctx.lineTo( ex, ey ); ctx.stroke();

		}

		// contacts light up as the sweep passes them, then fade
		const rough = g.sea.beaufort - 4;
		const contacts = [];
		for ( const s of g.convoy.ships ) if ( s.state !== 'sunk' ) contacts.push( { obj: s, p: s.position, kind: s.escort ? 'escort' : 'merchant', hunting: s.ai && s.ai.state !== 'screen', sinking: s.state === 'sinking' } );
		for ( const t of g.torpedoes.list ) contacts.push( { obj: t, p: t.position, kind: 'torpedo' } );
		for ( const c of contacts ) {

			const dx = c.p.x - sub.position.x, dz = c.p.z - sub.position.z;
			const r = Math.hypot( dx, dz );
			if ( r > RANGE ) continue;
			const brg = Math.atan2( dx, - dz );
			const rel = wrapAngle( brg - sub.heading );
			const passed = wrapAngle( sw - rel ) ;
			let b = this.blips.get( c.obj );
			if ( ! b || ( passed > 0 && passed < 0.15 ) || c.kind === 'torpedo' ) {

				// noise grows with the sea state (surface noise masks the echoes)
				const jit = ( 30 + rough * 25 ) * ( r / RANGE + 0.2 );
				b = { rel, r: r + ( Math.random() - 0.5 ) * jit, t: performance.now() };
				this.blips.set( c.obj, b );

			}

			const age = ( performance.now() - b.t ) / 4000;
			const a = Math.max( 0.15, 1 - age );
			const [ x, y ] = toScope( b.rel, b.r );
			if ( c.kind === 'torpedo' ) {

				ctx.fillStyle = 'rgba(255,240,160,0.95)';
				ctx.fillRect( x - 1.5 * dpr, y - 1.5 * dpr, 3 * dpr, 3 * dpr );
				continue;

			}

			ctx.fillStyle = c.hunting ? `rgba(255,110,90,${ a })` : c.sinking ? `rgba(120,160,140,${ a * 0.6 })` : `rgba(130,255,170,${ a })`;
			ctx.beginPath();
			if ( c.kind === 'escort' ) {

				ctx.moveTo( x, y - 6 * dpr ); ctx.lineTo( x + 5 * dpr, y + 4 * dpr ); ctx.lineTo( x - 5 * dpr, y + 4 * dpr );

			} else ctx.rect( x - 6 * dpr, y - 3 * dpr, 12 * dpr, 6 * dpr );

			ctx.fill();
			if ( c.hunting ) {

				ctx.font = `600 ${ 9 * dpr }px 'JetBrains Mono', monospace`;
				ctx.fillText( 'HUNTING', x, y - 10 * dpr );

			}

		}

		// clutter in rough seas
		ctx.fillStyle = 'rgba(110,230,150,0.25)';
		for ( let i = 0; i < rough * 30; i ++ ) {

			const a = Math.random() * Math.PI * 2, r = Math.sqrt( Math.random() ) * RANGE * 0.35;
			const [ x, y ] = toScope( a, r );
			ctx.fillRect( x, y, 1.5 * dpr, 1.5 * dpr );

		}

		// own boat
		ctx.fillStyle = '#e9e2b8';
		ctx.beginPath(); ctx.moveTo( ox, oy - 9 * dpr ); ctx.lineTo( ox + 4 * dpr, oy + 7 * dpr ); ctx.lineTo( ox - 4 * dpr, oy + 7 * dpr ); ctx.fill();
		// periscope bearing line
		const pb = wrapAngle( sub.bearing - sub.heading );
		ctx.strokeStyle = 'rgba(240,220,140,0.35)';
		ctx.setLineDash( [ 4 * dpr, 6 * dpr ] );
		const [ px, py ] = toScope( pb, RANGE );
		ctx.beginPath(); ctx.moveTo( ox, oy ); ctx.lineTo( px, py ); ctx.stroke();
		ctx.setLineDash( [] );
		ctx.restore();
		ctx.save();
		ctx.font = `600 ${ 14 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(130,255,170,0.85)';
		ctx.textAlign = 'left';
		ctx.fillText( 'SONAR · HEADING UP · 5 km', 24 * dpr, 96 * dpr );
		ctx.font = `${ 11 * dpr }px 'JetBrains Mono', monospace`;
		ctx.fillStyle = 'rgba(130,255,170,0.6)';
		ctx.fillText( '▲ escort   ▬ merchant   · torpedo   red: hunting you', 24 * dpr, 116 * dpr );
		ctx.restore();

	}

}
