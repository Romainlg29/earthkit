import { type ColorRepresentation } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import { type SwellOptions } from './waves/spectrum.js'
import { WAVE_INTERACTION_GRID_SIZE } from './waves/WaveInteraction.js'
import { type WaterBathymetry } from './waves/WaveBathymetry.js'
import { type WaterPreset } from './presets.js'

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
 *
 * @internal
 */
export const ADAPTIVE_QUALITY_ORDER: readonly WaterQuality[] = ['high', 'low']

/**
 * A frame slower than this on average, seconds, counts as slow for `adaptiveQuality`: under 50 frames a second. The
 * library's floor is 60 on a phone; the margin keeps a display's jitter and an odd slow frame from counting.
 */
export const WATER_SLOW_FRAME_SECONDS = 1 / 50
/** How long frames must stay slow before `adaptiveQuality` lowers the quality, seconds. */
export const WATER_SLOW_SECONDS = 5
/**
 * Seconds after a start or a change of quality that `adaptiveQuality` does not judge: shaders compile, tiles stream.
 *
 * @internal
 */
export const ADAPTIVE_SETTLE_SECONDS = 10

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
