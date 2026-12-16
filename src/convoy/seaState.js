import { Vector2 } from '../engine/index.js';
import { G } from '../core/Globals.js';

// One row per level: the sea gets rougher, the fog thicker and the light later. Wind speeds are at
// 10 m (m/s): Beaufort 4 (moderate breeze) at level 1 up to 9 (strong gale).
//   local / swell: the two wave systems of the FFT spectrum; choppiness: horizontal crest sharpening
//   fogThreshold: lower = more of the sea under fog; fogDensity: extinction inside a bank (1/m)
//   time: hour of the day at the start of the level (50 N in early spring: the sun about 29 degrees up at
//   15:18, 17 at 16:18; sunset ~18:20), late enough for long light, high enough to stay out of the eyes
//   escorts / merchants: convoy size; zigzag: course change amplitude (deg); assist: lead marker shown
//   broach: chance a torpedo runs erratic in heavy seas; lookout: how sharp the escorts' eyes are
export const SEA_STATES = [
	{ name: 'Moderate breeze', beaufort: 4, local: 7.5, swell: 8, choppiness: 0.85, fogThreshold: 0.72, fogDensity: 0.0045, clouds: 0.3, time: 15.3, sunDim: 0.9, escorts: 2, merchants: 6, zigzag: 0, assist: true, broach: 0, lookout: 0.8, convoySpeed: 4.3 },
	{ name: 'Fresh breeze', beaufort: 5, local: 9.5, swell: 10, choppiness: 0.9, fogThreshold: 0.66, fogDensity: 0.0055, clouds: 0.36, time: 15.5, sunDim: 0.8, escorts: 3, merchants: 6, zigzag: 15, assist: true, broach: 0.03, lookout: 0.9, convoySpeed: 4.4 },
	{ name: 'Strong breeze', beaufort: 6, local: 12, swell: 12.5, choppiness: 0.95, fogThreshold: 0.6, fogDensity: 0.0065, clouds: 0.42, time: 15.7, sunDim: 0.65, escorts: 3, merchants: 7, zigzag: 20, assist: false, broach: 0.06, lookout: 1.0, convoySpeed: 4.5 },
	{ name: 'Near gale', beaufort: 7, local: 14.5, swell: 15, choppiness: 1.0, fogThreshold: 0.55, fogDensity: 0.0075, clouds: 0.47, time: 15.9, sunDim: 0.5, escorts: 4, merchants: 7, zigzag: 25, assist: false, broach: 0.1, lookout: 1.1, convoySpeed: 4.6 },
	{ name: 'Gale', beaufort: 8, local: 17.5, swell: 18, choppiness: 1.05, fogThreshold: 0.5, fogDensity: 0.0085, clouds: 0.52, time: 16.1, sunDim: 0.4, escorts: 4, merchants: 8, zigzag: 30, assist: false, broach: 0.14, lookout: 1.2, convoySpeed: 4.6 },
	{ name: 'Strong gale', beaufort: 9, local: 20.5, swell: 21, choppiness: 1.1, fogThreshold: 0.46, fogDensity: 0.0095, clouds: 0.56, time: 16.3, sunDim: 0.3, escorts: 5, merchants: 8, zigzag: 30, assist: false, broach: 0.18, lookout: 1.3, convoySpeed: 4.7 },
];

const WIND_DIR = 30; // degrees (the wind blows toward this compass direction, x = east, z = south)

export function applySeaState( app, s, instant = false ) {

	const fft = app.fft;
	fft.local.windSpeed = s.local;
	fft.local.windDirection = WIND_DIR;
	fft.swell.windSpeed = s.swell;
	fft.swell.windDirection = WIND_DIR - 20;
	fft.choppiness.value = s.choppiness;
	// whitecaps: the rougher sea makes more by itself (lower Jacobian)
	fft.foamBias.value = 0.58 - Math.min( 0.08, ( s.local - 7 ) * 0.006 ); // steeper seas already lower the Jacobian: keep the bias from flooding the sea with foam
	fft.updateSpectrumUniforms();
	G.windSpeed.value = s.local;
	const a = WIND_DIR * Math.PI / 180;
	G.windDir.value.set( Math.sin( a ), Math.cos( a ) );
	if ( app.fog ) {

		app.fog.threshold.value = s.fogThreshold;
		app.fog.density.value = app.qs && app.qs.has( 'noFog' ) ? 0 : s.fogDensity;
		app.fog.wind = new Vector2( Math.sin( a ), Math.cos( a ) ).multiplyScalar( s.local * 0.3 );

	}

	if ( app.clouds ) app.clouds.coverage.value = s.clouds;
	if ( app.haze ) app.haze.density.value = 1.4 + ( s.beaufort - 4 ) * 0.22;
	app.settings.timeOfDay = s.time;

}
