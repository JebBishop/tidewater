import { ConvoyApp } from './ConvoyApp.js';
import { ConvoyGame } from './ConvoyGame.js';
import { SINKS_TO_ADVANCE, TORPEDOES_PER_LEVEL } from './rules.js';

const $ = ( id ) => document.getElementById( id );
const setLoading = ( p, text ) => {

	$( 'ld-fill' ).style.width = `${ Math.round( p * 100 ) }%`;
	if ( text ) $( 'ld-status' ).textContent = text;

};

const app = new ConvoyApp();

async function boot() {

	if ( ! navigator.gpu ) throw new Error( 'This browser has no WebGPU. Try a recent Chrome, Edge or Safari.' );
	await app.init( setLoading );
	setLoading( 0.32, 'Assembling the convoy…' );
	const game = new ConvoyGame( app );
	window.__game = game;
	await app.precompile( setLoading );
	setLoading( 1, 'Ready' );
	$( 'loader' ).classList.add( 'gone' );
	setTimeout( () => $( 'loader' ).remove(), 800 );
	app.start();
	game.hud.show( true );
	await game.hud.showCard( 'Convoy',
		`<p>North Atlantic, late in the day. A convoy is steaming across your bow under its escorts: corvettes, cutters and destroyers screening freighters and tankers.</p>` +
		`<p>You have <b>${ TORPEDOES_PER_LEVEL } torpedoes</b>. Small ships sink with one hit, medium with two, large with three. A hit scores 1 point, a sinking 5 more (escorts +3). Sink <b>${ SINKS_TO_ADVANCE }</b> to break the convoy: you get ten fresh torpedoes for the next one, in rougher seas. Torpedoes run at 45 knots, so lead your target.</p>` +
		`<p>Somewhere in the middle of each convoy is an <b>ammunition ship</b>, flying a small red flag at her foremast. One hit that explodes sets off her cargo, and that convoy is broken at once.</p>` +
		`<p>Keep the periscope low and its time up short: escorts that see it, hear you on ASDIC or spot your torpedo tracks will come for you with guns and depth charges.</p>` +
		game.hud.keysTable(),
		'Take her down' );
	game.started = true;
	if ( game.audio ) game.audio.resume();
	app.input.requestLock();
	app.engine.domElement.addEventListener( 'click', () => {

		if ( ! game.hud.cardOpen ) app.input.requestLock();
		if ( game.audio ) game.audio.resume();

	} );

}

boot().catch( ( e ) => {

	console.error( e );
	$( 'loader' ).classList.add( 'error' );
	$( 'ld-status' ).textContent = 'Something went wrong: ' + e.message;

} );
