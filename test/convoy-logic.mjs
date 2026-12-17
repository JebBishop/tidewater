// Convoy's rules (src/convoy/rules.js) and sea-state table: node test/convoy-logic.mjs
import assert from 'node:assert/strict';
import { ConvoyRules, SHIP_CLASSES, hitsToSink, hitZone, TORPEDOES_PER_LEVEL, SINKS_TO_ADVANCE, POINTS_HIT, POINTS_SINK, ESCORT_BONUS, AMMO_BONUS } from '../src/convoy/rules.js';
import { SEA_STATES } from '../src/convoy/seaState.js';

let n = 0;
const test = ( name, fn ) => {

	fn();
	n ++;
	console.log( '  ok', name );

};

const ship = ( cls ) => ( { cls, hits: 0, name: cls } );

test( 'ship sizes take 1, 2 and 3 hits', () => {

	assert.equal( hitsToSink( 'corvette' ), 1 );
	assert.equal( hitsToSink( 'cutter' ), 1 );
	assert.equal( hitsToSink( 'destroyer' ), 2 );
	assert.equal( hitsToSink( 'freighter' ), 2 );
	assert.equal( hitsToSink( 'tanker' ), 3 );
	assert.equal( hitsToSink( 'bigFreighter' ), 3 );
	for ( const c of Object.values( SHIP_CLASSES ) ) assert.ok( [ 'small', 'medium', 'large' ].includes( c.size ) );

} );

test( 'a hit scores 1, a sinking 5 more, an escort 3 on top', () => {

	const r = new ConvoyRules();
	const t = ship( 'tanker' );
	assert.equal( r.hit( t, 0.5 ).points, POINTS_HIT );
	assert.equal( r.hit( t, 0.5 ).points, POINTS_HIT );
	assert.equal( r.isFinalHit( t ), true );
	const last = r.hit( t, 0.5 );
	assert.equal( last.sunk, true );
	assert.equal( last.points, POINTS_HIT + POINTS_SINK );
	assert.equal( r.score, 3 + POINTS_SINK );
	const c = ship( 'corvette' );
	const e = r.hit( c, 0.9 );
	assert.equal( e.sunk, true );
	assert.equal( e.points, POINTS_HIT + POINTS_SINK + ESCORT_BONUS );
	assert.equal( r.levelSunk, 2 );

} );

test( 'a dud scores the hit but does no damage', () => {

	const r = new ConvoyRules();
	const c = ship( 'corvette' );
	const res = r.hit( c, 0.5, true );
	assert.equal( res.points, POINTS_HIT );
	assert.equal( res.sunk, false );
	assert.equal( c.hits, 0 );

} );

test( 'hit zones: stern, midships, bow', () => {

	assert.equal( hitZone( 0.1 ), 'stern' );
	assert.equal( hitZone( 0.5 ), 'midships' );
	assert.equal( hitZone( 0.9 ), 'bow' );

} );

test( 'ten torpedoes a level, no firing when spent', () => {

	const r = new ConvoyRules();
	assert.equal( r.torpedoes, TORPEDOES_PER_LEVEL );
	for ( let i = 0; i < TORPEDOES_PER_LEVEL; i ++ ) assert.equal( r.fire(), true );
	assert.equal( r.fire(), false );
	assert.equal( r.canFire(), false );

} );

test( `${ SINKS_TO_ADVANCE } sinkings advance with fresh torpedoes; fewer end the game`, () => {

	const r = new ConvoyRules();
	for ( let i = 0; i < 3; i ++ ) r.fire();
	for ( let i = 0; i < SINKS_TO_ADVANCE; i ++ ) r.hit( ship( 'corvette' ), 0.5 );
	assert.equal( r.levelWon, true );
	assert.equal( r.endLevel(), 'advance' );
	r.nextLevel();
	assert.equal( r.level, 2 );
	assert.equal( r.torpedoes, TORPEDOES_PER_LEVEL );
	assert.equal( r.levelSunk, 0 );
	r.hit( ship( 'corvette' ), 0.5 );
	assert.equal( r.endLevel(), 'over' );
	assert.equal( r.gameOver, true );
	assert.equal( r.outcome, 'out' );
	assert.equal( r.canFire(), false );

} );

test( 'losing the boat ends the game', () => {

	const r = new ConvoyRules();
	r.submarineLost();
	assert.equal( r.gameOver, true );
	assert.equal( r.outcome, 'sunk' );

} );

test( 'reset starts a new patrol', () => {

	const r = new ConvoyRules();
	r.hit( ship( 'corvette' ), 0.5 );
	r.submarineLost();
	r.reset();
	assert.equal( r.level, 1 );
	assert.equal( r.score, 0 );
	assert.equal( r.gameOver, false );

} );

test( 'each level is rougher, foggier and later', () => {

	for ( let i = 1; i < SEA_STATES.length; i ++ ) {

		const a = SEA_STATES[ i - 1 ], b = SEA_STATES[ i ];
		assert.ok( b.beaufort > a.beaufort );
		assert.ok( b.local > a.local );
		assert.ok( b.fogThreshold < a.fogThreshold, 'more fog cover' );
		assert.ok( b.time > a.time, 'later in the day' );
		assert.ok( b.escorts >= a.escorts );
		assert.ok( b.merchants + b.escorts >= SINKS_TO_ADVANCE, 'enough ships to advance' );

	}

	assert.ok( SEA_STATES[ 0 ].assist && ! SEA_STATES[ 2 ].assist, 'the lead marker goes away after level 2' );

} );

test( 'one direct hit on the ammunition ship sinks her and wins the level', () => {

	const r = new ConvoyRules();
	const dudAmmo = { ...ship( 'freighter' ), ammo: true };
	assert.equal( r.hit( dudAmmo, 0.5, true ).sunk, false, 'a dud does not set her off' );
	assert.equal( r.levelWon, false );
	const ammo = { ...ship( 'freighter' ), ammo: true };
	assert.equal( r.isFinalHit( ammo ), true );
	const res = r.hit( ammo, 0.9 );
	assert.equal( res.sunk, true );
	assert.equal( res.points, POINTS_HIT + POINTS_SINK + AMMO_BONUS );
	assert.equal( r.levelSunk, 1 );
	assert.equal( r.levelWon, true );
	assert.equal( r.endLevel(), 'advance' );
	r.nextLevel();
	assert.equal( r.levelWon, false, 'the next convoy has a new ammunition ship to find' );

} );

console.log( `convoy-logic: ${ n } tests passed` );
