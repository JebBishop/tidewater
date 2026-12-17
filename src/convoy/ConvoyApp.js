import { Vector3, MathUtils, Mesh, Color } from '../engine/index.js';
import { GPU } from '../engine/gpu/GPU.js';
import { ShaderModule } from '../engine/gpu/Shader.js';
import { SunShadows } from '../engine/render/Shadows.js';
import { FrameUniforms } from '../engine/render/Frame.js';
import { DEPTH_FORMAT } from '../engine/render/SceneRenderer.js';

import { Engine } from '../core/Engine.js';
import { Input } from '../core/Input.js';
import { CDLOD } from '../core/CDLOD.js';
import { G } from '../core/Globals.js';
import { SceneRenderer, LAYERS } from '../core/SceneRenderer.js';

import { Atmosphere, SUN_ILLUMINANCE } from '../sky/Atmosphere.js';
import { Sky, sunDirectionFromTime } from '../sky/Sky.js';
import { SkyProClouds } from '../sky/SkyProClouds.js';
import { Environment } from '../sky/Environment.js';

import { OceanFFT } from '../ocean/OceanFFT.js';
import { WaterSurface } from '../ocean/WaterSurface.js';
import { WaterMaterial } from '../ocean/WaterMaterial.js';
import { createFoamTexture } from '../ocean/FoamTexture.js';
import { Caustics } from '../ocean/Caustics.js';
import { installUnderwaterLighting } from '../ocean/UnderwaterLighting.js';
import { RefractionPass } from '../ocean/RefractionPass.js';
import { WaterQuery } from '../ocean/WaterQuery.js';
import { SeaDetail } from '../ocean/SeaDetail.js';
import { LocalLights } from '../materials/LocalLights.js';
import { Spray } from '../fx/Spray.js';
import { MarineSnow } from '../fx/MarineSnow.js';

import { Underwater, LENS_REACH } from '../post/Underwater.js';
import { PostFX } from '../post/PostFX.js';
import { AirHaze } from '../post/AirHaze.js';
import { updateCameraVelocity } from '../post/CameraVelocity.js';

import { WakeField } from './WakeField.js';
import { FogBanks } from './FogBanks.js';
import { applySeaState, SEA_STATES } from './seaState.js';

const _up = new Vector3( 0, 1, 0 );

// The open North Atlantic: no island, a deep flat floor far below. Spray and the other shared
// systems that ask for the terrain get this stub.
const deepSea = {
	module: new ShaderModule( { name: 'terrainDeepSea', code: /* wgsl */`
fn terrainHeightAt( xz: vec2f ) -> f32 { return -400.0; }
` } ),
};

// Rendering and simulation of the open-sea scene (a trimmed App: the island, shore, village, reef
// and their systems are gone; the sky, the FFT ocean, the water material, underwater view and the
// post chain are the island game's). The game (ConvoyGame) drives the camera and the objects.
export class ConvoyApp {

	constructor() {

		this.settings = { timeOfDay: 15.3, sunAzimuth: 0, exposure: 0.55, renderScale: 1, latitude: 50, declination: 4 };
		this.qs = new URLSearchParams( location.search );
		this.timeScale = 1;

	}

	async init( onProgress = () => {} ) {

		const qs = this.qs;
		const progress = async ( p, text ) => {

			onProgress( p, text );
			await new Promise( ( r ) => requestAnimationFrame( () => setTimeout( r, 0 ) ) );

		};
		await progress( 0.02, 'Starting WebGPU…' );
		const engine = this.engine = new Engine( document.getElementById( 'app' ) );
		await engine.init();
		const renderer = engine;
		const { scene, camera } = engine;
		camera.near = 0.1;
		camera.far = 30000;
		camera.updateProjectionMatrix();
		this.scene = scene;
		this.camera = camera;
		this.input = new Input( engine.domElement );

		await progress( 0.06, 'Building the sky…' );
		this.atmosphere = new Atmosphere( renderer );
		this.sky = new Sky( this.atmosphere );
		if ( ! qs.has( 'noClouds' ) ) {

			this.clouds = new SkyProClouds( renderer, this.atmosphere );
			if ( this.clouds.ready ) await this.clouds.ready;
			this.sky.clouds = this.clouds;
			this.clouds.coverage.value = 0.62; // broken Atlantic overcast

		}

		this.shadows = this.csm = new SunShadows( { size: 2048, splits: [ 30, 200, 1200 ], lightMargin: 300, normalBias: [ 0.05, 0.2, 1.0 ], bias: 0.00002 } );
		this.shadows.layerMask = ( 1 << LAYERS.OPAQUE ) | ( 1 << LAYERS.TRANSPARENT );
		this.environment = new Environment( renderer, scene, this.sky );

		await progress( 0.16, 'Raising the swell…' );
		this.fft = new OceanFFT( renderer, {
			local: { windSpeed: 11, windDirection: 30, fetch: 300, spreadBlend: 0.8, swell: 0.1 },
			swell: { scale: 0.6, windSpeed: 12, windDirection: 10, fetch: 2000, spreadBlend: 1.0, swell: 0.9, shortWavesFade: 0.1 },
		} );
		this.foamTexture = createFoamTexture( renderer );
		this.oceanLOD = new CDLOD( { gridSize: Number( qs.get( 'G' ) || 32 ), leafSize: 8, levels: 13, minY: - 30, maxY: 30 } );
		this.surface = new WaterSurface( { fft: this.fft, cdlod: this.oceanLOD, foamTexture: this.foamTexture } );
		this.seaDetail = new SeaDetail();
		this.surface.detail = this.seaDetail;
		this.wakeField = new WakeField();
		this.surface.wake = this.wakeField;
		this.caustics = qs.has( 'noCaustics' ) ? null : new Caustics( renderer, this.fft );
		if ( this.caustics ) this.caustics.detail = this.seaDetail;

		this.underwaterLighting = installUnderwaterLighting( { fft: this.fft, caustics: this.caustics, clouds: this.clouds, surface: this.surface } );
		this.sceneRenderer = new SceneRenderer( engine.meshRenderer, scene, camera );
		this.refraction = new RefractionPass( { meshRenderer: engine.meshRenderer, scene, camera, sceneRenderer: this.sceneRenderer, scale: 0.5 } );
		this.sceneRenderer.onBeforeWater = () => this.refraction.render( G.seaLevel.value );
		if ( this.sky.background ) this.sceneRenderer.background = this.sky.background;
		this.localLights = new LocalLights();
		this.waterMaterial = new WaterMaterial( {
			surface: this.surface, sky: this.sky, sceneCopy: this.sceneRenderer.opaqueCopy, sceneDepthHalf: this.sceneRenderer.opaqueDepthHalf.texture, refraction: this.refraction,
			hullMask: this.sceneRenderer.hullMaskRT.texture, hullMaskActive: this.sceneRenderer.hullMaskActive,
		} );
		this.waterMaterial.clouds = this.clouds;
		this.ocean = new Mesh( this.oceanLOD.geometry, this.waterMaterial );
		this.ocean.frustumCulled = false;
		this.ocean.receiveShadow = true;
		this.ocean.layers.set( LAYERS.WATER );
		scene.add( this.ocean );
		this.query = new WaterQuery( renderer, this.surface );
		this.marineSnow = new MarineSnow( { fft: this.fft, query: this.query } );
		scene.add( this.marineSnow.mesh );
		this.spray = new Spray( renderer, { query: this.query, terrain: deepSea, sceneCopy: this.sceneRenderer.opaqueCopy, clouds: this.clouds } );
		scene.add( this.spray.mesh );

		await progress( 0.26, 'Rolling in the fog…' );
		this.underwater = new Underwater( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, maskTexture: this.sceneRenderer.waterMaskTexture,
			query: this.query, caustics: this.caustics, fft: this.fft,
		} );
		this.waterMaterial.cameraWaterHeightNode = this.query.cameraState().x;
		this.fog = new FogBanks();
		this.haze = new AirHaze( {
			depthTexture: this.sceneRenderer.sceneRT.depthTexture, underwater: this.underwater, atmosphere: this.atmosphere,
			sky: this.sky, clouds: this.clouds, csm: this.csm, fog: this.fog,
		} );
		this.post = new PostFX( renderer, { sceneRenderer: this.sceneRenderer, camera, underwater: this.underwater, clouds: this.clouds, sunDir: this.atmosphere.sunDir, haze: this.haze } );
		G.exposure.value = this.settings.exposure;
		if ( qs.has( 'scale' ) ) this.settings.renderScale = Number( qs.get( 'scale' ) ) || 1;
		this.setRenderScale( this.settings.renderScale );
		// North Atlantic water: greener and murkier than the island's tropical sea
		G.waterAbsorption.value.set( 0.45, 0.085, 0.075 );
		G.waterScattering.value.set( 0.02, 0.032, 0.03 );
		this.setSeaState( 0, true );
		this.cameraWaterHeight = 0;
		window.__convoy = this;

	}

	// Game objects are added after init(), then this compiles every pipeline behind the loader.
	async precompile( onProgress = () => {} ) {

		const mr = this.engine.meshRenderer;
		if ( ! this.post._built ) {

			this.post._build();
			this.post._outW = 0;

		}

		onProgress( 0.4, 'Compiling shaders…' );
		await GPU.pipelinesReady();
		mr.precompiling = true;
		const refr = this.refraction.enabled;
		this.refraction.enabled = true;
		const sr = this.sceneRenderer, hm = sr.hullMaskRT;
		if ( sr.hullMasks.length ) mr.render( sr.hullMaskScene, {
			label: 'hull mask', kind: 'color', camera: this.camera, colorViews: [ hm.texture.view() ], colorFormats: hm.formats,
			clearColors: [ [ 0, 0, 0, 0 ] ], depthView: hm.depthTexture.view(), depthFormat: DEPTH_FORMAT, clearDepth: 0, cull: false,
		} );
		try {

			for ( const hull of [ 0, 1 ] ) {

				this.waterMaterial.hullOverride = hull;
				this.frame( 1 / 60 );

			}

		} catch ( e ) {

			console.warn( 'precompile failed', e );

		}

		this.waterMaterial.hullOverride = null;
		mr.precompiling = false;
		this.refraction.enabled = refr;
		onProgress( 0.7, 'Compiling shaders…' );
		await GPU.pipelinesReady();
		await GPU.queue.onSubmittedWorkDone();
		onProgress( 0.95, 'Warming up…' );
		for ( let i = 0; i < 3; i ++ ) {

			this.frame( 1 / 60 );
			await GPU.queue.onSubmittedWorkDone();

		}

	}

	// level 0.. : wind, waves, fog, light (see seaState.js)
	setSeaState( level, instant = false ) {

		this.seaLevelIndex = level;
		this.sea = SEA_STATES[ Math.min( level, SEA_STATES.length - 1 ) ];
		applySeaState( this, this.sea, instant );

	}

	updateSun() {

		const s = this.settings;
		const dir = sunDirectionFromTime( s.timeOfDay, s.latitude, s.declination ).applyAxisAngle( _up, MathUtils.degToRad( s.sunAzimuth || 0 ) );
		this.atmosphere.sunDir.value.copy( dir );
		const night = MathUtils.smoothstep( - dir.y, 0.02, 0.18 );
		G.night.value = night;
		this.sky.starIntensity.value = night;
		const moon = new Vector3( - dir.x, Math.abs( dir.y ) * 0.8 + 0.25, - dir.z ).normalize();
		this.sky.moonDir.value.copy( moon );
		G.sunDir.value.copy( dir.y > - 0.07 ? dir : moon );

	}

	applyAtmosphereReadback() {

		const a = this.atmosphere;
		if ( ! a.sunTransmittance ) return;
		const sunTrue = a.sunDir.value;
		const T = a.sunTransmittance;
		const horizonFade = MathUtils.smoothstep( sunTrue.y, - 0.03, 0.02 );
		// the overcast dims the direct sun (the clouds' own shadow does the rest)
		const overcast = this.sea ? this.sea.sunDim : 1;
		const c = sunTrue.y > - 0.07 ? new Color( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade * overcast ) : new Color( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( c );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		G.skyIrradiance.value.setRGB( irr[ 0 ] + nightAmb * 0.6, irr[ 1 ] + nightAmb * 0.7, irr[ 2 ] + nightAmb );
		G.horizonColor.value.setRGB( a.horizon[ 0 ], a.horizon[ 1 ], a.horizon[ 2 ] );

	}

	setRenderScale( v ) {

		const scale = MathUtils.clamp( Math.round( v * 20 ) / 20, 0.5, 1 );
		this.settings.renderScale = scale;
		this.post.setScale( scale );
		if ( this.clouds ) this.clouds.resolutionScale = scale;

	}

	start() {

		this.engine.start( ( dt ) => this.frame( dt ) );

	}

	updateFPS( dt ) {

		const f = this._fps || ( this._fps = { el: document.getElementById( 'fps' ), acc: 0, n: 0 } );
		f.acc += dt;
		f.n ++;
		if ( f.acc >= 0.5 ) {

			this.fps = f.n / f.acc;
			if ( f.el ) f.el.textContent = `${ this.fps.toFixed( 0 ) } fps`;
			f.acc = 0;
			f.n = 0;

		}

	}

	frame( realDt ) {

		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		this.updateFPS( realDt );
		const paused = this.game && this.game.paused;
		const dt = paused ? 0 : realDt * this.timeScale;
		G.dt.value = dt;
		G.time.value += dt;

		// ---- game: submarine, convoy, torpedoes, cameras (sets the camera for this frame)
		if ( this.game ) this.game.update( dt, realDt );
		this.updateSun();
		this.atmosphere.update( realDt, this.camera.position.y );
		this.applyAtmosphereReadback();

		// ---- water
		this.fft.update( dt );
		this.seaDetail.update( dt );
		this.query.setCamera( this.camera.position.x, this.camera.position.z );
		if ( this.game ) this.game.queueQueries( this.query );
		this.query.update();
		if ( this.query.cpuValid ) {

			const h0 = this.query.cpu[ 0 ];
			const h = Number.isFinite( h0 ) ? h0 : this.cameraWaterHeight;
			G.cameraUnderwater.value = this.camera.position.y < h - LENS_REACH ? 1 : 0;
			G.cameraWaterHeight.value = h;
			this.cameraWaterHeight = h;

		}

		const focus = this.game ? this.game.focus : this.camera.position;
		this.wakeField.update( dt, focus.x, focus.z );
		if ( this.caustics ) this.caustics.update();
		this.marineSnow.update( this.camera, this.camera.position.y < this.cameraWaterHeight + LENS_REACH );
		this.underwaterLighting.update( this.camera );
		this.spray.update();
		if ( this.clouds ) this.clouds.update( realDt, this.camera );
		this.environment.update( realDt );
		this.fog.update( dt, this.camera );
		this.oceanLOD.update( this.camera );
		this.localLights.update( this.camera, dt );

		// ---- render
		G.exposure.value = this.settings.exposure;
		updateCameraVelocity( this.camera );
		this.post.lens.update( realDt, this.camera.position.y < this.cameraWaterHeight );
		if ( this.dryLens ) this.post.lens.wet.value = 0; // a view with no lens to wet (the sky view)
		if ( this.post.flare ) {

			this.post.flare.setDepthHeight( this.sceneRenderer.sceneRT.height );
			this.post.flare.update( this.camera, realDt, { aboveWater: this.camera.position.y > this.cameraWaterHeight - 0.02 } );

		}

		this.post.beginFrame();
		this.underwater.updateCamera( this.camera );
		this.shadows.render( this.scene, this.engine.meshRenderer, this.shadows.update( this.camera, G.sunDir.value ) );
		this.sceneRenderer.render();
		if ( this.post.flare ) this.post.flare.kernel.dispatch( 1 );
		this.post.render();
		this.post.endFrame();
		GPU.submit();
		if ( this.game ) this.game.afterFrame( realDt );
		this.input.endFrame();

	}

}
