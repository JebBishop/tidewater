// Convoy's rules, with no rendering (unit tested in test/convoy-logic.mjs).
//
//   - Each level the submarine starts with TORPEDOES_PER_LEVEL torpedoes.
//   - A hit scores 1 point, a sinking 5 more; sinking an escort scores ESCORT_BONUS on top.
//   - Each convoy has one ammunition ship: one direct hit that explodes sets off her cargo. She is
//     gone at once, scores AMMO_BONUS on top of the sinking, and the level is won outright.
//   - Ships take 1 (small), 2 (medium) or 3 (large) hits to sink.
//   - Sinking SINKS_TO_ADVANCE ships in a level advances to the next one (fresh torpedoes, rougher
//     sea). The level is lost when the torpedoes are spent (and none is still running) or the convoy
//     gets away with fewer sinkings: the game ends. It also ends if the submarine's hull fails.

export const TORPEDOES_PER_LEVEL = 10;
export const SINKS_TO_ADVANCE = 5;
export const POINTS_HIT = 1;
export const POINTS_SINK = 5;
export const ESCORT_BONUS = 3;
export const AMMO_BONUS = 10;

export const SIZE_HITS = { small: 1, medium: 2, large: 3 };

// Ship classes: size, dimensions (m), top speed (m/s), escort or merchant, gross tons (for the log)
export const SHIP_CLASSES = {
	corvette: { label: 'Flower-class corvette', size: 'small', escort: true, length: 62, beam: 10.1, draft: 3.5, freeboard: 4.6, maxSpeed: 8.2, tons: 925 },
	cutter: { label: 'Treasury-class cutter', size: 'small', escort: true, length: 100, beam: 12.5, draft: 3.8, freeboard: 5.2, maxSpeed: 10.2, tons: 2350 },
	destroyer: { label: 'Destroyer', size: 'medium', escort: true, length: 106, beam: 11, draft: 3.9, freeboard: 5.8, maxSpeed: 15.5, tons: 1630 },
	freighter: { label: 'Liberty freighter', size: 'medium', escort: false, length: 135, beam: 17.3, draft: 8.5, freeboard: 5.5, maxSpeed: 5.7, tons: 7176 },
	bigFreighter: { label: 'C3 cargo liner', size: 'large', escort: false, length: 150, beam: 21, draft: 8.8, freeboard: 6.5, maxSpeed: 8.2, tons: 7800 },
	tanker: { label: 'T2 tanker', size: 'large', escort: false, length: 160, beam: 20.8, draft: 9.2, freeboard: 4.2, maxSpeed: 7.7, tons: 10448 },
};

export function hitsToSink( cls ) {

	return SIZE_HITS[ SHIP_CLASSES[ cls ].size ];

}

// Where along the hull a hit landed: u = 0 at the stern .. 1 at the bow.
export function hitZone( u ) {

	if ( u > 0.75 ) return 'bow';
	if ( u < 0.25 ) return 'stern';
	return 'midships';

}

export class ConvoyRules {

	constructor() {

		this.reset();

	}

	reset() {

		this.level = 1;
		this.score = 0;
		this.totalSunk = 0;
		this.totalHits = 0;
		this.totalFired = 0;
		this.gameOver = false;
		this.outcome = null; // 'sunk' (the submarine) | 'out' (torpedoes / convoy gone)
		this.log = [];
		this.startLevel();

	}

	startLevel() {

		this.torpedoes = TORPEDOES_PER_LEVEL;
		this.levelSunk = 0;
		this.levelHits = 0;
		this.levelScore = 0;
		this.levelDone = false;
		this.ammoBlown = false;

	}

	canFire() {

		return ! this.gameOver && ! this.levelDone && this.torpedoes > 0;

	}

	fire() {

		if ( ! this.canFire() ) return false;
		this.torpedoes --;
		this.totalFired ++;
		return true;

	}

	// A torpedo struck a ship (`ship.cls`, `ship.hits` before this hit). `dud`: it struck but did not
	// explode (scores the hit, does no damage). Returns { points, sunk, zone }.
	hit( ship, u, dud = false ) {

		const zone = hitZone( u );
		let points = POINTS_HIT;
		this.levelHits ++;
		this.totalHits ++;
		let sunk = false;
		if ( ! dud ) {

			ship.hits ++;
			if ( ship.ammo || ship.hits >= hitsToSink( ship.cls ) ) {

				sunk = true;
				points += POINTS_SINK + ( SHIP_CLASSES[ ship.cls ].escort ? ESCORT_BONUS : 0 ) + ( ship.ammo ? AMMO_BONUS : 0 );
				if ( ship.ammo ) this.ammoBlown = true;
				this.levelSunk ++;
				this.totalSunk ++;
				this.log.push( { level: this.level, cls: ship.cls, name: ship.name } );

			}

		}

		this.score += points;
		this.levelScore += points;
		return { points, sunk, zone };

	}

	// Would the next hit on this ship sink it?
	isFinalHit( ship ) {

		return !! ship.ammo || ship.hits + 1 >= hitsToSink( ship.cls );

	}

	get levelWon() {

		return this.ammoBlown || this.levelSunk >= SINKS_TO_ADVANCE;

	}

	// Called by the game when nothing more can happen this level: no torpedoes left and none running,
	// or the convoy escaped. Returns 'advance' or 'over'.
	endLevel() {

		this.levelDone = true;
		if ( this.levelWon ) return 'advance';
		this.gameOver = true;
		this.outcome = 'out';
		return 'over';

	}

	nextLevel() {

		this.level ++;
		this.startLevel();

	}

	submarineLost() {

		this.levelDone = true;
		this.gameOver = true;
		this.outcome = 'sunk';

	}

}
