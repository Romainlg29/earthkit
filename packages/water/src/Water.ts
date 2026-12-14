import { PLUGIN_API_VERSION, type PluginContext, type StatefulPlugin, type TerrainShadingDefinition } from '@earthkit/globe/plugin'
import { terrainElevationMeters, terrainFlatMorph, terrainWaterMask } from '@earthkit/globe/nodes'
import { type Earth } from '@earthkit/globe'
import { type SunShadowMap } from '@earthkit/globe/atmosphere'
import { Color, Vector3, type ColorRepresentation, type Object3D } from 'three'
import {
  abs,
  cameraViewMatrix,
  ceil,
  dFdx,
  dFdy,
  dot,
  exp,
  exp2,
  float,
  floor,
  Fn,
  fwidth,
  hash,
  If,
  length,
  log2,
  max,
  min,
  mix,
  normalize,
  pow,
  saturate,
  select,
  smoothstep,
  sqrt,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'

import { computeGroupMilliseconds, tracksGpuTimestamps, WATER_GPU_TIME_RESOLVE_FRAMES, type WaterGpuTimes } from './gpuTimes.js'
import { bubbleCloudAlbedo, computeWaterOptics, surfaceMeanSquareSlope, surfaceRoughness, whitecapCoverage } from './optics.js'
import {
  CAUSTIC_FADE_END_METERS,
  CAUSTIC_FADE_START_METERS,
  CAUSTIC_SPREAD_RADIANS,
  causticFocusingPerMeter,
  causticIntensityNode,
  refractedSeafloorOffsetNode,
  refractedSunDirection,
} from './waves/caustics.js'
import { peakPeriodSeconds, significantWaveHeight, type SeaStateOptions, type SwellOptions } from './waves/spectrum.js'
import { SURF_BEACH_SLOPE, SURF_HEIGHT_SHARE, SURF_MAXIMUM_PERIOD_SECONDS, SURF_MINIMUM_PERIOD_SECONDS } from './waves/surf.js'
import { WAVE_UNKNOWN_DEPTH_METERS } from './waves/depth.js'
import { WAVE_INTERACTION_GRID_SIZE, WaveInteraction, type WavePressure, type WavePressureOptions } from './waves/WaveInteraction.js'
import { WaveMesh } from './waves/WaveMesh.js'
import { WATER_INDEX_OF_REFRACTION, type WaveMeshGround, type WaveMeshShading, type WaveMeshView } from './waves/waveMeshDefinitions.js'
import { WaveBathymetry, type WaterBathymetry } from './waves/WaveBathymetry.js'
import { WaveBuoyancy, type WaveBuoyancyHull, type WaveBuoyancyOptions } from './waves/WaveBuoyancy.js'
import { WaveProbe, type WaveProbeOptions } from './waves/WaveProbe.js'
import { WaveProbePool } from './waves/WaveProbePool.js'
import { earthCenteredFromGeographic } from './waves/waveGeodesy.js'
import { WaveSurface } from './waves/WaveSurface.js'
import { type WaveSurfaceNodes } from './waves/waveSurfaceDefinitions.js'
import { WATER_PRESETS, type WaterPreset } from './presets.js'

/** The sea's settings, all optional over a preset: wind, optics, waves, swell, surf and look. Changing them updates uniforms only. */
export interface WaterSettings {
  /** The starting point: a physical sea (`'calm'`, `'breeze'`, `'open-ocean'`, `'storm'`, `'coastal'`) or `'map'`. Default: `'breeze'`. */
  preset?: WaterPreset
  /** Wind speed 10 m above the sea, m/s: the gloss (wider sun glint as it rises) and the whitecaps. */
  windSpeedMetersPerSecond?: number
  /** Chlorophyll, mg/m³: 0.03 deep blue, 0.1 to 0.3 open ocean, 1 and more green-blue coasts. */
  chlorophyllMilligramsPerCubicMeter?: number
  /** Salinity, g/kg: 35 for the ocean, 0 for fresh water. Salt water scatters a little more light, and is denser. */
  salinityPartsPerThousand?: number
  /** Draw waves near the camera: an FFT ocean shaped by the wind, the fetch and the water. Default: true but for `'map'`. */
  waves?: boolean
  /** The direction the wind blows from, degrees clockwise from north: the waves run the other way. Default: 270 (westerly). */
  windDirectionDegrees?: number
  /** How far the wind has blown over open water, km: a short fetch raises short, steep waves, a long one a swell-like sea. */
  fetchKilometers?: number
  /**
   * A swell from a distant storm, on top of the wind's sea: long, regular, long-crested waves that run whatever the local
   * wind does, so a calm day still heaves. It feeds the surf too. `periodSeconds` from 4 to 20 (default 12),
   * `directionDegrees` where it comes from, clockwise from north (default: the wind's). null for none. Default: the
   * preset's (a low swell for `'calm'` and `'open-ocean'`, none for the others).
   */
  swell?: WaterSwell | null
  /**
   * Water temperature, °C: the surface tension and density in the waves' dispersion. Its effect is small at the drawn
   * scales (capillary ripples are shorter than the smallest cascade's waves). Default: the preset's.
   */
  temperatureCelsius?: number
  /**
   * A fixed colour instead of the one the water's optics give, for a stylised sea; null for the optics. Strings and
   * numbers are sRGB, a `Color` is taken as linear (three's working space).
   */
  color?: ColorRepresentation | null
  /** A fixed roughness, 0 to 1, instead of the wind's; null for the wind's. */
  roughness?: number | null
  /**
   * The share of the sky under cloud, 0 to 1: the sun's glow through the crests, its glitter and the light under the
   * waves dim with it. The sky and the sun's own light are the atmosphere's: for a storm, lower its exposure
   * (`<Atmosphere exposure={4}>`) or give it haze (`AtmosphereParameters.fromVisibility(12_000)`). Default: the
   * preset's (0.9 for `'storm'`, 0 for the others).
   */
  cloudCover?: number
  /**
   * How much of the ground's own colour (the imagery, or the terrain style) shows through on water, 0 to 1. Default: 0,
   * the water's colour alone, as the satellite sea is a photograph of other light and weather.
   */
  imageryOpacity?: number
  /**
   * The colour the sea takes on the flat map, where the terrain is drawn unlit as a map (sRGB); null keeps the ground's
   * colour there (the imagery). Default: `color`, else the preset's colour, else `'#a0c8f0'`.
   */
  flatMapColor?: ColorRepresentation | null
  /**
   * Show the seafloor through shallow water, from the terrain's elevation below `seaLevelMeters`: needs a source that
   * holds the seafloor (Terrarium through `RasterDemSource` with `flattenBelowSeaLevel`). Default: false.
   */
  depthFromElevation?: boolean
  /** The sea's height for `depthFromElevation`, metres: match the terrain source's `seaLevelMeters`. Default: 0. */
  seaLevelMeters?: number
  /** The seafloor's colour, wherever it shows through the water (sRGB). Default: `'#c2b280'`, sand. */
  seafloorColor?: ColorRepresentation
  /**
   * Show the seafloor through the shallows near a shore where no depth is known (on the wave mesh): it slopes down from
   * the nearest shore at `seafloorSlope`, so needs no data. Default: true.
   */
  seafloorFromShore?: boolean
  /**
   * The seafloor's slope from the shore where no depth is known, metres down per metre out, from 0.002 to 0.5: the depth
   * the surf shoals and breaks over, and the seafloor `seafloorFromShore` shows. 0.03 is a sandy beach's, 0.1 a steep
   * shingle one. Default: `SURF_BEACH_SLOPE` (0.03).
   */
  seafloorSlope?: number
  /**
   * The seafloor's depth from elevation tiles, near the camera (on the wave mesh): a raster DEM source's options, as for
   * `RasterDemSource` (`{ url, encoding: 'terrarium' }` for GEBCO or Terrarium tiles, heights in metres over
   * `seaLevelMeters`). Its tiles load for the camera, apart from the terrain's (`WAVE_BATHYMETRY_MEMORY_BUDGET_BYTES` at
   * most), and give the depth the waves calm over, the surf shoals over and the seafloor shows through, where they hold
   * a depth; elsewhere `depthFromElevation` and `seafloorFromShore` stand in. Works over any terrain source, quantized
   * mesh included. null for none. Default: null.
   */
  bathymetry?: WaterBathymetry | null
  /**
   * Caustics on the seafloor seen through the shallows (on the wave mesh): the sunlight the waves focus as it refracts
   * through them, moving with the actual waves (from their curvature), blurring out with depth (gone below 20 m) and in
   * a sun shadow. 1 is the physical strength, 0 turns them off, up to 4 to exaggerate them. Default: 1.
   */
  caustics?: number
  /**
   * Seeds the waves' random phases (an integer): the same seed, sea state and wave time (`water.waveSurface.timeSeconds`)
   * draw the same sea on every device at the same quality, and the same long waves (over about 50 m, 100 m at low) at any
   * quality. Default: 1.
   */
  waveSeed?: number
  /**
   * Draw the sea near the camera as geometry moved by the waves (needs WebGPU): crests rise, troughs sink and the
   * surface leans towards the crests. Off, or on WebGL2, the waves tilt the terrain's normals only. Default: true.
   */
  waveMesh?: boolean
  /**
   * The surf's height in open water off the coast, metres: near the shore (on the wave mesh), a train of waves comes in
   * from `surfDirectionDegrees`, refracts over the shallows (its crests bend to follow the coast, wrap round headlands,
   * fan into bays), shortens and steepens and breaks with foam. 0 turns it off. Default:
   * `SURF_HEIGHT_SHARE` of the wind sea's significant wave height, combined with the swell's height.
   */
  surfHeightMeters?: number
  /**
   * The surf's period, seconds: longer, longer waves. Default: the swell's period where it stands taller than the wind's
   * share, else the wind sea's peak period, from 4 to 16 s.
   */
  surfPeriodSeconds?: number
  /**
   * The direction the surf comes from offshore, degrees clockwise from north (270: from the west), as the swell's: its
   * crests refract from there, and land facing away from it lies in its shadow. Default: the swell's direction where it
   * stands taller than the wind's share (as for the period), else the wind's.
   */
  surfDirectionDegrees?: number
}

/** What `new Water(options)` takes: the settings plus the plugin's name, quality and bathymetry. */
export interface WaterOptions extends WaterSettings {
  /** Unique on an earth, as every plugin's, and the terrain shading's name. Default: `'water'`. */
  name?: string
  /**
   * How much the sea costs, read once: `'high'` (the full simulation, mesh and shading), `'low'` for phones, `'minimal'`
   * for devices without a GPU (see `WATER_QUALITY_LEVELS`), or `'auto'`: low on a touch screen (a coarse pointer), high
   * otherwise, and minimal once the first frame shows a software renderer (`isSoftwareRenderer`). Default: `'auto'`.
   */
  quality?: WaterQuality | 'auto'
  /**
   * Lower the quality from high to low while the wave mesh is drawn (on WebGL2, where it would be) and frames take longer than
   * `WATER_SLOW_FRAME_SECONDS` on average for `WATER_SLOW_SECONDS` (after ten seconds to settle), never raising it again
   * and never to minimal (which drops the mesh); a console message says when. Default: true.
   */
  adaptiveQuality?: boolean
}

/** What the sea costs: `'high'` on desktops, `'low'` on phones, `'minimal'` without a GPU. */
export type WaterQuality = 'high' | 'low' | 'minimal'

/** What a quality level draws: see `WATER_QUALITY_LEVELS`. */
export interface WaterQualityLevel {
  /** The GPU simulation's texels a side. */
  computeGridSize: number
  /** How often the simulation steps, in frames. */
  framesPerSimulationStep: number
  /** The wave mesh's cells per ring, read once (a later level keeps the first's). */
  meshResolution: number
  /**
   * The close-up ripples, the sun's glitter and foam broken into cells, and the caustics from the two shortest cascades
   * (the shortest alone without), in shaders built from then on.
   */
  detail: boolean
  /** Draw the wave mesh near the camera (else the terrain's waves, normals only). */
  mesh: boolean
  /** The interactive waves' texels a side (boats' wakes, `createWavePressure`), on the mesh. */
  interactionGridSize: number
}

/**
 * Per quality level: the GPU simulation's texels a side and how often it steps, the mesh's cells per ring, and whether
 * the fragments draw the close-up ripples, the sun's glitter and foam broken into cells.
 */
export const WATER_QUALITY_LEVELS: Readonly<Record<WaterQuality, Readonly<WaterQualityLevel>>> = {
  high: { computeGridSize: 256, framesPerSimulationStep: 1, meshResolution: 48, detail: true, mesh: true, interactionGridSize: WAVE_INTERACTION_GRID_SIZE },
  // About a quarter of the simulation's work, steps every other frame, under half the mesh's triangles, plain shading.
  low: { computeGridSize: 128, framesPerSimulationStep: 2, meshResolution: 32, detail: false, mesh: true, interactionGridSize: WAVE_INTERACTION_GRID_SIZE / 2 },
  // A sixteenth of the simulation, every third frame, and no mesh: the terrain's sea tilted by the waves, foam and all.
  minimal: {
    computeGridSize: 64,
    framesPerSimulationStep: 3,
    meshResolution: 32,
    detail: false,
    mesh: false,
    interactionGridSize: WAVE_INTERACTION_GRID_SIZE / 4,
  },
}

/**
 * The levels `adaptiveQuality` steps through, from the costliest down. Not to `'minimal'`, which drops the wave mesh: a
 * GPU that is merely busy keeps its waves, only a software renderer (or a choice) draws the sea flat.
 */
const ADAPTIVE_QUALITY_ORDER: readonly WaterQuality[] = ['high', 'low']

/**
 * A frame slower than this on average, seconds, counts as slow for `adaptiveQuality`: under 50 frames a second. The
 * library's floor is 60 on a phone; the margin keeps a display's jitter and an odd slow frame from counting.
 */
export const WATER_SLOW_FRAME_SECONDS = 1 / 50
/** How long frames must stay slow before `adaptiveQuality` lowers the quality, seconds. */
export const WATER_SLOW_SECONDS = 5
/** Seconds after a start or a change of quality that `adaptiveQuality` does not judge: shaders compile, tiles stream. */
const ADAPTIVE_SETTLE_SECONDS = 10

/**
 * Whether the renderer draws in software, on the CPU (SwiftShader, llvmpipe, Microsoft's Basic Render Driver, a
 * WebGPU fallback adapter): a device without a usable GPU, where only the `'minimal'` sea keeps a frame rate. False
 * when it cannot tell.
 *
 * @example
 * ```ts
 * import { isSoftwareRenderer } from '@earthkit/water'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 * const quality = isSoftwareRenderer(renderer) ? 'minimal' : 'high'
 * ```
 */
export const isSoftwareRenderer = (renderer: WebGPURenderer): boolean => {
  const backend = renderer.backend as
    | { device?: { adapterInfo?: { isFallbackAdapter?: boolean; vendor?: string; architecture?: string; description?: string } }; gl?: WebGL2RenderingContext }
    | undefined
  const info = backend?.device?.adapterInfo

  if (info !== undefined) {
    if (info.isFallbackAdapter === true) return true

    return SOFTWARE_RENDERER.test(`${info.vendor ?? ''} ${info.architecture ?? ''} ${info.description ?? ''}`)
  }

  const gl = backend?.gl

  if (gl === undefined) return false

  const extension = gl.getExtension('WEBGL_debug_renderer_info')
  const name: unknown = gl.getParameter(extension === null ? gl.RENDERER : extension.UNMASKED_RENDERER_WEBGL)

  return typeof name === 'string' && SOFTWARE_RENDERER.test(name)
}

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/i

/**
 * `'low'` on a touch screen (a coarse pointer, as phones and tablets have), `'high'` otherwise or without a window.
 *
 * @example
 * ```ts
 * import { detectWaterQuality, Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'breeze', quality: detectWaterQuality() })
 * ```
 */
export const detectWaterQuality = (): WaterQuality => {
  const query = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia

  return typeof query === 'function' && query('(pointer: coarse)').matches ? 'low' : 'high'
}

/** A swell, as `WaterSettings.swell` takes it. */
export interface WaterSwell {
  /** Its significant wave height, metres, from 0 to 15. */
  heightMeters: number
  /** Its peak period, seconds, from 4 to 20. Default: 12. */
  periodSeconds?: number
  /** The direction it comes from, degrees clockwise from north. Default: the wind's. */
  directionDegrees?: number
}

/** The default period of a swell, seconds. */
export const DEFAULT_SWELL_PERIOD_SECONDS = 12

/**
 * The switches of the sea's parts, each on while something claims it (`<WaterWaves>`, `<WaterWaveMesh>`, `<WaterSeafloor>`
 * in React): `waves`, `waveMesh`, `seafloorFromShore` and `depthFromElevation` of `WaterSettings`.
 */
export type WaterFeature = 'waves' | 'waveMesh' | 'seafloorFromShore' | 'depthFromElevation'

/** What `water.getState()` returns, and `useWater` selects from: the resolved settings and the quality drawn. */
export interface WaterSnapshot extends WaterState {
  /** The quality level it draws at now (`'auto'` resolved, lowered by `adaptiveQuality`). */
  readonly quality: WaterQuality
}

/** The settings resolved over the preset, as `water.inspect()` reports them. */
export interface WaterState {
  readonly preset: WaterPreset
  readonly windSpeedMetersPerSecond: number
  readonly chlorophyllMilligramsPerCubicMeter: number
  readonly salinityPartsPerThousand: number
  readonly waves: boolean
  readonly windDirectionDegrees: number
  readonly fetchKilometers: number
  /** The swell, every field resolved, or null for none. */
  readonly swell: SwellOptions | null
  readonly temperatureCelsius: number
  /** Significant wave height of the sea state, the swell included (the mean of the highest third of the waves), metres. */
  readonly significantWaveHeightMeters: number
  /** The water's colour as a diffuse albedo in linear RGB: the fixed `color` or the optics'. */
  readonly albedo: readonly [number, number, number]
  /** The roughness drawn far from the camera, where no wave is drawn: the fixed `roughness` or the wind's. */
  readonly roughness: number
  /** The share of the sea white with whitecaps. */
  readonly whitecapCoverage: number
  /** The share of the sky under cloud, 0 to 1. */
  readonly cloudCover: number
  /** Downwelling light lost per metre of depth, per band (red, green, blue). */
  readonly diffuseAttenuationPerMeter: readonly [number, number, number]
  /** The share of sunlight a crest lit from behind sends on to the eye, per band (`WaterOptics.crestTransmittance`); 0 for a fixed `color`. */
  readonly crestTransmittance: readonly [number, number, number]
  readonly imageryOpacity: number
  readonly depthFromElevation: boolean
  readonly seafloorFromShore: boolean
  readonly seafloorSlope: number
  /** The caustics' strength, 0 (none) to 4; 1 is physical. */
  readonly caustics: number
  /** The bathymetry's tiles' URL (or TileJSON URL), or null for none. */
  readonly bathymetryUrl: string | null
  readonly waveSeed: number
  readonly waveMesh: boolean
  /** The surf's height off the coast, metres (0 without waves), and its period, seconds. */
  readonly surfHeightMeters: number
  readonly surfPeriodSeconds: number
  /** The direction the surf comes from, degrees clockwise from north. */
  readonly surfDirectionDegrees: number
}

const DEFAULT_FLAT_MAP_COLOR = '#a0c8f0'
const DEFAULT_SEAFLOOR_COLOR = '#c2b280'
/** Albedo of whitecap foam (Koepke 1984: about 0.22 effective, up to 0.55 for fresh foam). */
const FOAM_ALBEDO = 0.4
/** The most of the water's colour a dense bubble cloud under a breaking crest takes over: the water above it still shows. */
const BUBBLE_CLOUD_OPACITY = 0.5
/** Light crossing the surface twice, down to the seafloor and back up, keeps about half. */
const SURFACE_TRANSMITTANCE = 0.5
/** How much of the surf zone's colour is the sand its breaking waves stir up. */
const SURF_ZONE_TURBIDITY = 0.3
/** Suspended sand against the seafloor's albedo (which `SURFACE_TRANSMITTANCE` halved): brighter, nearer the surface. */
const SURF_ZONE_SEDIMENT_BRIGHTNESS = 1.4
/** Below this share of its light the seafloor no longer shows through the water: no refraction or caustics past it. */
const SEAFLOOR_VISIBLE_SHARE = 0.002
/** The share of the light on the seafloor coming straight from the sun without an atmosphere to say (a clear day's). */
const DIRECT_SUN_SHARE_WITHOUT_SKY = 0.8

/**
 * A physically based sea for the terrain, as a plugin: install it with
 * `earth.addPlugin(water)` or `<Water>` from `@earthkit/water/react`, whose `useWater` reads its state. It shades wherever `terrainWaterMask` says the
 * terrain is water, over the imagery and any terrain style:
 *
 * - The colour comes from the water's optics: absorption and scattering of seawater, phytoplankton (chlorophyll) and
 *   dissolved matter, so clear ocean is deep blue and productive coasts green-blue. Shallow water shows the seafloor.
 * - The gloss comes from the wind (Cox & Munk), so under `<Atmosphere>` the sea mirrors the sky with Fresnel and the
 *   sun's glint widens as the wind rises; whitecaps pale a windy sea.
 * - Near the camera, waves from a JONSWAP spectrum (wind, fetch, temperature, salinity) simulated by FFT tilt the
 *   surface, and the roughness hands their slopes over to the wind's gloss farther off.
 * - On the flat map the sea takes a map colour, as the terrain is drawn unlit there.
 *
 * Changing the settings (`setSettings`) updates uniforms only: no shader rebuild, no tile reload.
 *
 * @example
 * ```ts
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true })
 * earth.addPlugin(water)
 * water.setSettings({ ...water.settings, windSpeedMetersPerSecond: 15 })
 * ```
 */
export class Water implements StatefulPlugin<WaterSnapshot> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: WaterSettings
  protected stateValue!: WaterState
  protected snapshot!: WaterSnapshot
  protected readonly stateListeners = new Set<(state: WaterSnapshot) => void>()
  /** The features a part switched, over what the settings say: `setSettings` keeps them. */
  protected readonly featureOverrides: Partial<Record<WaterFeature, boolean>> = {}
  protected earth: Earth | null = null
  /** The sun shadow map the mesh's material was built with (`undefined` until it is built), to build it again for a new atmosphere. */
  protected builtSunShadowMap: SunShadowMap | null | undefined = undefined
  /** The seafloor from elevation tiles (`bathymetry`), or null. */
  protected bathymetry: WaveBathymetry | null = null
  protected bathymetryKey = ''
  protected bathymetryCreateWorker: WaterBathymetry['createWorker']
  protected addObject: ((object: Object3D) => () => void) | null = null
  protected removeBathymetryObject: (() => void) | null = null

  protected readonly albedo = uniform(new Color())
  protected readonly roughness = uniform(0)
  protected readonly whitecaps = uniform(0)
  protected readonly imageryOpacity = uniform(0)
  protected readonly flatMapColor = uniform(new Color())
  /** 1 to show `flatMapColor` on the flat map, 0 to keep the ground's colour there. */
  protected readonly flatMapColorWeight = uniform(1)
  protected readonly depthWeight = uniform(0)
  protected readonly seaLevelMeters = uniform(0)
  protected readonly seafloorAlbedo = uniform(new Color())
  /** The deepest the seafloor shows through the water, metres: where its light falls under `SEAFLOOR_VISIBLE_SHARE`. */
  protected readonly seafloorVisibleDepthMeters = uniform(0)
  /** The caustics' strength (`caustics`): 1 physical, 0 none. */
  protected readonly causticStrength = uniform(1)
  /** Towards the sun from under a flat sea, in the wave plane's frame (`refractedSunDirection`). */
  protected readonly sunUnderWater = uniform(new Vector3(0, 0, 1))
  /** How strongly the waves focus sunlight per metre of depth (`causticFocusingPerMeter`). */
  protected readonly causticFocusing = uniform(causticFocusingPerMeter({ x: 0, y: 0, z: 1 }))
  /** The share of the light on the seafloor that comes straight from the sun (the rest is the sky's): what caustics focus. */
  protected readonly directSunShare = uniform(DIRECT_SUN_SHARE_WITHOUT_SKY)
  /** 0 for a fixed `color`, which draws the sea as given. */
  protected readonly surfZoneWeight = uniform(1)
  protected readonly diffuseAttenuation = uniform(new Vector3())
  /** The colour of sunlight scattered back out of the water after a metre through it: the faint glow of faces turned to the camera. */
  protected readonly scatterColor = uniform(new Color())
  /** The colour of sunlight through a crest lit from behind: its turquoise. */
  protected readonly crestColor = uniform(new Color())
  /** The colour of the bubble cloud under a breaking crest, seen through the water above it (`bubbleCloudAlbedo`). */
  protected readonly bubbleColor = uniform(new Color())
  /** Towards the sun, in the wave plane's frame (x east, y north, z up). */
  protected readonly sunInPlane = uniform(new Vector3(0, 0, 1))
  /** The wave plane's frame in ECEF, kilometres for its origin (at sea level), for the sun shadows (`earth.sunShadows`) on the mesh. */
  protected readonly planeOriginKilometers = uniform(new Vector3())
  protected readonly planeEast = uniform(new Vector3(1, 0, 0))
  protected readonly planeNorth = uniform(new Vector3(0, 1, 0))
  /** Towards the sun, unit, in ECEF axes. */
  protected readonly sunDirection = uniform(new Vector3(0, 0, 1))
  /** The waves' clock for the glitter's flashes, seconds, wrapped every `GLITTER_PERIOD_SECONDS`. */
  protected readonly glitterTime = uniform(0)
  /** The sunlight reaching the sea under the camera, through the atmosphere, in the scene's units; 0 without one. */
  protected readonly sunIlluminance = uniform(new Vector3())
  /** The share of the sun the clouds let through (`1 - cloudCover`), scaling `sunIlluminance`. */
  protected sunThroughClouds = 1
  /** 1 when `roughness` is fixed: the drawn waves then do not change it. */
  protected readonly fixedRoughnessWeight = uniform(0)
  /** The surface's whole slope variance from the wind (Cox & Munk): drawn waves carry part of it, roughness the rest. */
  protected readonly meanSquareSlope = uniform(0)
  /** The sea near the camera as geometry moved by the waves (GPU path only). */
  readonly waveMesh: WaveMesh
  /** The waves pressures make on the mesh (boats' wakes): see `createWavePressure`. */
  readonly waveInteraction: WaveInteraction
  /** The waves, simulated on the GPU under WebGPU (with foam on the breaking crests), else on the CPU, and laid under the camera. */
  readonly waveSurface: WaveSurface
  protected qualityValue: WaterQuality
  /** `quality: 'auto'`: the first frame may still find a software renderer. */
  protected readonly autoQuality: boolean
  protected adaptiveQuality: boolean
  /** Whether the waves simulated last frame: on WebGL2, what `adaptiveQuality` judges. */
  protected wavesAnimated = false
  /** Whether the quality level draws the wave mesh. */
  protected meshAllowed = true
  /** Seconds since the last change of quality, and the slow seconds counted since. */
  protected secondsSinceQualityChange = 0
  protected slowSeconds = 0
  protected averageFrameSeconds = 0
  protected checkedRenderer = false

  protected readonly probes = new Set<WaveProbe>()
  /** The probes' shared buffers: one dispatch and one read-back a frame for all of them. */
  protected probePoolValue: WaveProbePool | null = null
  protected readonly buoyancies = new Set<WaveBuoyancy>()
  protected readonly gpuTimesValue: WaterGpuTimes = {
    waveFieldMilliseconds: null,
    depthCacheMilliseconds: null,
    surfRefractionMilliseconds: null,
    probesMilliseconds: null,
    interactionMilliseconds: null,
  }

  protected framesSinceGpuTimes = 0
  protected gpuTimesPending = false

  constructor({ name = 'water', quality = 'auto', adaptiveQuality = true, ...settings }: WaterOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Water: give it a non-empty `name`, or leave it out for "water".')

    if (quality !== 'auto' && !Object.hasOwn(WATER_QUALITY_LEVELS, quality)) {
      throw new Error(`Water: quality must be 'auto', 'high', 'low' or 'minimal', got ${String(quality)}.`)
    }

    this.name = name
    this.autoQuality = quality === 'auto'
    this.adaptiveQuality = adaptiveQuality
    this.qualityValue = quality === 'auto' ? detectWaterQuality() : quality
    const level = WATER_QUALITY_LEVELS[this.qualityValue]

    this.meshAllowed = level.mesh
    this.waveSurface = new WaveSurface({ computeGridSize: level.computeGridSize, framesPerSimulationStep: level.framesPerSimulationStep, detail: level.detail })
    this.settingsValue = {}
    this.waveInteraction = new WaveInteraction(this.waveSurface, level.interactionGridSize)
    this.waveMesh = new WaveMesh(this.waveSurface, (waves, ground, view) => this.meshShading(waves, ground, view), {
      resolution: level.meshResolution,
      interaction: this.waveInteraction,
    })
    this.setSettings(settings)
  }

  /**
   * The quality level it draws at: `WaterOptions.quality` with `'auto'` resolved, lowered by `adaptiveQuality` while
   * frames run slow.
   */
  get quality(): WaterQuality {
    return this.qualityValue
  }

  /**
   * Draws at another quality level from now on, everything at once: the simulation's size and pace, the mesh and its
   * resolution, the close-up detail. A level picked here stays: it turns `adaptiveQuality` off.
   */
  setQuality(quality: WaterQuality): void {
    if (!Object.hasOwn(WATER_QUALITY_LEVELS, quality)) throw new Error(`Water: quality must be 'high', 'low' or 'minimal', got ${String(quality)}.`)

    this.adaptiveQuality = false
    this.applyQuality(quality)
  }

  /** Switches to a quality level (for `setQuality` and `adaptiveQuality`). */
  protected applyQuality(quality: WaterQuality): void {
    const level = WATER_QUALITY_LEVELS[quality]

    this.qualityValue = quality
    this.meshAllowed = level.mesh
    this.waveSurface.setLevel(level)
    this.waveMesh?.setResolution(level.meshResolution)
    this.waveInteraction?.setGridSize(level.interactionGridSize)
    this.secondsSinceQualityChange = 0
    this.slowSeconds = 0
    this.commitState()
  }

  /**
   * Watches the frame time for `adaptiveQuality`, and on the first frame looks for a software renderer for `'auto'`:
   * lowers the quality a level when frames stay slow, saying so on the console.
   */
  protected adaptQuality(deltaSeconds: number, renderer: WebGPURenderer | undefined, costlyPartDrawn = this.waveMesh.mesh.visible): void {
    if (!this.checkedRenderer && renderer !== undefined) {
      this.checkedRenderer = true
      if (this.autoQuality && this.qualityValue !== 'minimal' && isSoftwareRenderer(renderer)) {
        this.applyQuality('minimal')
        console.info("Water: the renderer draws in software (no GPU), so the sea draws at quality 'minimal'. Pass quality: 'high' or 'low' to choose.")

        return
      }
    }

    // A frame after a pause (a hidden tab, a demand frame loop) says nothing about the frame rate.
    if (!this.adaptiveQuality || !(deltaSeconds > 0) || deltaSeconds > 0.5) return

    // Judged only while the sea's costly part draws: slow frames over land or from high up are not the sea's.
    if (!costlyPartDrawn) {
      this.slowSeconds = 0

      return
    }

    this.secondsSinceQualityChange += deltaSeconds
    if (this.secondsSinceQualityChange < ADAPTIVE_SETTLE_SECONDS) {
      this.averageFrameSeconds = deltaSeconds

      return
    }

    // About half a second's memory.
    this.averageFrameSeconds += (deltaSeconds - this.averageFrameSeconds) * Math.min(1, deltaSeconds / 0.5)
    this.slowSeconds = this.averageFrameSeconds > WATER_SLOW_FRAME_SECONDS ? this.slowSeconds + deltaSeconds : 0
    if (this.slowSeconds < WATER_SLOW_SECONDS) return

    const step = ADAPTIVE_QUALITY_ORDER.indexOf(this.qualityValue)
    const lower = step < 0 ? undefined : ADAPTIVE_QUALITY_ORDER[step + 1]

    if (lower === undefined) {
      this.slowSeconds = 0

      return
    }

    const milliseconds = Math.round(this.averageFrameSeconds * 1000)

    this.applyQuality(lower)
    console.info(`Water: frames took ${milliseconds} ms, so the sea now draws at quality '${lower}'. Pass adaptiveQuality: false to keep the quality given.`)
  }

  /** The settings as given (what the preset does not set), as passed to the constructor or `setSettings`. */
  get settings(): Readonly<WaterSettings> {
    return this.settingsValue
  }

  /** The settings resolved over the preset. */
  get state(): WaterState {
    return this.stateValue
  }

  /** The resolved settings and the quality drawn: a new object on each change, so it can be compared by identity. */
  getState = (): WaterSnapshot => this.snapshot

  /** Calls `listener` with the new state after each change (`setSettings`, `setFeature`, a change of quality); returns the function that stops it. */
  subscribe = (listener: (state: WaterSnapshot) => void): (() => void) => {
    this.stateListeners.add(listener)

    return () => void this.stateListeners.delete(listener)
  }

  /**
   * Turns one of the sea's parts on or off over what the settings say, until `null` gives it back to them: what
   * `<WaterWaves>`, `<WaterWaveMesh>` and `<WaterSeafloor>` do while mounted. `setSettings` keeps it.
   *
   * @example
   * ```ts
   * import { Water } from '@earthkit/water'
   *
   * const water = new Water({ preset: 'breeze' })
   * water.setFeature('waves', true)
   * ```
   */
  setFeature(feature: WaterFeature, enabled: boolean | null): void {
    const previous = this.featureOverrides[feature]

    if (enabled === null) delete this.featureOverrides[feature]
    else this.featureOverrides[feature] = enabled

    try {
      this.setSettings(this.settingsValue)
    } catch (error) {
      if (previous === undefined) delete this.featureOverrides[feature]
      else this.featureOverrides[feature] = previous

      throw error
    }
  }

  /** Builds the state others read from the resolved settings and the quality, and tells them. */
  protected commitState(): void {
    this.snapshot = { ...this.stateValue, quality: this.qualityValue }
    for (const listener of this.stateListeners) listener(this.snapshot)
  }

  /**
   * Replaces the settings: those left out fall back to the preset's. To change one, spread the current ones:
   * `water.setSettings({ ...water.settings, windSpeedMetersPerSecond: 12 })`. Throws, stating the fix, on a value out
   * of range (nothing changes then). Updates uniforms only.
   */
  setSettings(settings: WaterSettings): void {
    const state = resolveState({ ...settings, ...this.featureOverrides })

    this.setBathymetry(settings.bathymetry ?? null)
    this.settingsValue = { ...settings }
    this.stateValue = state

    this.albedo.value.setRGB(...state.albedo)
    this.roughness.value = state.roughness
    this.whitecaps.value = state.whitecapCoverage
    this.waveSurface.setWhitecapCoverage(state.whitecapCoverage)
    this.imageryOpacity.value = state.imageryOpacity
    const preset = WATER_PRESETS[state.preset]
    const fixedColor = settings.color === undefined ? preset.color : settings.color
    const flatMapColor = settings.flatMapColor === undefined ? (fixedColor ?? DEFAULT_FLAT_MAP_COLOR) : settings.flatMapColor

    this.flatMapColorWeight.value = flatMapColor === null ? 0 : 1
    if (flatMapColor !== null) this.flatMapColor.value.set(flatMapColor)

    this.depthWeight.value = state.depthFromElevation ? 1 : 0
    this.seaLevelMeters.value = settings.seaLevelMeters ?? 0
    this.seafloorAlbedo.value.set(settings.seafloorColor ?? DEFAULT_SEAFLOOR_COLOR).multiplyScalar(SURFACE_TRANSMITTANCE)
    this.surfZoneWeight.value = fixedColor === null ? 1 : 0
    this.diffuseAttenuation.value.set(...state.diffuseAttenuationPerMeter)
    const [red, green, blue] = state.diffuseAttenuationPerMeter

    // The light down to the seafloor and back: exp(-2 K z), the band that reaches farthest.
    this.seafloorVisibleDepthMeters.value = Math.log(1 / SEAFLOOR_VISIBLE_SHARE) / (2 * Math.max(Math.min(red, green, blue), 1e-3))
    this.causticStrength.value = state.caustics
    this.scatterColor.value.setRGB(state.albedo[0] * Math.exp(-red), state.albedo[1] * Math.exp(-green), state.albedo[2] * Math.exp(-blue))
    this.crestColor.value.setRGB(...state.crestTransmittance)
    this.bubbleColor.value.setRGB(...bubbleCloudAlbedo(state.diffuseAttenuationPerMeter))
    const fixedRoughness = settings.roughness === undefined ? preset.roughness : settings.roughness

    this.fixedRoughnessWeight.value = fixedRoughness === null ? 0 : 1
    this.meanSquareSlope.value = surfaceMeanSquareSlope(state.windSpeedMetersPerSecond)
    this.waveSurface.setSurfaceMeanSquareSlope(this.meanSquareSlope.value)
    this.waveSurface.weight.value = state.waves ? 1 : 0
    this.waveMesh.depthWeight.value = state.depthFromElevation ? 1 : 0
    this.waveMesh.seafloorFromShore.value = state.seafloorFromShore ? 1 : 0
    this.waveMesh.seafloorSlope.value = state.seafloorSlope
    this.waveMesh.significantWaveHeightMeters.value = state.significantWaveHeightMeters
    this.waveMesh.setSurf(state.surfHeightMeters, state.surfPeriodSeconds, state.surfDirectionDegrees)
    this.waveSurface.seaLevelMeters = settings.seaLevelMeters ?? 0
    this.waveSurface.setSeed(state.waveSeed)
    this.sunThroughClouds = 1 - state.cloudCover
    this.waveSurface.setWind(state.windSpeedMetersPerSecond, state.windDirectionDegrees)
    if (state.waves) this.waveSurface.setSeaState(seaStateOf(state))

    this.earth?.requestFrame()
    this.commitState()
  }

  /** Builds the bathymetry's terrain for these options, if they changed (throws, stating the fix, on bad ones). */
  protected setBathymetry(options: WaterBathymetry | null): void {
    // A worker factory has no JSON: compared by reference.
    const key = options === null ? '' : JSON.stringify(options)

    if (key === this.bathymetryKey && options?.createWorker === this.bathymetryCreateWorker) return

    const bathymetry = options === null ? null : new WaveBathymetry(options)

    this.removeBathymetryObject?.()
    this.removeBathymetryObject = null
    this.bathymetry?.dispose()
    this.bathymetry = bathymetry
    this.bathymetryKey = key
    this.bathymetryCreateWorker = options?.createWorker
    if (bathymetry !== null && this.addObject !== null) this.removeBathymetryObject = this.addObject(bathymetry.object)
  }

  install(context: PluginContext): void {
    const { earth } = context

    this.earth = earth
    this.addObject = object => context.addObject(object)
    if (this.bathymetry !== null) this.removeBathymetryObject = context.addObject(this.bathymetry.object)

    context.registerTerrainShading(this.createShading())
    context.addObject(this.waveMesh.mesh)
    // The sea's shaders compile in the background: the earth counts them as loading, and draws again once each is ready.
    const hooks = this.waveSurface.compilationHooks

    hooks.onStart = compiled => context.trackLoading(compiled)
    hooks.onReady = () => earth.requestFrame()
    // Animates only while waves can show: not on the flat map, not from high above (the frames stop there too).
    context.onUpdate(({ deltaSeconds, camera, morph, renderer }) => {
      // The sea's costly part: the mesh, or on WebGL2 (no mesh) the CPU's simulation where the mesh would show (not while
      // the GPU's compiles: those frames say nothing of its cost).
      this.adaptQuality(
        deltaSeconds,
        renderer,
        this.waveMesh.mesh.visible ||
          (this.wavesAnimated && this.waveSurface.compute === null && !this.waveSurface.computeCompiling && this.waveMesh.cameraNearSurface),
      )
      this.followSun(earth)
      this.followSunShadowMap(earth)
      // The gloss follows a new wind on the flat map too, where the waves do not update.
      this.waveSurface.followSeaState()
      const animating = this.stateValue.waves && morph < 1 && this.waveSurface.update(deltaSeconds, camera, earth, renderer)

      this.followPlane()
      this.wavesAnimated = animating
      this.glitterTime.value = this.waveSurface.timeSeconds % GLITTER_PERIOD_SECONDS
      // The mesh only on the globe: on the way to the flat map the terrain bends away from its plane.
      const meshWanted = animating && this.stateValue.waveMesh && this.meshAllowed && morph === 0

      // The bathymetry's tiles load only while the mesh, which alone reads them, may show (never on WebGL2).
      if (meshWanted && this.waveMesh.cameraNearSurface && this.waveSurface.compute !== null && renderer !== undefined) {
        this.bathymetry?.update(camera, renderer)
      }

      this.waveMesh.update(meshWanted, { renderer, terrain: earth.terrain, earth, bathymetry: this.bathymetry, camera })
      // While the mesh may draw, even with none of its blocks in view this frame: a look at the sky keeps the wakes.
      this.waveInteraction.update(deltaSeconds, renderer, this.waveMesh.cameraNearSurface && this.waveSurface.compute !== null, this.waveMesh.centre.value)
      this.probePoolValue?.update(renderer)
      for (const buoyancy of this.buoyancies) buoyancy.update(deltaSeconds)

      if (renderer !== undefined) this.measureGpuTimes(renderer)

      return animating
    })
    context.onDispose(() => {
      if (this.earth === earth) this.earth = null

      hooks.onStart = null
      hooks.onReady = null
      this.addObject = null
      this.removeBathymetryObject = null
    })
  }

  /**
   * The sea's GPU time per pass, milliseconds, as last measured (read every `WATER_GPU_TIME_RESOLVE_FRAMES` frames). All
   * null unless the renderer was created with `trackTimestamp: true` on a device with timestamp queries.
   */
  get gpuTimes(): Readonly<WaterGpuTimes> {
    return this.gpuTimesValue
  }

  /** Reads the compute passes' GPU times back now and then, when the renderer records them. */
  protected measureGpuTimes(renderer: WebGPURenderer): void {
    // Asking three without timestamp tracking logs a warning, so only ask when it records them.
    if (!tracksGpuTimestamps(renderer) || this.gpuTimesPending || ++this.framesSinceGpuTimes < WATER_GPU_TIME_RESOLVE_FRAMES) return

    this.framesSinceGpuTimes = 0
    this.gpuTimesPending = true
    renderer
      .resolveTimestampsAsync('compute')
      .then(() => {
        const times = this.gpuTimesValue
        const field = this.waveSurface.compute

        if (field !== null) times.waveFieldMilliseconds = computeGroupMilliseconds(renderer, field.computeNodes) ?? times.waveFieldMilliseconds

        times.depthCacheMilliseconds = computeGroupMilliseconds(renderer, this.waveMesh.ground.computeNodes) ?? times.depthCacheMilliseconds
        times.surfRefractionMilliseconds = computeGroupMilliseconds(renderer, this.waveMesh.refraction.computeNodes) ?? times.surfRefractionMilliseconds
        const interaction = this.waveInteraction.computeNodes

        if (interaction.length > 0) times.interactionMilliseconds = computeGroupMilliseconds(renderer, interaction) ?? times.interactionMilliseconds

        const probes = this.probePoolValue?.computeNode ?? null

        if (probes !== null) times.probesMilliseconds = computeGroupMilliseconds(renderer, probes) ?? times.probesMilliseconds
      })
      .catch(() => {})
      .finally(() => {
        this.gpuTimesPending = false
      })
  }

  /**
   * Samples the sea's height and normal at a few points, to float a boat on the waves: set its points with
   * `probe.setPoints([[longitudeDegrees, latitudeDegrees]])` and read `probe.samples` each frame (they lag a frame or
   * two). It reads what the wave mesh draws; `probe.dispose()` stops it.
   */
  createProbe(options?: WaveProbeOptions): WaveProbe {
    this.probePoolValue ??= new WaveProbePool(this.waveSurface, this.waveMesh)
    const probe = new WaveProbe(this.waveSurface, this.waveMesh, { ...options, onDispose: disposed => this.probes.delete(disposed), pool: this.probePoolValue })

    this.probes.add(probe)

    return probe
  }

  /**
   * Floats a hull on the waves: four probes at its corners give its height, pitch and roll, updated every frame (read
   * `buoyancy.state`). `buoyancy.setHull` moves or turns it; `buoyancy.dispose()` stops it.
   */
  createBuoyancy(hull: WaveBuoyancyHull, options?: WaveBuoyancyOptions): WaveBuoyancy {
    const buoyancy = new WaveBuoyancy(this.createProbe({ capacity: 4 }), hull, options, disposed => this.buoyancies.delete(disposed))

    this.buoyancies.add(buoyancy)

    return buoyancy
  }

  /**
   * A pressure on the water that makes waves as it moves (a hull's wake, its Kelvin pattern from deep water's dispersion),
   * drawn on the wave mesh and felt by probes and buoyancy: place and move it with `pressure.setPose(...)` every frame,
   * `pressure.dispose()` to lift it. Its waves show only where the mesh does (WebGPU, below 1.5 km).
   */
  createWavePressure(options: WavePressureOptions): WavePressure {
    return this.waveInteraction.createPressure(options)
  }

  inspect(): WaterState {
    return this.stateValue
  }

  /**
   * The sea's roughness at the fragment: what the drawn waves leave of the wind's slope variance (Cox & Munk), as GGX
   * roughness, roughened by the whitecaps. Near the camera the waves carry the slopes and the surface sharpens; far off
   * no wave is drawn and the roughness is the wind's whole. A fixed roughness stays as given.
   */
  protected waterRoughness(resolvedMeanSquareSlope: Node<'float'>, foam: Node<'float'>): Node<'float'> {
    const residual = pow(max(this.meanSquareSlope.sub(resolvedMeanSquareSlope), 1e-4), 0.25)
    const withFoam = residual.add(float(1).sub(residual).mul(foam))

    return mix(withFoam, this.roughness, this.fixedRoughnessWeight) as unknown as Node<'float'>
  }

  /** Frees the wave textures, mesh and probes. Call when the plugin will not be installed again. */
  dispose(): void {
    for (const buoyancy of [...this.buoyancies]) buoyancy.dispose()

    for (const probe of [...this.probes]) probe.dispose()

    this.probePoolValue?.dispose()
    this.probePoolValue = null
    this.waveSurface.dispose()
    this.waveMesh.dispose()
    this.waveInteraction.dispose()
    this.bathymetry?.dispose()
    this.bathymetry = null
  }

  /** Places the wave plane in ECEF for the sun shadows, after the surface laid (or moved) it this frame. */
  protected followPlane(): void {
    const surface = this.waveSurface

    if (surface.planeOrigin(this.planeOriginKilometers.value) === null) return

    this.planeOriginKilometers.value.multiplyScalar(1 / 1000)
    surface.planeDirectionToEarth(this.planeEast.value.set(1, 0, 0))
    surface.planeDirectionToEarth(this.planeNorth.value.set(0, 1, 0))
  }

  /** Builds the mesh's material again when the atmosphere (and so its sun shadow map) changed since it was built. */
  protected followSunShadowMap(earth: Earth): void {
    const map = earth.atmosphere?.context.sunShadowMap ?? null

    if (this.builtSunShadowMap === undefined || this.builtSunShadowMap === map) return

    this.builtSunShadowMap = undefined
    this.waveMesh.material.needsUpdate = true
  }

  /** Points the light scattered through the crests at the atmosphere's sun, with its light where the camera is. */
  protected followSun(earth: Earth): void {
    const { atmosphere } = earth
    const surface = this.waveSurface

    if (atmosphere === null || !Number.isFinite(surface.cameraHeightMeters)) {
      this.sunIlluminance.value.set(0, 0, 0)
      this.followSunUnderWater(DIRECT_SUN_SHARE_WITHOUT_SKY)

      return
    }

    surface.directionToPlane(atmosphere.sunDirectionECEF, this.sunInPlane.value)
    this.sunDirection.value.copy(atmosphere.sunDirectionECEF)
    const position = earthCenteredFromGeographic(
      (surface.cameraLongitudeRadians * 180) / Math.PI,
      (surface.cameraLatitudeRadians * 180) / Math.PI,
      surface.seaLevelMeters,
      scratchPosition,
    )
    const { sun, sky, skyAvailable } = atmosphere.getSunAndSkyIlluminance(position, scratchIlluminance)

    this.sunIlluminance.value.copy(sun).multiplyScalar(atmosphere.opacity * this.sunThroughClouds)
    // The sun's light on the level seafloor against the sky's: caustics focus the sun's alone.
    const direct = luminance(this.sunIlluminance.value) * Math.max(this.sunInPlane.value.z, 0)
    const diffuse = luminance(sky) * atmosphere.opacity

    this.followSunUnderWater(skyAvailable ? direct / Math.max(direct + diffuse, 1e-9) : this.sunInPlane.value.z > 0 ? DIRECT_SUN_SHARE_WITHOUT_SKY : 0)
  }

  /** The sun seen from under the water, for the caustics: its refracted direction, how the waves focus it, and its share of the light. */
  protected followSunUnderWater(directSunShare: number): void {
    refractedSunDirection(this.sunInPlane.value, this.sunUnderWater.value)
    this.causticFocusing.value = causticFocusingPerMeter(this.sunInPlane.value)
    this.directSunShare.value = directSunShare
  }

  /**
   * Sunlight scattered through the waves to the eye (after Atlas's water, GDC 2019): through the thin crests and backs
   * of waves standing between the camera and the sun, glowing in the water's own scattered colour, the more the higher
   * the crest; and a little through every face turned to the camera. None under foam.
   */
  protected scatteredSunlight(view: WaveMeshView, foam: Node<'float'>): Node<'vec3'> {
    const sun = this.sunInPlane
    const { normal, toCamera, waveHeightMeters, significantWaveHeightMeters } = view
    // Towards the sun along the sea: crests glow when the camera looks towards it, however high it stands.
    const sunAlong = normalize(vec3(sun.x, sun.y, 0).add(vec3(1e-4, 0, 0)))
    const behind = pow(saturate(dot(sunAlong, toCamera.negate())), 2)
    const turnedAway = saturate(float(0.5).sub(dot(sun, normal).mul(0.5)))
    const crest = pow(saturate(waveHeightMeters.div(max(significantWaveHeightMeters.mul(0.5), 0.05))), 2)
    const facing = pow(saturate(dot(toCamera, normal)), 2)
    const throughCrests = (this.crestColor as unknown as Node<'vec3'>).mul(crest.mul(behind).mul(turnedAway).mul(SCATTER_THROUGH_CRESTS))
    const towardsCamera = (this.scatterColor as unknown as Node<'vec3'>).mul(facing.mul(SCATTER_TOWARDS_CAMERA))
    const daylight = saturate(sun.z.mul(4))

    return throughCrests
      .add(towardsCamera)
      .mul(this.sunIlluminance as unknown as Node<'vec3'>)
      .mul(daylight)
      .mul(float(1).sub(foam)) as unknown as Node<'vec3'>
  }

  /**
   * The sun's glint off the ripples too fine to draw, as glitter: the few facets among them that catch the sun flash.
   * A share of cells on the plane, each about a pixel, light up in turn with a multiple of the highlight the roughness
   * spreads there (three's GGX, as the material draws it). It only adds light, about `GLITTER_SHARE × GLITTER_GAIN` of
   * the fine ripples' highlight on average: dimming the cells between would need the material's own highlight, which
   * its specular anti-aliasing widens.
   */
  protected sunGlitter(waves: WaveSurfaceNodes, view: WaveMeshView, foam: Node<'float'>): Node<'vec3'> {
    const sun = this.sunInPlane
    const { normal, toCamera } = view
    // The facets' slope variance left over: GGX's alpha² as the material's roughness gives it (roughness⁴).
    const alphaSquared = max(this.meanSquareSlope.sub(waves.resolvedMeanSquareSlope), 1e-4)
    const halfway = normalize(sun.add(toCamera))
    const facingHalfway = saturate(dot(normal, halfway))
    const facingCamera = max(dot(normal, toCamera), 0.05)
    const facingSun = saturate(dot(normal, sun))
    const spread = facingHalfway.mul(facingHalfway).mul(alphaSquared.sub(1)).add(1)
    const distribution = alphaSquared.div(spread.mul(spread).mul(Math.PI))
    // Smith's height-correlated visibility, as three's.
    const towardsSun = facingCamera.mul(sqrt(alphaSquared.add(float(1).sub(alphaSquared).mul(facingSun.mul(facingSun)))))
    const towardsCamera = facingSun.mul(sqrt(alphaSquared.add(float(1).sub(alphaSquared).mul(facingCamera.mul(facingCamera)))))
    const visibility = float(0.5).div(max(towardsSun.add(towardsCamera), 1e-6))
    const fresnel = float(1)
      .sub(saturate(dot(toCamera, halfway)))
      .pow(5)
      .mul(1 - WATER_REFLECTANCE_STRAIGHT_ON)
      .add(WATER_REFLECTANCE_STRAIGHT_ON)
    // Bounded: a half-float target overflows past 65504, and one infinite pixel blackens the bloom and exposure.
    const highlight = min(fresnel.mul(distribution).mul(visibility).mul(facingSun), GLITTER_MAXIMUM_HIGHLIGHT)
    // Cells about a pixel wide (the footprint's geometric mean), by powers of two, from a centimetre.
    const plane = waves.plane
    const footprint = max(sqrt(fwidth(plane.x).mul(fwidth(plane.y))), GLITTER_CELL_METERS)
    const level = ceil(log2(footprint.div(GLITTER_CELL_METERS)))
    const cell = floor(plane.div(exp2(level).mul(GLITTER_CELL_METERS))).add(GLITTER_CELL_OFFSET)
    const first = hash(cell.x)
    const second = hash(cell.y.add(floor(first.mul(16777216))))
    const flash = floor(this.glitterTime.mul(GLITTER_FLASHES_PER_SECOND).add(second.mul(64)))
    const chance = hash(floor(second.mul(1048576)).add(flash).add(level.mul(977)))
    const flashing = step(chance, GLITTER_SHARE)
    const daylight = saturate(sun.z.mul(4))

    return (this.sunIlluminance as unknown as Node<'vec3'>).mul(
      highlight.mul(flashing).mul(GLITTER_GAIN).mul(daylight).mul(float(1).sub(foam)),
    ) as unknown as Node<'vec3'>
  }

  /**
   * The surface seen from below (a crest over the camera): the sunlight through the water above, turquoise as through a
   * crest (`crestTransmittance`), dimmed to about what a diver sees looking up past the bright window overhead.
   */
  protected undersideLight(): Node<'vec3'> {
    const daylight = saturate(this.sunInPlane.z.mul(4))

    return (this.crestColor as unknown as Node<'vec3'>)
      .mul(this.sunIlluminance as unknown as Node<'vec3'>)
      .mul(daylight.mul(UNDERSIDE_BRIGHTNESS)) as unknown as Node<'vec3'>
  }

  /**
   * The share of the sun that reaches a point of the mesh past what stands in its way (`earth.sunShadows`: clouds), as
   * the material's own sunlight gets: 1 without a shadow. Read from the atmosphere's sun shadow map, so a shadow
   * registered or removed recompiles nothing; the material is built again only when the atmosphere itself changes.
   */
  protected sunShadow(plane: Node<'vec2'>): Node<'float'> {
    return Fn(() => {
      const map = this.earth?.atmosphere?.context.sunShadowMap ?? null

      this.builtSunShadowMap = map
      if (map === null) return float(1)

      const positionKilometers = (this.planeOriginKilometers as unknown as Node<'vec3'>)
        .add((this.planeEast as unknown as Node<'vec3'>).mul(plane.x.div(1000)))
        .add((this.planeNorth as unknown as Node<'vec3'>).mul(plane.y.div(1000))) as unknown as Node<'vec3'>

      // The sea is at the bottom of the air, under every caster.
      return map.transmittance(positionKilometers, float(0))
    })() as unknown as Node<'float'>
  }

  /** The light the mesh sends out: scattered through the crests, and with `detail`, the sun's glitter; dimmed in a sun shadow. */
  protected emissiveLight(waves: WaveSurfaceNodes, view: WaveMeshView, shadow: Node<'float'>): Node<'vec3'> {
    const scattered = this.scatteredSunlight(view, waves.foam)

    return Fn(() => {
      const light = vec3(scattered).toVar()

      If(this.waveSurface.detailWeight.greaterThan(0.5), () => {
        light.addAssign(this.sunGlitter(waves, view, waves.foam))
      })

      return light.mul(shadow)
    })() as unknown as Node<'vec3'>
  }

  /** The sea on the wave mesh: the water's colour, seafloor and the wind's roughness, as on the terrain, and the light scattered through its crests. */
  protected meshShading(waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView): WaveMeshShading {
    const shadow = this.sunShadow(waves.plane)
    const seafloor = this.seafloorThroughWaves(waves, ground, view, shadow)
    const body = this.waterBody(seafloor.x as unknown as Node<'float'>, ground.seafloorWeight, seafloor.y as unknown as Node<'float'>)

    return {
      emissive: this.emissiveLight(waves, view, shadow),
      color: mix(
        this.withBubbles(this.surfZoneBody(body, ground.surfZone), waves.bubbles ?? float(0)),
        vec3(FOAM_ALBEDO),
        waves.foam,
      ) as unknown as Node<'vec3'>,
      roughness: this.waterRoughness(waves.resolvedMeanSquareSlope, waves.foam),
      underside: this.undersideLight().mul(shadow) as unknown as Node<'vec3'>,
    }
  }

  /**
   * The seafloor seen through the waves at a fragment of the mesh, packed: its depth where the refracted view ray meets
   * it (x, metres), and the sunlight the waves focus there (y, times a flat sea's: the caustics).
   *
   * - Refraction: the view ray bends at the wave's surface (Snell, `refractedSeafloorOffsetNode`) and meets the seafloor
   *   depth × tan of its angle away, in one step (as Crest's and Unreal's single layer water). The seafloor's depth there
   *   comes from the depth's gradient along the plane (from the pixel's derivatives: no texture read).
   * - Caustics: where the sun's ray to that point of the seafloor crossed the surface, the waves' curvature
   *   (`WaveSurface.sampleCurvature`) focuses or spreads it, 1 / |Jacobian| of the refracted rays (`causticIntensityNode`),
   *   smoothed over the sun's disc and the water's forward scattering at that depth (`CAUSTIC_SPREAD_RADIANS`) and over
   *   the pixel. They fade out from 10 m to 20 m deep, in a sun shadow,
   *   and with the sky's share of the light, which no wave focuses.
   *
   * Both run only where the seafloor shows (`seafloorVisibleDepthMeters`): no cost over deep water; the caustics read four
   * texels a cascade (two cascades with `detail`, one without), and none below 20 m.
   */
  protected seafloorThroughWaves(waves: WaveSurfaceNodes, ground: WaveMeshGround, view: WaveMeshView, shadow: Node<'float'>): Node<'vec2'> {
    const { plane } = waves
    const depth = ground.depthMeters
    // Derivatives where every pixel runs, before the branch.
    // On the stack here, where every pixel of a quad runs: used only inside the branches below, they would otherwise be
    // emitted there, where the quad's other pixels may not run.
    const planeAcross = dFdx(plane).toVar()
    const planeDown = dFdy(plane).toVar()
    const depthAcross = dFdx(depth).toVar()
    const depthDown = dFdy(depth).toVar()
    const footprint = max(fwidth(plane.x), fwidth(plane.y)).toVar()
    const surface = this.waveSurface

    return Fn(() => {
      const result = vec2(depth, 1).toVar()

      If(ground.seafloorWeight.greaterThan(0.01).and(depth.lessThan(this.seafloorVisibleDepthMeters)), () => {
        const offset = refractedSeafloorOffsetNode(view.toCamera, view.normal, depth)
        // The depth's gradient along the plane: the pixel's derivatives of the depth through the inverse of the plane's.
        const determinant = planeAcross.x.mul(planeDown.y).sub(planeAcross.y.mul(planeDown.x))
        const safe = select(abs(determinant).greaterThan(1e-12), determinant, float(1e12))
        const gradient = vec2(
          depthAcross.mul(planeDown.y).sub(planeAcross.y.mul(depthDown)),
          planeAcross.x.mul(depthDown).sub(planeDown.x.mul(depthAcross)),
        ).div(safe)
        const bounded = gradient.mul(min(float(1).div(max(length(gradient), 1e-6)), 1))
        const seen = max(depth.add(dot(bounded, offset)), 0).toVar()

        result.x.assign(seen)
        If(this.causticStrength.greaterThan(0).and(this.directSunShare.greaterThan(0)).and(seen.lessThan(CAUSTIC_FADE_END_METERS)), () => {
          // Up the sun's refracted ray from the seafloor to the surface it came through.
          const sun = this.sunUnderWater as unknown as Node<'vec3'>
          const path = seen.div(max(sun.z, 0.1))
          const entry = plane.add(offset).add(sun.xy.mul(path))
          const baseline = max(footprint, path.mul(CAUSTIC_SPREAD_RADIANS)) as unknown as Node<'float'>
          const focusing = this.causticFocusing.mul(seen) as unknown as Node<'float'>
          const curvature = surface.sampleCurvature(entry as unknown as Node<'vec2'>, baseline, focusing)
          const intensity = causticIntensityNode(curvature, seen as unknown as Node<'float'>, this.causticFocusing as unknown as Node<'float'>)
          const fade = float(1).sub(smoothstep(CAUSTIC_FADE_START_METERS, CAUSTIC_FADE_END_METERS, seen))
          // Faded in with the mesh's shallows (`shallowsWeight`): the terrain's sea it gives way to draws none.
          const weight = this.causticStrength.mul(this.directSunShare).mul(shadow).mul(fade).mul(this.waveMesh.shallowsWeight)

          result.y.assign(max(intensity.sub(1).mul(weight).add(1), 0))
        })
      })

      return result
    })() as unknown as Node<'vec2'>
  }

  /**
   * The water in the surf zone (`surfZone` 1), churned by the breaking waves: clouded with the sand they stir up, as
   * suspended sediment's colour (the seafloor's, lightened by the bubbles), over `SURF_ZONE_TURBIDITY` of the light.
   */
  protected surfZoneBody(body: Node<'vec3'>, surfZone: Node<'float'>): Node<'vec3'> {
    const sediment = (this.seafloorAlbedo as unknown as Node<'vec3'>).mul(SURF_ZONE_SEDIMENT_BRIGHTNESS)

    return mix(body, sediment, surfZone.mul(this.surfZoneWeight).mul(SURF_ZONE_TURBIDITY)) as unknown as Node<'vec3'>
  }

  /**
   * The water's colour with the bubble cloud a breaking crest left under the surface (`bubbles`, 0 to 1): a turquoise-white
   * haze around and behind the crests' foam, which shows through the gaps of thinning foam and fades within a few seconds
   * (`WAVE_BUBBLE_LIFETIME_SECONDS`). At most `BUBBLE_CLOUD_OPACITY` of the light: the water above still shows.
   */
  protected withBubbles(body: Node<'vec3'>, bubbles: Node<'float'>): Node<'vec3'> {
    return mix(body, this.bubbleColor as unknown as Node<'vec3'>, saturate(bubbles).mul(BUBBLE_CLOUD_OPACITY)) as unknown as Node<'vec3'>
  }

  /**
   * The water's own colour over a seafloor `depth` metres down, known as much as `known` (0 to 1): the seafloor's light,
   * dimmed going down and coming back up (Maritorena et al. 1994), brightened where the waves focus the sun on it
   * (`seafloorLight`, the caustics: 1 for none).
   */
  protected waterBody(depth: Node<'float'>, known: Node<'float'>, seafloorLight?: Node<'float'>): Node<'vec3'> {
    const seafloorShare = exp(this.diffuseAttenuation.mul(depth).mul(-2)).mul(known)
    const seafloor = seafloorLight === undefined ? this.seafloorAlbedo : this.seafloorAlbedo.mul(seafloorLight)

    return mix(this.albedo, seafloor, seafloorShare) as unknown as Node<'vec3'>
  }

  /** The terrain shading: built once per terrain shader, read from this plugin's uniforms. */
  protected createShading(): TerrainShadingDefinition {
    return {
      name: this.name,
      shade: inputs => {
        const ground = inputs.color.rgb
        // Under the wave mesh the terrain's water gives way to it, by the mesh's own map of the ground (so no gap opens
        // between them). Land stays, though the map (a texel of up to 64 m) says water there: a cliff or a beach within
        // half a texel of the coast would otherwise be cut away, opening a hole to whatever lies behind it.
        const plane = this.waveSurface.fragmentPlane()
        const underMesh = this.waveMesh
          .coverage(plane, 4)
          .greaterThanEqual(0.5)
          .and(this.waveMesh.coversWater(plane))
          .and(terrainWaterMask.greaterThanEqual(0.5))
        const depth = max(this.seaLevelMeters.sub(terrainElevationMeters), 0) as unknown as Node<'float'>
        // Elevation models fill the sea with sea level where they hold no depth (Terrarium's land data near coasts, in
        // rectangles): no depth there is no seafloor, not a sandbar. Real shallows, half a metre down, still show.
        const depthKnown = smoothstep(0.05, 0.5, depth).mul(this.depthWeight) as unknown as Node<'float'>
        // The depth the waves take, as on the mesh: the long waves flatten over the shallows; deep water where unknown.
        const waveDepth = mix(float(WAVE_UNKNOWN_DEPTH_METERS), depth, depthKnown) as unknown as Node<'float'>
        // Waves only on the globe's sea, outside the mesh: land and the sea the mesh covers skip them.
        const waves = this.waveSurface.sampleWaves(
          plane,
          terrainWaterMask.greaterThan(0).and(terrainFlatMorph.lessThan(1)).and(underMesh.not()) as unknown as Node<'bool'>,
          waveDepth,
        )
        const onSea = terrainWaterMask.mul(float(1).sub(terrainFlatMorph))
        const body = this.waterBody(depth, depthKnown)
        // Off the sea (and on the flat map) the foam is the whitecap share, as without waves.
        const foam = mix(this.whitecaps, waves.foam, onSea)
        const bubbles = (waves.bubbles ?? float(0)).mul(onSea) as unknown as Node<'float'>
        const surface = mix(this.withBubbles(body, bubbles), vec3(FOAM_ALBEDO), foam)
        const onGlobe = mix(surface, ground, this.imageryOpacity)
        const onFlatMap = mix(ground, this.flatMapColor, this.flatMapColorWeight)
        const sea = mix(onGlobe, onFlatMap, terrainFlatMorph)

        return {
          color: vec4(mix(ground, sea, terrainWaterMask), inputs.color.a) as unknown as Node<'vec4'>,
          roughness: mix(
            inputs.roughness,
            this.waterRoughness(waves.resolvedMeanSquareSlope.mul(onSea), foam as unknown as Node<'float'>),
            terrainWaterMask,
          ) as unknown as Node<'float'>,
          metalness: mix(inputs.metalness, float(0), terrainWaterMask) as unknown as Node<'float'>,
          mask: inputs.mask.and(underMesh.not()) as unknown as Node<'bool'>,
          // The waves tilt the surface: their slopes, east and north, taken off the ground's normal.
          normal: inputs.normal
            .sub(cameraViewMatrix.mul(vec4(waves.east, 0)).xyz.mul(waves.slope.x.mul(onSea)))
            .sub(cameraViewMatrix.mul(vec4(waves.north, 0)).xyz.mul(waves.slope.y.mul(onSea)))
            .normalize() as unknown as Node<'vec3'>,
        }
      },
    }
  }
}

/** Throws, stating the fix, on a colour string three does not know (it would draw white, or keep the last colour). */
const checkColor = (setting: string, value: ColorRepresentation | null | undefined): void => {
  if (typeof value === 'string' && !isKnownColor(value)) {
    throw new Error(`Water: ${setting} must be a CSS colour ('#1b4f8a', 'rgb(27, 79, 138)', 'steelblue'), got "${value}".`)
  }
}

const isKnownColor = (value: string): boolean => {
  // Two different starting colours: an unknown string leaves each as it was.
  const first = new Color(1, 0, 0)
  const second = new Color(0, 0, 1)
  const warn = console.warn

  console.warn = () => {}
  try {
    first.setStyle(value)
    second.setStyle(value)
  } finally {
    console.warn = warn
  }

  return first.equals(second)
}

/** The wind and water a sea state needs, from the resolved settings. */
const seaStateOf = (state: WaterState): SeaStateOptions => {
  return {
    windSpeedMetersPerSecond: state.windSpeedMetersPerSecond,
    windDirectionDegrees: state.windDirectionDegrees,
    fetchKilometers: state.fetchKilometers,
    temperatureCelsius: state.temperatureCelsius,
    salinityPartsPerThousand: state.salinityPartsPerThousand,
    swell: state.swell,
  }
}

const inRange = (value: number, minimum: number, maximum: number): boolean => {
  return Number.isFinite(value) && value >= minimum && value <= maximum
}

/** A swell setting with its defaults filled in, null for none (or no height). Throws, stating the fix, out of range. */
const resolveSwell = (swell: WaterSwell | null, windDirectionDegrees: number): SwellOptions | null => {
  if (swell === null) return null

  const periodSeconds = swell.periodSeconds ?? DEFAULT_SWELL_PERIOD_SECONDS
  const directionDegrees = swell.directionDegrees ?? windDirectionDegrees

  if (!inRange(swell.heightMeters, 0, 15)) throw new Error(`Water: swell.heightMeters must be between 0 and 15 (null for no swell), got ${swell.heightMeters}.`)

  // The longest cascade (800 m) samples long waves coarsely (its longest are 22.6 s, then about 19 s and 16 s): past
  // 20 s a swell would hardly be drawn at its own period.
  if (!inRange(periodSeconds, 4, 20)) throw new Error(`Water: swell.periodSeconds must be between 4 and 20, got ${periodSeconds}.`)

  if (!Number.isFinite(directionDegrees)) {
    throw new Error(`Water: swell.directionDegrees must be a finite number (270: from the west), got ${directionDegrees}.`)
  }

  if (swell.heightMeters === 0) return null

  return { heightMeters: swell.heightMeters, periodSeconds, directionDegrees }
}

/**
 * The settings resolved over their preset. Throws, stating the fix, on a value out of range.
 *
 * @example
 * ```ts
 * import { resolveWaterState } from '@earthkit/water'
 *
 * const state = resolveWaterState({ preset: 'storm', windSpeedMetersPerSecond: 25 })
 * ```
 */
export const resolveState = (settings: WaterSettings): WaterState => {
  const presetName = settings.preset ?? 'breeze'

  if (!Object.hasOwn(WATER_PRESETS, presetName)) {
    throw new Error(
      `Water: unknown preset "${presetName}". Use one of ${Object.keys(WATER_PRESETS)
        .map(name => `'${name}'`)
        .join(', ')}.`,
    )
  }

  const preset = WATER_PRESETS[presetName]
  const windSpeedMetersPerSecond = settings.windSpeedMetersPerSecond ?? preset.windSpeedMetersPerSecond
  const chlorophyllMilligramsPerCubicMeter = settings.chlorophyllMilligramsPerCubicMeter ?? preset.chlorophyllMilligramsPerCubicMeter
  const salinityPartsPerThousand = settings.salinityPartsPerThousand ?? preset.salinityPartsPerThousand
  const imageryOpacity = settings.imageryOpacity ?? 0
  const windDirectionDegrees = settings.windDirectionDegrees ?? 270
  const fetchKilometers = settings.fetchKilometers ?? preset.fetchKilometers
  const temperatureCelsius = settings.temperatureCelsius ?? preset.temperatureCelsius
  const fixedRoughness = settings.roughness === undefined ? preset.roughness : settings.roughness
  const fixedColor = settings.color === undefined ? preset.color : settings.color
  const waveSeed = settings.waveSeed ?? 1
  const cloudCover = settings.cloudCover ?? preset.cloudCover
  const swellSetting = settings.swell === undefined ? preset.swell : settings.swell

  if (!inRange(windSpeedMetersPerSecond, 0, 60)) throw new Error(`Water: windSpeedMetersPerSecond must be between 0 and 60, got ${windSpeedMetersPerSecond}.`)

  if (!inRange(chlorophyllMilligramsPerCubicMeter, 0, 100)) {
    throw new Error(`Water: chlorophyllMilligramsPerCubicMeter must be between 0 and 100 (0.1 for open ocean), got ${chlorophyllMilligramsPerCubicMeter}.`)
  }

  if (!inRange(salinityPartsPerThousand, 0, 45)) {
    throw new Error(`Water: salinityPartsPerThousand must be between 0 (fresh) and 45, got ${salinityPartsPerThousand}.`)
  }

  if (!inRange(imageryOpacity, 0, 1)) throw new Error(`Water: imageryOpacity must be between 0 and 1, got ${imageryOpacity}.`)

  if (fixedRoughness !== null && !inRange(fixedRoughness, 0, 1)) {
    throw new Error(`Water: roughness must be between 0 and 1, or null for the wind's, got ${fixedRoughness}.`)
  }

  if (!Number.isFinite(windDirectionDegrees)) {
    throw new Error(`Water: windDirectionDegrees must be a finite number (270: from the west), got ${windDirectionDegrees}.`)
  }

  if (!inRange(fetchKilometers, 0.1, 5000)) throw new Error(`Water: fetchKilometers must be between 0.1 and 5000, got ${fetchKilometers}.`)

  if (!inRange(temperatureCelsius, -2, 40)) throw new Error(`Water: temperatureCelsius must be between -2 and 40 (liquid seawater), got ${temperatureCelsius}.`)

  if (!inRange(cloudCover, 0, 1)) throw new Error(`Water: cloudCover must be between 0 (clear) and 1 (overcast), got ${cloudCover}.`)

  if (!Number.isSafeInteger(waveSeed)) throw new Error(`Water: waveSeed must be an integer (the same seed draws the same sea), got ${waveSeed}.`)

  const swell = resolveSwell(swellSetting, windDirectionDegrees)

  checkColor('color', fixedColor)
  checkColor('flatMapColor', settings.flatMapColor)
  checkColor('seafloorColor', settings.seafloorColor)
  if (settings.surfHeightMeters !== undefined && !inRange(settings.surfHeightMeters, 0, 30)) {
    throw new Error(`Water: surfHeightMeters must be between 0 (no surf) and 30, got ${settings.surfHeightMeters}.`)
  }

  if (settings.surfDirectionDegrees !== undefined && !Number.isFinite(settings.surfDirectionDegrees)) {
    throw new Error(`Water: surfDirectionDegrees must be a finite number (270: from the west), got ${settings.surfDirectionDegrees}.`)
  }

  if (settings.surfPeriodSeconds !== undefined && !inRange(settings.surfPeriodSeconds, 2, 30)) {
    throw new Error(`Water: surfPeriodSeconds must be between 2 and 30, got ${settings.surfPeriodSeconds}.`)
  }

  const seafloorSlope = settings.seafloorSlope ?? SURF_BEACH_SLOPE
  const caustics = settings.caustics ?? 1

  if (!inRange(caustics, 0, 4)) throw new Error(`Water: caustics must be between 0 (none) and 4 (1 is physical), got ${caustics}.`)

  if (!inRange(seafloorSlope, 0.002, 0.5)) throw new Error(`Water: seafloorSlope must be between 0.002 and 0.5 (0.03, a sandy beach), got ${seafloorSlope}.`)

  if (settings.seaLevelMeters !== undefined && !Number.isFinite(settings.seaLevelMeters)) {
    throw new Error(`Water: seaLevelMeters must be a finite number, got ${settings.seaLevelMeters}.`)
  }

  const optics = computeWaterOptics({ chlorophyllMilligramsPerCubicMeter, salinityPartsPerThousand })
  const albedo = fixedColor === null ? optics.deepAlbedo : (new Color(fixedColor).toArray() as [number, number, number])
  // A fixed style has no foam: it draws the sea as given.
  const whitecaps = fixedColor === null ? whitecapCoverage(windSpeedMetersPerSecond) : 0
  const windRoughness = surfaceRoughness(windSpeedMetersPerSecond)
  const waves = settings.waves ?? preset.waves
  const windSea = { windSpeedMetersPerSecond, windDirectionDegrees, fetchKilometers, temperatureCelsius, salinityPartsPerThousand }
  const significantWaveHeightMeters = significantWaveHeight({ ...windSea, swell })
  // The surf comes from the wind's sea and the swell together, at the period of whichever is taller off the coast.
  const windSurfHeight = significantWaveHeight(windSea) * SURF_HEIGHT_SHARE
  const swellHeight = swell?.heightMeters ?? 0
  const swellLeads = swell !== null && swellHeight >= windSurfHeight
  const peakPeriod = swellLeads ? swell.periodSeconds : peakPeriodSeconds(windSpeedMetersPerSecond, fetchKilometers * 1000)

  return {
    preset: presetName,
    windSpeedMetersPerSecond,
    chlorophyllMilligramsPerCubicMeter,
    salinityPartsPerThousand,
    waves,
    windDirectionDegrees,
    fetchKilometers,
    swell,
    temperatureCelsius,
    significantWaveHeightMeters,
    albedo,
    // Foam is matte: whitecaps roughen the sea in proportion.
    roughness: fixedRoughness ?? windRoughness + (1 - windRoughness) * whitecaps,
    whitecapCoverage: whitecaps,
    cloudCover,
    diffuseAttenuationPerMeter: optics.diffuseAttenuationPerMeter,
    crestTransmittance: fixedColor === null ? optics.crestTransmittance : [0, 0, 0],
    imageryOpacity,
    depthFromElevation: settings.depthFromElevation ?? false,
    seafloorFromShore: settings.seafloorFromShore ?? true,
    seafloorSlope,
    caustics,
    bathymetryUrl: settings.bathymetry?.url ?? settings.bathymetry?.tileJsonUrl ?? null,
    waveSeed,
    waveMesh: settings.waveMesh ?? true,
    surfHeightMeters: waves ? (settings.surfHeightMeters ?? Math.hypot(windSurfHeight, swellHeight)) : 0,
    surfPeriodSeconds: settings.surfPeriodSeconds ?? Math.min(Math.max(peakPeriod, SURF_MINIMUM_PERIOD_SECONDS), SURF_MAXIMUM_PERIOD_SECONDS),
    surfDirectionDegrees: settings.surfDirectionDegrees ?? (swellLeads ? swell.directionDegrees : windDirectionDegrees),
  }
}

/** How strongly sunlight glows through a crest standing between the camera and the sun (Atlas's k1, tuned on the scene's units). */
const SCATTER_THROUGH_CRESTS = 0.6
/** How much scattered light every face turned to the camera sends (Atlas's k2). */
const SCATTER_TOWARDS_CAMERA = 0.3
/** How bright the waves' underside is, per unit of sunlight through a crest. */
const UNDERSIDE_BRIGHTNESS = 0.3
/** Water's reflectance looking straight down: ((n - 1) / (n + 1))². */
const WATER_REFLECTANCE_STRAIGHT_ON = ((WATER_INDEX_OF_REFRACTION - 1) / (WATER_INDEX_OF_REFRACTION + 1)) ** 2
/** The glitter's smallest cells, metres. */
const GLITTER_CELL_METERS = 0.01
/** Keeps the cells' indices positive (the plane spans ±20 km), and exact in 32-bit floats. */
const GLITTER_CELL_OFFSET = 4_000_000
/** The share of cells flashing at once. */
const GLITTER_SHARE = 0.08
/** How much brighter than the fine ripples' smooth highlight a flashing cell is, on top of it. */
const GLITTER_GAIN = 2
/** The most a fine ripples' highlight counts for a flash, per unit of sunlight. */
const GLITTER_MAXIMUM_HIGHLIGHT = 16
/** How often a cell draws again whether it flashes. */
const GLITTER_FLASHES_PER_SECOND = 6
const GLITTER_PERIOD_SECONDS = 1000
/** Relative luminance of a linear RGB colour (Rec. 709). */
const luminance = (color: { x: number; y: number; z: number }): number => {
  return 0.2126 * color.x + 0.7152 * color.y + 0.0722 * color.z
}

const scratchPosition = new Vector3()
const scratchIlluminance = { sun: new Vector3(), sky: new Vector3(), skyAvailable: false }
