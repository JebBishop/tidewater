import { TORPEDOES_PER_LEVEL, SINKS_TO_ADVANCE } from './rules.js';

const $ = ( id ) => document.getElementById( id );

export const KEYS = [
	[ 'Mouse · ← → ↑ ↓', 'Turn the periscope (outside view: ← → steer)' ],
	[ 'W / S', 'Raise / lower the periscope' ],
	[ 'A / D', 'Rudder left / right' ],
	[ 'Q / E', 'Slower / faster' ],
	[ 'F', 'Go deep / back to periscope depth' ],
	[ 'Space', 'Fire (1 / 2 / 3: spread size)' ],
	[ 'Z · wheel', 'Periscope power 1.5× / 6×' ],
	[ 'V', 'Next view: periscope, outside, free camera, torpedo' ],
	[ 'Free camera', 'Mouse look, W A S D fly, Q / E down / up, Shift / Ctrl fast / slow, wheel speed, O orbit a ship (Tab next), R back to the boat' ],
	[ 'C', 'Follow the last torpedo' ],
	[ 'T', 'Sonar; again for the sky view (mouse pan, wheel zoom, ← → periscope, R recentre); again to close' ],
	[ 'X', 'Time compression ×1 / ×4' ],
	[ 'P · M · H', 'Pause · sound · this help' ],
];

// The DOM HUD: level, score, sinkings, torpedoes, hull; boat status; messages; cards.
export class HUD {

	constructor() {

		this.el = $( 'hud' );
		this.msgs = $( 'hud-msgs' );
		this.card = $( 'card' );
		$( 'hud-keys' ).textContent = 'H  help    V  view    T  sonar / sky    Space  fire';
		this._torps = - 1;

	}

	show( on ) {

		this.el.hidden = ! on;

	}

	update( game ) {

		const r = game.rules, sub = game.sub;
		$( 'hud-level' ).textContent = r.level;
		$( 'hud-score' ).textContent = r.score;
		$( 'hud-sunk' ).textContent = `${ r.levelSunk } / ${ SINKS_TO_ADVANCE }`;
		if ( this._torps !== r.torpedoes ) {

			this._torps = r.torpedoes;
			let h = '';
			for ( let i = 0; i < TORPEDOES_PER_LEVEL; i ++ ) h += `<i class="${ i < r.torpedoes ? '' : 'used' }"></i>`;
			h += `<b class="${ r.torpedoes <= 2 ? 'low' : '' }">${ r.torpedoes }</b>`;
			$( 'hud-torps' ).innerHTML = h;

		}

		const hull = Math.max( 0, sub.hull );
		const bar = $( 'hud-hull' );
		bar.style.width = `${ hull * 100 }%`;
		bar.style.background = hull > 0.6 ? '#7fc98a' : hull > 0.3 ? '#e0c46a' : '#e0705a';
		const sea = game.sea;
		$( 'hud-sea' ).textContent = `${ sea.name } · Beaufort ${ sea.beaufort } · ${ game.clock() }${ game.app.timeScale > 1 ? ' · TIME ×' + game.app.timeScale : '' }${ game.paused ? ' · PAUSED' : '' }`;
		const depth = Math.round( - sub.depth );
		const head = sub.headY - game.app.cameraWaterHeight;
		const hunted = game.convoy.escorts.filter( ( e ) => e.afloat && e.ai.state !== 'screen' ).length;
		$( 'hud-status' ).textContent = [
			`DEPTH  ${ depth } m${ sub.deep ? '  (deep)' : '' }`,
			`SPEED  ${ sub.speedName }  ${ ( Math.abs( sub.speed ) * 1.944 ).toFixed( 1 ) } kn`,
			`HEAD   ${ String( Math.round( ( ( sub.heading * 180 / Math.PI ) % 360 + 360 ) % 360 ) ).padStart( 3, '0' ) }°`,
			`SCOPE  ${ head > 0 ? 'up ' + head.toFixed( 1 ) + ' m' : 'under' }`,
			`SPREAD ${ game.spread }`,
			hunted ? `!! ${ hunted } escort${ hunted > 1 ? 's' : '' } hunting` : `escorts on station`,
		].join( '\n' );
		$( 'hud-view' ).textContent = game.views.label;

	}

	message( text, kind = '', ms = 3200 ) {

		const d = document.createElement( 'div' );
		d.className = 'hud-msg ' + kind;
		d.textContent = text;
		this.msgs.appendChild( d );
		while ( this.msgs.children.length > 4 ) this.msgs.firstChild.remove();
		setTimeout( () => d.classList.add( 'fade' ), ms );
		setTimeout( () => d.remove(), ms + 700 );

	}

	// a modal card; resolves when its button is pressed
	showCard( title, html, button ) {

		$( 'card-title' ).textContent = title;
		$( 'card-body' ).innerHTML = html;
		const btn = $( 'card-btn' );
		btn.textContent = button;
		this.card.hidden = false;
		return new Promise( ( resolve ) => {

			const go = () => {

				btn.removeEventListener( 'click', go );
				this.card.hidden = true;
				resolve();

			};
			btn.addEventListener( 'click', go );

		} );

	}

	get cardOpen() {

		return ! this.card.hidden;

	}

	keysTable() {

		return '<table>' + KEYS.map( ( [ k, v ] ) => `<tr><td>${ k }</td><td>${ v }</td></tr>` ).join( '' ) + '</table>';

	}

}
