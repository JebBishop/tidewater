// Convoy's sound: the island game's wind and underwater recordings for the ambience, everything
// else synthesized with WebAudio (no new recordings): explosions and depth charges (noise bursts
// through low-pass filters with a sub-bass thump), gunfire, splashes, the torpedo launch, the
// clang of a dud, the escorts' ASDIC pings, hull groans and the electric motors.

// public/ files, relative to the page (the build runs from any sub-path)
const asset = ( p ) => p;

export class ConvoyAudio {

	constructor() {

		this.enabled = typeof AudioContext !== 'undefined';
		this.muted = false;
		this.listener = { x: 0, y: 0, z: 0 };
		this.underwater = 0;
		if ( ! this.enabled ) return;
		this.ctx = new AudioContext();
		this.master = this.ctx.createGain();
		this.master.gain.value = 0.8;
		// under water everything is muffled
		this.muffle = this.ctx.createBiquadFilter();
		this.muffle.type = 'lowpass';
		this.muffle.frequency.value = 18000;
		this.muffle.connect( this.master );
		this.master.connect( this.ctx.destination );
		this.noise = this._noiseBuffer( 3 );
		this.loops = {};
		this._loadLoops();

	}

	resume() {

		if ( this.enabled && this.ctx.state !== 'running' ) this.ctx.resume();

	}

	setMuted( m ) {

		this.muted = m;
		if ( this.enabled ) this.master.gain.setTargetAtTime( m ? 0 : 0.8, this.ctx.currentTime, 0.05 );

	}

	_noiseBuffer( sec ) {

		const n = Math.floor( this.ctx.sampleRate * sec );
		const b = this.ctx.createBuffer( 1, n, this.ctx.sampleRate );
		const d = b.getChannelData( 0 );
		for ( let i = 0; i < n; i ++ ) d[ i ] = Math.random() * 2 - 1;
		return b;

	}

	async _loadLoops() {

		const load = async ( name, file, gain ) => {

			try {

				const res = await fetch( asset( 'audio/' + file ) );
				const buf = await this.ctx.decodeAudioData( await res.arrayBuffer() );
				const src = this.ctx.createBufferSource();
				src.buffer = buf;
				src.loop = true;
				const g = this.ctx.createGain();
				g.gain.value = 0;
				src.connect( g ).connect( this.muffle );
				src.start();
				this.loops[ name ] = { g, base: gain };

			} catch ( e ) {

				console.warn( 'audio', file, e );

			}

		};
		await Promise.all( [ load( 'wind', 'wind.ogg', 0.5 ), load( 'sea', 'surf_far.ogg', 0.35 ), load( 'under', 'under_reef.ogg', 0.6 ), load( 'lap', 'boat_lap.ogg', 0.3 ) ] );

	}

	// distance attenuation and the delay of sound in air (it arrives after the flash)
	_at( pos ) {

		const l = this.listener;
		const d = Math.hypot( pos.x - l.x, pos.y - l.y, pos.z - l.z );
		const speed = this.underwater > 0.5 ? 1500 : 343;
		return { gain: Math.min( 1, 120 / Math.max( d, 30 ) ), delay: Math.min( d / speed, 6 ), d };

	}

	_burst( { when = 0, dur = 1.5, gain = 1, freq = 800, q = 0.7, attack = 0.005, type = 'lowpass', thump = 0, thumpFreq = 50 } ) {

		const c = this.ctx, t = c.currentTime + when;
		const src = c.createBufferSource();
		src.buffer = this.noise;
		src.playbackRate.value = 0.7 + Math.random() * 0.3;
		const f = c.createBiquadFilter();
		f.type = type;
		f.frequency.setValueAtTime( freq, t );
		f.frequency.exponentialRampToValueAtTime( Math.max( 40, freq * 0.25 ), t + dur );
		f.Q.value = q;
		const g = c.createGain();
		g.gain.setValueAtTime( 0.0001, t );
		g.gain.exponentialRampToValueAtTime( gain, t + attack );
		g.gain.exponentialRampToValueAtTime( 0.0001, t + dur );
		src.connect( f ).connect( g ).connect( this.muffle );
		src.start( t, Math.random() * 1.2 );
		src.stop( t + dur + 0.1 );
		if ( thump > 0 ) {

			const o = c.createOscillator();
			o.type = 'sine';
			o.frequency.setValueAtTime( thumpFreq * 1.8, t );
			o.frequency.exponentialRampToValueAtTime( thumpFreq * 0.5, t + dur * 0.6 );
			const og = c.createGain();
			og.gain.setValueAtTime( 0.0001, t );
			og.gain.exponentialRampToValueAtTime( thump, t + 0.01 );
			og.gain.exponentialRampToValueAtTime( 0.0001, t + dur * 0.7 );
			o.connect( og ).connect( this.muffle );
			o.start( t );
			o.stop( t + dur );

		}

	}

	explosion( pos, big ) {

		if ( ! this.enabled ) return;
		const a = this._at( pos );
		this._burst( { when: a.delay, dur: big ? 4.5 : 2.6, gain: ( big ? 1.0 : 0.6 ) * a.gain, freq: 1400 * Math.min( 1, 400 / a.d + 0.3 ), thump: ( big ? 0.9 : 0.5 ) * a.gain, thumpFreq: 38 } );
		// rumble and debris
		this._burst( { when: a.delay + 0.2, dur: big ? 6 : 3, gain: 0.35 * a.gain, freq: 220, thump: 0 } );

	}

	depthCharge( pos ) {

		if ( ! this.enabled ) return;
		const l = this.listener;
		// heard through the hull: close ones are deafening, and they ring the boat like a bell
		const d = Math.hypot( pos.x - l.x, pos.y - l.y, pos.z - l.z );
		const k = Math.min( 1.2, 160 / Math.max( d, 20 ) );
		this._burst( { when: d / 1500, dur: 3.5, gain: 0.8 * k, freq: 500, thump: 1.0 * k, thumpFreq: 30 } );
		if ( d < 120 ) this.groan( 0.6 * k );

	}

	gun( pos ) {

		if ( ! this.enabled ) return;
		const a = this._at( pos );
		this._burst( { when: a.delay, dur: 0.9, gain: 0.5 * a.gain, freq: 3000, thump: 0.3 * a.gain, thumpFreq: 70 } );

	}

	splash( pos, size = 1 ) {

		if ( ! this.enabled ) return;
		const a = this._at( pos );
		this._burst( { when: a.delay, dur: 1.4 * size, gain: 0.45 * a.gain * size, freq: 2400, type: 'bandpass', q: 0.5, attack: 0.03 } );

	}

	launch() {

		if ( ! this.enabled ) return;
		// the impulse air: a deep thump, then the hiss as the torpedo runs out of the tube
		this._burst( { dur: 0.7, gain: 0.6, freq: 300, thump: 0.8, thumpFreq: 45 } );
		this._burst( { when: 0.15, dur: 2.2, gain: 0.18, freq: 5200, type: 'bandpass', q: 1.5, attack: 0.2 } );

	}

	dud( pos ) {

		if ( ! this.enabled ) return;
		const a = this._at( pos );
		const c = this.ctx, t = c.currentTime + a.delay;
		for ( const f of [ 520, 1310, 2270 ] ) {

			const o = c.createOscillator();
			o.frequency.value = f;
			const g = c.createGain();
			g.gain.setValueAtTime( 0.0001, t );
			g.gain.exponentialRampToValueAtTime( 0.15 * a.gain + 0.03, t + 0.005 );
			g.gain.exponentialRampToValueAtTime( 0.0001, t + 1.6 );
			o.connect( g ).connect( this.muffle );
			o.start( t );
			o.stop( t + 1.7 );

		}

	}

	// an escort's ASDIC transmission: the "ping" a submariner dreads
	ping( strength = 0.3 ) {

		if ( ! this.enabled ) return;
		const c = this.ctx, t = c.currentTime;
		const o = c.createOscillator();
		o.frequency.value = 1450;
		const g = c.createGain();
		g.gain.setValueAtTime( 0.0001, t );
		g.gain.exponentialRampToValueAtTime( strength, t + 0.01 );
		g.gain.exponentialRampToValueAtTime( 0.0001, t + 1.3 );
		const d = c.createDelay();
		d.delayTime.value = 0.21;
		const fb = c.createGain();
		fb.gain.value = 0.35;
		o.connect( g );
		g.connect( this.master );
		g.connect( d ).connect( fb ).connect( d );
		fb.connect( this.master );
		o.start( t );
		o.stop( t + 1.4 );

	}

	groan( k = 0.4 ) {

		if ( ! this.enabled ) return;
		this._burst( { dur: 2.5, gain: 0.25 * k, freq: 160, type: 'bandpass', q: 6, attack: 0.4 } );

	}

	update( dt, { listener, underwater, wind, sea } ) {

		if ( ! this.enabled ) return;
		this.listener = listener;
		this.underwater = underwater;
		const t = this.ctx.currentTime;
		this.muffle.frequency.setTargetAtTime( underwater ? 900 : 18000, t, 0.08 );
		const L = this.loops;
		const set = ( n, v ) => L[ n ] && L[ n ].g.gain.setTargetAtTime( v * L[ n ].base, t, 0.3 );
		set( 'wind', underwater ? 0 : 0.4 + wind * 0.6 );
		set( 'sea', underwater ? 0 : 0.5 + sea * 0.5 );
		set( 'lap', underwater ? 0 : 0.5 );
		set( 'under', underwater ? 1 : 0 );

	}

}

