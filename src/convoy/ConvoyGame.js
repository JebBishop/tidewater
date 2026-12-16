import { Vector3, MathUtils } from '../engine/index.js';
import { G } from '../core/Globals.js';
import { ConvoyRules, SINKS_TO_ADVANCE, SHIP_CLASSES } from './rules.js';
import { SEA_STATES } from './seaState.js';
import { Convoy } from './Convoy.js';
import { Submarine, PERISCOPE_DEPTH } from './Submarine.js';
import { Torpedoes, GYRO_LIMIT } from './Torpedoes.js';
import { Particles } from './Particles.js';
import { Effects } from './Effects.js';
import { Views } from './Views.js';
import { HUD } from './HUD.js';
import { ConvoyAudio } from './Audio.js';
import { damageUniforms, MAX_DAMAGE_SPOTS } from './ShipModels.js';
import { headingVector, headingTo, wrapAngle } from './Ship.js';

const _v = new Vector3(), _w = new Vector3();
const DEG = Math.PI / 180;
const MAX_SHIPS = 13;
const BEST_KEY = 'convoy.best';

// The game: the submarine, the convoy, torpedoes, escorts' attacks, scoring and levels, cameras,
// HUD and sound, on top of ConvoyApp's sea and sky.
export class ConvoyGame {

	constructor( app ) {

		this.app = app;
		app.game = this;
		const scene = app.scene;
		this.wakeField = app.wakeField;
		this.rules = new ConvoyRules();
		this.audio = app.qs.has( 'noAudio' ) ? null : new ConvoyAudio();
		this.particles = new Particles( scene );
		this.effects = new Effects( { particles: this.particles, wake: app.wakeField, lights: app.localLights, audio: this.audio } );
		this.sub = new Submarine( scene );
		this.convoy = new Convoy( { scene, game: this } );
		this.torpedoes = new Torpedoes( { scene, game: this } );
		this.views = new Views( this );
		this.hud = new HUD();
		this.spread = 1;
		this.time = 0;
		this.paused = false;
		this.started = false;
		this.timers = [];
		this.charges = [];
		this.shells = [];
		this.focus = new Vector3();
		this.querySlot = app.query.allocate( 'ships', MAX_SHIPS * 4 );
		this.levelEnd = null;
		this.best = Number( localStorage.getItem( BEST_KEY ) || 0 );
		this.startLevel( true );

	}

	get sea() {

		return this.app.sea;

	}

	// game clock (the level starts at its hour; time compression runs it faster)
	clock() {

		const h = this.app.settings.timeOfDay;
		const hh = Math.floor( h ), mm = Math.floor( ( h - hh ) * 60 );
		return `${ String( hh ).padStart( 2, '0' ) }:${ String( mm ).padStart( 2, '0' ) }`;

	}

	startLevel( first = false ) {

		const r = this.rules;
		this.app.setSeaState( r.level - 1 );
		this.sub.reset();
		if ( ! first ) this.sub.hull = Math.min( 1, ( this.hullCarry ?? this.sub.hull ) + 0.25 ); // repairs between convoys
		this.torpedoes.clear();
		this.particles.clear();
		this.charges.length = 0;
		this.shells.length = 0;
		this.timers.length = 0;
		this.levelEnd = null;
		this.convoy._turnedAway = false;
		this.convoy.spawn( this.sea, this.sub.position );
		this.convoy.ships.forEach( ( s, i ) => {

			s.querySlot = i < MAX_SHIPS ? this.querySlot + i * 4 : - 1;

		} );
		// point the boat (and the periscope) at the convoy's track
		// the boat faces the point where the convoy's track passes closest; the periscope looks at the convoy
		const c = this.convoy.center;
		const f = headingVector( this.convoy.course, _w );
		const along = ( this.sub.position.x - c.x ) * f.x + ( this.sub.position.z - c.z ) * f.z;
		this.sub.heading = headingTo( this.sub.position, _v.copy( c ).addScaledVector( f, along ) );
		this.sub.bearing = headingTo( this.sub.position, c );
		this.sub.update( 0 );
		// keep the sun out of the attack: put it behind the boat, give or take 40 degrees, so the convoy
		// is lit, not a silhouette in the glare (the sky's azimuth offset turns it about the vertical)
		{

			const st = this.app.settings;
			st.sunAzimuth = 0;
			this.app.updateSun();
			const d = this.app.atmosphere.sunDir.value;
			const az0 = Math.atan2( d.x, - d.z );
			const want = this.sub.heading + Math.PI + ( Math.random() - 0.5 ) * 80 * Math.PI / 180;
			st.sunAzimuth = MathUtils.radToDeg( wrapAngle( az0 - want ) );
			this.app.updateSun();

		}

		this.views.mode = 'periscope';
		this.views.sonar = false;
		this.views.sky = false;
		this.app.timeScale = 1;

	}

	// ------------------------------------------------------------------ frame

	update( dt, realDt ) {

		const input = this.app.input;
		this.handleGlobalKeys( input );
		const active = this.started && ! this.paused && ! this.hud.cardOpen;
		if ( active ) this.handleKeys( input, dt, realDt );
		else input.consumeLook();

		if ( active && dt > 0 ) {

			this.time += dt;
			// the light goes as the battle goes on (minutes of game time move the clock)
			this.app.settings.timeOfDay += dt / 3600 * 2.2;
			this.sub.update( dt );
			this.convoy.update( dt, this.time );
			this.torpedoes.update( dt, this.convoy.ships );
			this.updateTimers( dt );
			this.updateCharges( dt );
			this.updateShells( dt );
			this.stampWakes( dt );
			for ( const s of this.convoy.ships ) {

				this.effects.shipFires( s, dt );
				this.effects.funnelSmoke( s, dt );

			}

			this.checkLevel( dt );

		}

		this.views.update( dt, realDt, input );
		this.app.dryLens = this.views.sky && ! this.views.sonar;
		this.updateShipDetail();
		this.particles.wind.set( G.windDir.value.x, 0, G.windDir.value.y ).multiplyScalar( G.windSpeed.value * 0.6 );
		this.particles.update( dt, this.app.camera );
		this.effects.update( dt );
		this.updateDamageUniforms();
		this.focus.copy( this.sub.position );

	}

	updateShipDetail() {

		const cam = this.app.camera;
		const H = window.innerHeight * Math.min( window.devicePixelRatio || 1, 2 );
		const pxPerM = H / ( 2 * Math.tan( cam.fov * Math.PI / 360 ) );
		for ( const s of this.convoy.ships ) s.updateDetail( cam.position, pxPerM );

	}

	queueQueries( q ) {

		for ( const s of this.convoy.ships ) s.queueQueries( q, q.latency );

	}

	afterFrame( realDt ) {

		const q = this.app.query;
		for ( const s of this.convoy.ships ) s.readQueries( q );
		this.hud.update( this );
		this.views.draw( this.hud );
		if ( this.audio ) {

			const cam = this.app.camera;
			this.audio.update( realDt, { listener: cam.position, underwater: cam.position.y < this.app.cameraWaterHeight ? 1 : 0, wind: Math.min( 1, G.windSpeed.value / 20 ), sea: Math.min( 1, G.windSpeed.value / 20 ) } );

		}

	}

	// ------------------------------------------------------------------ input

	handleGlobalKeys( input ) {

		if ( ! this.started ) return;
		if ( input.hit( 'KeyP' ) && ! this.hud.cardOpen ) {

			this.paused = ! this.paused;
			this.hud.message( this.paused ? 'Paused (P to resume)' : 'Resumed' );

		}

		if ( input.hit( 'KeyM' ) && this.audio ) {

			this.audio.setMuted( ! this.audio.muted );
			this.hud.message( this.audio.muted ? 'Sound off' : 'Sound on' );

		}

		// H opens the controls card and closes it again
		if ( input.hit( 'KeyH' ) ) {

			if ( this.helpOpen ) {

				document.getElementById( 'card-btn' ).click();

			} else if ( ! this.hud.cardOpen ) {

				const was = this.paused;
				this.paused = true;
				this.helpOpen = true;
				document.exitPointerLock?.();
				this.hud.showCard( 'Controls', this.hud.keysTable(), 'Back to the periscope (H)' ).then( () => {

					this.helpOpen = false;
					this.paused = was;
					if ( this.started ) this.app.input.requestLock();

				} );

			}

		}

	}

	handleKeys( input, dt, realDt ) {

		const sub = this.sub, views = this.views;
		if ( input.hit( 'KeyV' ) ) views.cycle();
		if ( input.hit( 'KeyC' ) ) {

			if ( this.torpedoes.live.length ) views.setMode( 'torpedo' );
			else this.hud.message( 'No torpedo running' );

		}

		if ( input.hit( 'KeyT' ) ) {

			// T cycles: sonar, then the sky view, then back to the view underneath
			if ( views.sonar ) { views.sonar = false; views.sky = true; } else if ( views.sky ) views.sky = false;
			else views.sonar = true;
			if ( views.sonar && this.audio ) this.audio.ping( 0.12 );

		}

		if ( input.hit( 'KeyZ' ) ) views.zoom = ! views.zoom;
		if ( input.hit( 'KeyX' ) ) {

			this.app.timeScale = this.app.timeScale > 1 ? 1 : 4;
			this.hud.message( this.app.timeScale > 1 ? 'Time compression ×4' : 'Time ×1' );

		}

		// the free camera takes W A S D Q E for flying: the boat holds her course and speed meanwhile
		const flying = views.mode === 'free' && ! views.sonar && ! views.sky;
		if ( flying ) sub.turn = 0;
		else {
			if ( input.down( 'KeyW' ) && ! sub.deep && sub.depth > PERISCOPE_DEPTH - 2 ) sub.raise = Math.min( 1, sub.raise + realDt * 0.4 );
			if ( input.down( 'KeyS' ) ) sub.raise = Math.max( 0, sub.raise - realDt * 0.5 );
			let turn = ( input.down( 'KeyD' ) ? 1 : 0 ) - ( input.down( 'KeyA' ) ? 1 : 0 );
			if ( views.mode === 'chase' && ! views.sonar ) turn += ( input.down( 'ArrowRight' ) ? 1 : 0 ) - ( input.down( 'ArrowLeft' ) ? 1 : 0 );
			sub.turn = MathUtils.clamp( turn, - 1, 1 );
			if ( input.hit( 'KeyQ' ) ) {

				sub.setOrder( sub.order - 1 );
				this.hud.message( sub.speedName );

			}

			if ( input.hit( 'KeyE' ) ) {

				sub.setOrder( sub.order + 1 );
				this.hud.message( sub.speedName );

			}

		}

		if ( input.hit( 'KeyF' ) ) {

			sub.toggleDeep();
			this.hud.message( sub.deep ? 'Take her deep: 65 metres' : 'Periscope depth' );

		}

		for ( const [ code, n ] of [ [ 'Digit1', 1 ], [ 'Digit2', 2 ], [ 'Digit3', 3 ] ] ) if ( input.hit( code ) ) {

			this.spread = n;
			this.hud.message( n === 1 ? 'Single shots' : `Spread of ${ n }` );

		}

		if ( input.hit( 'Space' ) ) this.fire();

	}

	// ------------------------------------------------------------------ attack

	fire() {

		const sub = this.sub, r = this.rules;
		if ( ! r.canFire() ) {

			this.hud.message( r.torpedoes <= 0 ? 'No torpedoes left' : 'Cannot fire now', 'warn' );
			return;

		}

		if ( ! sub.atPeriscopeDepth ) {

			this.hud.message( 'Too deep to fire: come up to periscope depth (F)', 'warn' );
			return;

		}

		const course = sub.bearing;
		if ( Math.abs( wrapAngle( course - sub.heading ) ) > GYRO_LIMIT ) {

			this.hud.message( 'Bearing outside the gyro limits: turn the boat (A / D)', 'warn' );
			return;

		}

		const n = Math.min( this.spread, r.torpedoes );
		for ( let i = 0; i < n; i ++ ) {

			const off = ( i - ( n - 1 ) / 2 ) * 2.5 * DEG;
			this.after( i * 1.3, () => {

				if ( ! r.fire() ) return;
				this.torpedoes.fire( sub, course + off, this.sea.broach, sub.periscopeHead( _w ) );
				if ( this.audio ) this.audio.launch();
				const b = sub.bow( _v );
				this.wakeField.disc( b.x, b.z, 6, 0.6, 1.0 );

			} );

		}

		this.hud.message( n > 1 ? `Spread of ${ n } away` : 'Torpedo away', 'good', 2200 );
		// the tracks give the boat away: lookouts on the nearest escorts may see them and come down them
		const seen = ( 0.5 + 0.5 * ( 1 - G.night.value ) ) * this.sea.lookout;
		if ( Math.random() < seen ) {

			const at = sub.position.clone();
			this.after( 18 + Math.random() * 12, () => this.convoy.alertEscorts( at, 380, this.time, 1 ) );

		}

	}

	onTorpedoHit( t, ship, u, at ) {

		const r = this.rules;
		const final = ! t.dud && r.isFinalHit( ship );
		const res = r.hit( ship, u, t.dud );
		if ( t.dud ) {

			this.effects.dud( at );
			this.hud.message( `Dud! It struck ${ ship.name } and did not go off  +${ res.points }`, '', 4000 );
			this.views.holdImpact( at );
			return;

		}

		const local = ship.toLocal( at, _v );
		const hitLocal = ship.takeHit( u, local.x, final );
		const pos = ship.toWorld( hitLocal, _w ).clone();
		pos.y = Math.max( pos.y, 0.5 );
		if ( final && ship.ammo ) this.ammoShipExplodes( ship, pos, res.points );
		else this.effects.explosion( pos, final, this.app.camera.position );
		this.views.holdImpact( pos );
		if ( final && ship.ammo ) {

			// (ammoShipExplodes has said it all)

		} else if ( final ) {

			const extra = SHIP_CLASSES[ ship.cls ].escort ? ' (escort)' : '';
			this.hud.message( `${ ship.name } is going down${ extra }  +${ res.points }`, 'good', 5000 );
			// some time later her boilers or cargo go up as she sinks
			if ( ! ship.escort && Math.random() < 0.6 ) this.after( 8 + Math.random() * 10, () => {

				if ( ship.state !== 'sinking' ) return;
				const p = ship.toWorld( _v.set( 0, ship.model.deckAt( 0 ), ( Math.random() - 0.5 ) * ship.length * 0.6 ) ).clone();
				if ( p.y > 0 ) this.effects.explosion( p, false, this.app.camera.position );

			} );
			if ( r.levelWon && ! r.ammoBlown && ! this.levelEnd ) this.hud.message( `${ SINKS_TO_ADVANCE } ships sunk: the convoy is broken`, 'good', 5000 );

		} else this.hud.message( `Hit ${ res.zone === 'midships' ? 'amidships' : 'at the ' + res.zone }: ${ ship.name }  +${ res.points }`, 'good', 3500 );

		// the explosion brings the escorts down the track
		this.convoy.alertEscorts( this.sub.position, 450, this.time, 2 );

	}

	// Two ships have run into each other (Convoy.collide). Each takes a hit, scored as a torpedo hit
	// would be: a point, and the sinking bonus if it finishes her.
	onCollision( a, b, at, closing ) {

		const r = this.rules;
		const cam = this.app.camera.position;
		const said = [];
		let points = 0;
		for ( const [ ship, other ] of [ [ a, b ], [ b, a ] ] ) {

			if ( ! ship.afloat ) continue;
			const local = ship.toLocal( at, _v );
			const u = MathUtils.clamp( local.z / ship.length + 0.5, 0, 1 );
			const final = r.isFinalHit( ship );
			const res = r.hit( ship, u, false );
			points += res.points;
			const hitLocal = ship.takeHit( u, local.x || ( other.position.x - ship.position.x ), final, true );
			const pos = ship.toWorld( hitLocal, _w ).clone();
			pos.y = Math.max( pos.y, 0.5 );
			if ( final && ship.ammo ) {

				this.ammoShipExplodes( ship, pos, res.points );
				return;

			}

			if ( final ) {

				this.effects.explosion( pos, true, cam );
				said.push( `${ ship.name } is going down` );

			} else said.push( `${ ship.name } holed` );

		}

		this.effects.dud( at );
		this.effects.splash( at, 0.8 );
		this.effects.shake = Math.max( this.effects.shake, at.distanceTo( cam ) < 400 ? 0.4 : 0 );
		this.hud.message( `Collision! ${ a.name } and ${ b.name } (${ said.join( ', ' ) })  +${ points }`, 'good', 5000 );
		if ( r.levelWon && ! r.ammoBlown && ! this.levelEnd ) this.hud.message( `${ SINKS_TO_ADVANCE } ships sunk: the convoy is broken`, 'good', 5000 );

	}

	// the ammunition ship's cargo goes up: the convoy is finished for tonight
	ammoShipExplodes( ship, pos, points ) {

		const cam = this.app.camera.position;
		const mid = ship.position.clone().setY( Math.max( 2, ship.model.deckAt( 0 ) ) );
		this.effects.explosion( pos, true, cam );
		this.after( 0.25, () => this.effects.catastrophe( mid, this.app.camera.position ) );
		// her holds going up one after another
		for ( let i = 0; i < 4; i ++ ) this.after( 1.2 + i * ( 0.8 + Math.random() * 1.2 ), () => {

			const p = ship.toWorld( _v.set( 0, ship.model.deckAt( 0 ), ( Math.random() - 0.5 ) * ship.length * 0.7 ) ).clone();
			this.effects.explosion( p, true, this.app.camera.position );

		} );
		this.hud.message( `${ ship.name } was an ammunition ship! She blows up  +${ points }`, 'good', 6000 );
		this.after( 2.5, () => this.hud.message( 'The convoy scatters: this convoy is broken', 'good', 5000 ) );
		this.convoy.raiseAlarm?.();
		// the shock wave through the water: a boat close by is shaken hard
		const d = Math.hypot( ship.position.x - this.sub.position.x, ship.position.z - this.sub.position.z );
		if ( d < 450 ) this.after( d / 1500, () => this.damage( 0.3 * ( 1 - d / 450 ), 'The blast wave slams into the boat!' ) );

	}

	// it has passed every ship and can no longer reach one: stop watching it
	onTorpedoMissed( t ) {

		t.missReported = true;
		const watching = this.views.mode === 'torpedo';
		this.hud.message( watching ? 'Torpedo missed: leaving the torpedo camera' : 'A torpedo has missed', '', 2800 );

	}

	onTorpedoMiss( t ) {

		if ( ! t.missReported ) this.hud.message( 'A torpedo ran out without a hit', '', 2800 );

	}

	// chance per second that the lookouts at `from` see the periscope (or its feather)
	subVisibility( from, range ) {

		const sub = this.sub;
		const head = sub.headY - ( this.app.cameraWaterHeight ?? 0 );
		if ( head <= 0.05 ) return 0;
		const expose = Math.min( 1, head / 1.6 );
		const feather = sub.speed > 2.2 ? 1.7 : 1;
		const light = 0.25 + 0.75 * ( 1 - G.night.value );
		const fog = this.app.fog.transmittance( from, sub.position );
		const rangeK = 1 - MathUtils.smoothstep( range, 300, 2800 );
		const rough = 1 - 0.12 * ( this.sea.beaufort - 4 ); // spray and swell hide a feather
		return 0.09 * this.sea.lookout * expose * feather * light * fog * rangeK * rough;

	}

	onEscortContact( s, how ) {

		const what = { sight: 'has sighted your periscope', asdic: 'has you on ASDIC', tracks: 'is running down your torpedo tracks' }[ how ];
		this.hud.message( `${ s.name } ${ what }!`, 'warn', 4500 );
		if ( this.audio && how === 'asdic' ) this.audio.ping( 0.25 );

	}

	onEscortLostContact( s ) {

		this.hud.message( `${ s.name } has lost contact`, '', 3000 );

	}

	escortFires( s, err ) {

		const sub = this.sub;
		const gun = s.toWorld( _v.set( 0, s.model.deckAt( s.length * 0.3 ) + 2.5, s.length * 0.3 ) ).clone();
		this.effects.gunFlash( gun );
		const head = sub.periscopeHead( new Vector3() );
		const range = gun.distanceTo( head );
		const a = Math.random() * Math.PI * 2, r = Math.abs( gaussian() ) * err;
		const target = new Vector3( head.x + Math.cos( a ) * r, 0, head.z + Math.sin( a ) * r );
		this.shells.push( { target, t: range / 420 + 0.4, hitR: r } );

	}

	updateShells( dt ) {

		for ( let i = this.shells.length - 1; i >= 0; i -- ) {

			const s = this.shells[ i ];
			s.t -= dt;
			if ( s.t > 0 ) continue;
			this.shells.splice( i, 1 );
			this.effects.splash( s.target, 1 );
			const head = this.sub.periscopeHead( _v );
			const d = Math.hypot( s.target.x - head.x, s.target.z - head.z );
			if ( d < 25 && this.views.mode === 'periscope' && this.app.camera.position.y > this.app.cameraWaterHeight ) this.wetLens();
			if ( s.hitR < 6 && this.sub.headY > this.app.cameraWaterHeight ) {

				this.damage( 0.08, 'A shell hit the conning tower!' );

			}

		}

	}

	dropPattern( s, n ) {

		const fwd = headingVector( s.heading, new Vector3() );
		const right = new Vector3( - fwd.z, 0, fwd.x );
		const stern = s.position.clone().addScaledVector( fwd, - s.length * 0.45 );
		// depth setting: shallow when they saw the periscope, a guess otherwise
		const guess = - MathUtils.clamp( - this.sub.depth + ( Math.random() - 0.5 ) * 40, 18, 90 );
		for ( let i = 0; i < n; i ++ ) {

			const p = stern.clone().addScaledVector( fwd, - i * 16 );
			if ( i >= n - 2 ) p.addScaledVector( right, ( i % 2 ? 1 : - 1 ) * 45 ); // thrown from the throwers
			p.y = 0;
			this.charges.push( { pos: p, depth: guess + ( Math.random() - 0.5 ) * 8, t: i * 1.4 } );

		}

		this.hud.message( `${ s.name } is dropping depth charges!`, 'warn', 3500 );
		if ( this.audio ) this.audio.splash( stern, 0.6 );

	}

	updateCharges( dt ) {

		for ( let i = this.charges.length - 1; i >= 0; i -- ) {

			const c = this.charges[ i ];
			c.t -= dt;
			if ( c.t > 0 ) continue;
			c.pos.y -= 3.2 * dt; // sinking
			if ( c.pos.y > c.depth ) continue;
			this.charges.splice( i, 1 );
			this.effects.depthCharge( c.pos, this.app.camera.position );
			const d = c.pos.distanceTo( this.sub.position );
			const dmg = d < 12 ? 0.3 : d < 25 ? 0.15 : d < 45 ? 0.06 : d < 70 ? 0.015 : 0;
			if ( dmg > 0 ) this.damage( dmg, d < 25 ? 'Depth charges close aboard! Leaks forward!' : 'Depth charge: the boat is shaken' );
			else if ( d < 150 ) this.hud.message( 'Depth charges, not close', '', 2200 );

		}

	}

	damage( amount, msg ) {

		const sub = this.sub;
		sub.hull -= amount;
		this.effects.shake = Math.max( this.effects.shake, 1.2 );
		this.hud.message( msg, 'warn', 4000 );
		if ( this.audio ) this.audio.groan( 0.8 );
		if ( sub.hull <= 0 && ! this.rules.gameOver ) this.loseBoat();

	}

	wetLens() {

		const lens = this.app.post.lens;
		lens.wet.value = 1;
		lens.age.value = 0;
		lens.seed.value = Math.random() * 97;

	}

	// ------------------------------------------------------------------ wakes, damage look

	stampWakes() {

		const wf = this.wakeField;
		for ( const s of this.convoy.ships ) {

			if ( s.state === 'sunk' ) continue;
			const f = s.forward;
			const L = s.length, B = s.spec.beam;
			const k = Math.min( 1, s.speed / 7 );
			const sx = s.position.x - f.x * L * 0.5, sz = s.position.z - f.z * L * 0.5;
			if ( s.state === 'sinking' ) {

				// air and oil boiling up around her
				wf.disc( s.position.x, s.position.z, L * 0.45, 0.9, 1.2 );
				continue;

			}

			if ( k > 0.05 ) {

				wf.stamp( sx, sz, sx - f.x * 14, sz - f.z * 14, B * 0.55, 0.9 * k, 0.9 * k );
				// bow waves breaking along both sides forward
				const bx = s.position.x + f.x * L * 0.42, bz = s.position.z + f.z * L * 0.42;
				wf.stamp( bx + f.z * B * 0.5, bz - f.x * B * 0.5, bx - f.x * L * 0.2 + f.z * B * 0.7, bz - f.z * L * 0.2 - f.x * B * 0.7, 2.2, 0.75 * k, 0.4 * k );
				wf.stamp( bx - f.z * B * 0.5, bz + f.x * B * 0.5, bx - f.x * L * 0.2 - f.z * B * 0.7, bz - f.z * L * 0.2 + f.x * B * 0.7, 2.2, 0.75 * k, 0.4 * k );

			}

		}

		// the periscope's feather: a give-away white streak when the boat moves with it up
		const sub = this.sub;
		if ( sub.headY > 0.1 && sub.speed > 0.8 ) {

			const h = sub.periscopeHead( _v );
			const f = headingVector( sub.heading, _w );
			wf.stamp( h.x, h.z, h.x - f.x * 10, h.z - f.z * 10, 0.9, Math.min( 1, sub.speed / 4 ), 0.4 );

		}

	}

	updateDamageUniforms() {

		const U = damageUniforms.fields;
		let n = 0;
		const t = this.time;
		for ( const s of this.convoy.ships ) {

			if ( s.state === 'sunk' ) continue;
			for ( const f of s.fires ) {

				if ( n >= MAX_DAMAGE_SPOTS ) break;
				const p = s.toWorld( f.local, _v );
				const under = p.y < 0;
				const flick = 0.75 + 0.25 * Math.sin( t * 13 + n ) * Math.sin( t * 7.3 + n * 2 );
				U.spot.value[ n ].set( p.x, p.y, p.z, f.radius );
				U.look.value[ n ].set( 1, under ? 0 : f.strength * flick * Math.min( 1, f.age * 2 ), 0, 0 );
				n ++;

			}

		}

		U.count.value = n;
		damageUniforms.set( 'spot', U.spot.value );
		damageUniforms.set( 'look', U.look.value );

	}

	// ------------------------------------------------------------------ level flow

	after( sec, fn ) {

		this.timers.push( { t: sec, fn } );

	}

	updateTimers( dt ) {

		for ( let i = this.timers.length - 1; i >= 0; i -- ) {

			const tm = this.timers[ i ];
			tm.t -= dt;
			if ( tm.t <= 0 ) {

				this.timers.splice( i, 1 );
				tm.fn();

			}

		}

	}

	checkLevel( dt ) {

		const r = this.rules;
		if ( r.gameOver || this.levelEnd ) {

			if ( this.levelEnd ) {

				this.levelEnd.t -= dt;
				if ( this.levelEnd.t <= 0 ) {

					const kind = this.levelEnd.kind;
					this.levelEnd = null;
					this.finishLevel( kind );

				}

			}

			return;

		}

		if ( r.levelWon ) {

			this.levelEnd = { kind: 'won', t: r.ammoBlown ? 14 : 9 }; // (let the ammunition ship burn)
			return;

		}

		const sinking = this.convoy.ships.some( ( s ) => s.state === 'sinking' );
		const pendingFire = this.timers.length > 0;
		if ( r.torpedoes <= 0 && ! this.torpedoes.running && ! pendingFire && ! sinking ) {

			this.levelEnd = { kind: 'out', t: 4 };
			this.hud.message( 'All torpedoes expended', 'warn', 4000 );
			return;

		}

		// the convoy got away: every ship far off and opening
		const fwd = headingVector( this.convoy.course, _v );
		const away = ( this.convoy.center.x - this.sub.position.x ) * fwd.x + ( this.convoy.center.z - this.sub.position.z ) * fwd.z > 0;
		const far = this.convoy.ships.every( ( s ) => ! s.afloat || s.position.distanceTo( this.sub.position ) > 5500 );
		if ( away && far ) {

			this.levelEnd = { kind: 'escaped', t: 3 };
			this.hud.message( 'The convoy has slipped away', 'warn', 4000 );

		}

	}

	loseBoat() {

		this.rules.submarineLost();
		this.effects.depthCharge( this.sub.position.clone(), this.app.camera.position );
		for ( let i = 0; i < 40; i ++ ) this.after( i * 0.05, () => this.effects.torpedoBubbles( this.sub.position.clone().add( _v.set( ( Math.random() - 0.5 ) * 40, Math.random() * 10, ( Math.random() - 0.5 ) * 40 ) ), 1 ) );
		this.levelEnd = { kind: 'lost', t: 4 };

	}

	async finishLevel( kind ) {

		const r = this.rules;
		document.exitPointerLock?.();
		if ( kind === 'won' ) {

			r.endLevel();
			const next = SEA_STATES[ Math.min( r.level, SEA_STATES.length - 1 ) ];
			await this.hud.showCard( `Convoy broken`,
				( r.ammoBlown ? `<p>The ammunition ship went up and took the convoy's nerve with her: the ships scatter into the dark.</p>` : '' ) +
				`<p>Level ${ r.level } complete: <b>${ r.levelSunk }</b> ships sunk, ${ r.levelHits } hits, <b>${ r.levelScore }</b> points.</p>` +
				`<p class="big">Score ${ r.score }</p>` +
				`<p>Ten fresh torpedoes are loaded and the crew patches the hull. Another convoy has been reported, but the weather is worsening: <b>${ next.name.toLowerCase() }</b> (Beaufort ${ next.beaufort })${ next.assist ? '' : ', and from here on the fire-control computer gives no lead: judge it yourself' }.</p>`,
				'Attack the next convoy' );
			this.hullCarry = this.sub.hull;
			r.nextLevel();
			this.startLevel();
			return;

		}

		if ( kind !== 'lost' ) r.endLevel();
		const newBest = r.score > this.best;
		if ( newBest ) {

			this.best = r.score;
			localStorage.setItem( BEST_KEY, String( r.score ) );

		}

		const why = kind === 'lost' ? 'The boat could take no more. The sea closes over her.' : kind === 'escaped' ? `The convoy got away with only ${ r.levelSunk } of ${ SINKS_TO_ADVANCE } ships needed sunk.` : `Torpedoes expended with ${ r.levelSunk } of ${ SINKS_TO_ADVANCE } ships needed sunk.`;
		await this.hud.showCard( kind === 'lost' ? 'Lost with all hands' : 'Patrol over',
			`<p>${ why }</p><p class="big">Score ${ r.score }</p>` +
			`<p>Reached level ${ r.level }. ${ r.totalSunk } ships sunk, ${ r.totalHits } hits from ${ r.totalFired } torpedoes.${ newBest ? ' <b>A new best patrol.</b>' : ` Best: ${ this.best }.` }</p>`,
			'New patrol' );
		r.reset();
		this.startLevel( true );

	}

}

function gaussian() {

	let u = 0, v = 0;
	while ( u === 0 ) u = Math.random();
	while ( v === 0 ) v = Math.random();
	return Math.sqrt( - 2 * Math.log( u ) ) * Math.cos( 2 * Math.PI * v );

}
