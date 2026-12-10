import {
  DataArrayTexture,
  type DataTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  RepeatWrapping,
  RGBAFormat,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type Object3D,
} from 'three'
import {
  cameraWorldMatrix,
  dFdx,
  dFdy,
  float,
  Fn,
  fwidth,
  If,
  int,
  max,
  min,
  mix,
  positionView,
  smoothstep,
  sqrt,
  struct,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, TextureNode, UniformNode, WebGPURenderer } from 'three/webgpu'
import {
  earthCenteredToGeodetic,
  geodeticToEarthCentered,
  meridianRadiusOfCurvatureMeters,
  primeVerticalRadiusOfCurvatureMeters,
  type GeodeticRadians,
} from '@earthkit/globe/geodesy'

import { cascadeDepthWeightNode } from './depth.js'
import { choppinessForWind, inverseStandardNormal, WAVE_BREAKING_SHARE, WAVE_CHOPPINESS, WAVE_FOAM_WIND_DRIFT_SHARE } from './foam.js'
import type { SeaStateOptions } from './spectrum.js'
import { createFoamTexture, FOAM_TEXTURE_CELLS } from './foamTexture.js'
import { cascadeMipLevelNode, filteredSlopeVarianceNode } from './slopeFiltering.js'
import { tileVariationWeightsNode, WAVE_TILE_VARIATION_OFFSET, WAVE_TILE_VARIATION_SCALE } from './tileVariation.js'
import { WaveComputeField } from './WaveComputeField.js'
import { ComputeCompilation, type ComputeCompilationHooks } from './computeCompilation.js'
import { WaveField, type WaveFieldOptions } from './WaveField.js'

/** WGS84 semi-axes, metres. */
const EQUATORIAL_RADIUS_METERS = 6378137
const POLAR_RADIUS_METERS = 6356752.314245
/**
 * How far the camera may move along the sea from the wave plane's anchor before it is laid again under the camera, metres.
 * The plane is flat, and its coordinates lose precision far from the anchor; laying it again shifts the waves once.
 */
const REANCHOR_DISTANCE_METERS = 20_000

/**
 * Above this height the longest cascade has faded out everywhere (a pixel spans more than two of its 12.5 m texels even
 * straight down; on the GPU path, whose filtered waves reach farther, they fade out from 60 % of it), so `update` skips
 * the simulation, metres.
 */
export const WAVE_MAXIMUM_CAMERA_HEIGHT_METERS = 30_000
/**
 * Texels per side of each cascade on the GPU. Four times the CPU's: each tile then holds four times the wavelengths, so
 * the waves that show at a given distance come from a longer tile and its repeats are far apart.
 */
export const WAVE_COMPUTE_GRID_SIZE = 256
/** The CPU's simulation (WebGL2) is never coarser than this many texels a side. */
export const WAVE_MINIMUM_CPU_GRID_SIZE = 32

/**
 * Texels a side of the CPU's simulation for a GPU size: a quarter of it, from `WAVE_MINIMUM_CPU_GRID_SIZE`, so a lower
 * quality level costs less on WebGL2 too (64 at 256, 32 at 128 and below).
 * @example
 * import { cpuGridSizeFor } from '@earthkit/water/nodes'
 *
 * // The CPU's grid for the GPU's 256 texels: 64.
 * const gridSize = cpuGridSizeFor(256)
 */
export const cpuGridSizeFor = (computeGridSize: number): number => {
  return Math.max(WAVE_MINIMUM_CPU_GRID_SIZE, computeGridSize / 4)
}

/** How a point of the plane changes across a pixel (dFdx, dFdy), metres: what textures read inside a branch need. */
interface PlaneGradients {
  x: Node<'vec2'>
  y: Node<'vec2'>
}

/** The wave field read at a fragment, as shader nodes: what a sea's shading builds its look from. */
export interface WaveSurfaceNodes {
  /** Where the fragment lies on the wave plane: metres east and north of its anchor. */
  plane: Node<'vec2'>
  /** The resolved waves' slope at the fragment, east and north, dimensionless. 0 where the waves fade out. */
  slope: Node<'vec2'>
  /**
   * The slope variance the drawn waves carry at the fragment: what roughness need not stand for any more. On the GPU
   * path, the cascades' variance less what their filtered slopes leave inside the pixel, so it falls below 0 on a patch
   * rougher than their average: the roughness then stands for more than their whole.
   */
  resolvedMeanSquareSlope: Node<'float'>
  /** The wave plane's east and north axes, in world space. */
  east: Node<'vec3'>
  north: Node<'vec3'>
  /**
   * The whitecap foam at the fragment, 0 to 1. On the GPU path, the breaking crests of the drawn waves (their Jacobian),
   * covering the whitecap share; where no wave is drawn, and on the CPU path, that share spread evenly.
   */
  foam: Node<'float'>
  /**
   * The bubble cloud under the surface at the fragment, 0 to 1: where crests broke in the last few seconds
   * (`WAVE_BUBBLE_LIFETIME_SECONDS`), spread wider than their foam. On the GPU path only, fading out with the drawn
   * waves: 0 beyond them and on the CPU path. Optional, so nodes built by hand still type: none counts as 0.
   */
  bubbles?: Node<'float'>
}

/** The wave field's options, and the GPU simulation's size and cost. */
export interface WaveSurfaceOptions extends WaveFieldOptions {
  /** Texels a side of the GPU's simulation, a power of two: finer waves, at four times the cost per doubling. Default: `WAVE_COMPUTE_GRID_SIZE`. */
  computeGridSize?: number
  /** Close-up ripples and foam broken into cells in the fragments. Default: true. */
  detail?: boolean
  /** Steps the GPU's simulation every this many updates (2 halves its cost; the waves move at half the frame rate). Default: 1. */
  framesPerSimulationStep?: number
}

/**
 * The wave field laid on the globe: a flat plane tangent to the ellipsoid under the camera, on which the cascades tile.
 * A fragment's place on it comes from its camera-relative position (exact under the renderer's `highPrecision`) and
 * the camera's offset from the plane's anchor (64-bit, on the CPU), so the waves hold still to the millimetre anywhere on
 * Earth. On the GPU path each cascade is read at the mip level of the pixel's footprint, its slopes filtered with their
 * variance (LEAN mapping, `slopeFiltering.ts`): what a pixel covers but cannot draw becomes roughness, texel by texel,
 * and nothing shimmers. On the CPU path, whose texture has no mips, each cascade fades out where a pixel covers several
 * of its texels instead, and the roughness takes back its average slope variance.
 * @example
 * import { WaveSurface } from '@earthkit/water/nodes'
 * import type { Camera, Object3D } from 'three'
 *
 * const surface = new WaveSurface({ computeGridSize: 128, seed: 7 })
 * surface.setSeaState({
 *   windSpeedMetersPerSecond: 10,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 * })
 * // Each frame, with the earth's object (in ECEF) and the camera.
 * const frame = (deltaSeconds: number, camera: Camera, earthObject: Object3D) => surface.update(deltaSeconds, camera, earthObject)
 */
export class WaveSurface {
  /**
   * The CPU simulation (WebGL2): `WaveFieldOptions.gridSize` texels a side when given, else a quarter of
   * `computeGridSize` (`cpuGridSizeFor`). A new one when `setLevel` changes the size.
   */
  get field(): WaveField {
    return this.cpuField
  }

  protected cpuField: WaveField
  /** Whether `WaveFieldOptions.gridSize` fixed the CPU's size, so `setLevel` leaves it. */
  protected readonly cpuGridSizeFixed: boolean
  /** The spectrum the GPU simulates, `WAVE_COMPUTE_GRID_SIZE` texels a side: made with the GPU simulation. */
  protected computeSpectrum: WaveField | null = null
  protected readonly fieldOptions: WaveFieldOptions
  protected seaState: SeaStateOptions | null = null
  /**
   * Whether the GPU's spectrum lags `seaState`: it follows on the next `update`, once however many sea states came
   * since, so a slider dragged across many winds in a frame computes the 256² spectrum once.
   */
  protected computeSeaStateStale = false
  /** Per cascade: the metres a texel spans in the simulation drawn now (CPU or GPU). */
  protected readonly texelSizes: UniformNode<'float', number>[]
  /** The GPU simulation while a WebGPU renderer runs `update`; null on the CPU path (WebGL2). */
  protected computeField: WaveComputeField | null = null
  /** The GPU simulation built but not drawn yet, while its shaders compile in the background (the CPU's draws meanwhile). */
  protected pendingCompute: { spectrum: WaveField; field: WaveComputeField } | null = null
  /**
   * What the compute shaders of the sea call as they compile in the background (`ComputeCompilation`): the GPU simulation's,
   * and those of the mesh's depth cache, surf, wakes and probes. The `Water` plugin counts them as loading.
   */
  readonly compilationHooks: ComputeCompilationHooks = {}
  protected readonly computeCompilation = new ComputeCompilation(this.compilationHooks)
  /** 1 draws the waves, 0 leaves the sea flat. */
  readonly weight = uniform(1)
  /** The share of the sea white with whitecaps. */
  protected readonly whitecapCoverage = uniform(0)
  /** Φ⁻¹ of the share breaking now (`WAVE_BREAKING_SHARE` of `whitecapCoverage`): how far below its mean the Jacobian falls on a breaking crest. */
  protected readonly whitecapScore = uniform(-8)
  /** The slope variance of the ripples finer than the smallest cascade: what the close-up detail draws. */
  protected readonly unresolvedMeanSquareSlope = uniform(0)
  /** The sea surface's whole slope variance (`setSurfaceMeanSquareSlope`), cascades and finer ripples together. */
  protected surfaceMeanSquareSlope = 0
  /** Choppiness λ, from the wind (`setWind`). */
  readonly choppiness = uniform(WAVE_CHOPPINESS)
  /** Downwind on the plane (east, north), unit: foam streaks along it. */
  protected readonly downwind = uniform(new Vector2(1, 0))
  /** How long the foam's streaks are against their width: 1 in a breeze, longer as the wind blows them out. */
  protected readonly streakStretch = uniform(1)
  /** How fast foam left on the water drifts, metres per second east and north (`WAVE_FOAM_WIND_DRIFT_SHARE` of the wind). */
  protected readonly foamDriftMetersPerSecond = new Vector2()
  /** Spume blown off the crests, 0 to 1: from a strong gale. Whitens the faces around the breaking crests. */
  protected readonly spume = uniform(0)
  /** 1 once the GPU computes the displacement's derivatives, so the foam follows the breaking crests. */
  protected readonly foamFromWaves = uniform(0)
  /**
   * 1 while the GPU's mipmapped textures are drawn: fragments read each cascade at the level of their footprint and take
   * the variance inside the pixel from the moments. 0 on the CPU path: each cascade fades out instead (`cascadeFade`).
   */
  protected readonly slopeFiltering = uniform(0)
  /**
   * `weight`, faded out as the camera climbs from 60 % to 90 % of `WAVE_MAXIMUM_CAMERA_HEIGHT_METERS`: the largest waves
   * (`computeFarWaves`, and filtered near) are gone before the simulation stops, so no frozen sea shows from high above.
   */
  protected readonly farWeight = uniform(1)
  /** Sample the slopes (and on the GPU the displacement's derivatives): their values swap to the GPU's textures. */
  protected readonly surfaceSampler: TextureNode
  protected readonly foldSampler: TextureNode
  /** Samples the foam the crests left (on the GPU path; zeros before). */
  protected readonly foamSampler: TextureNode
  protected readonly emptyFold: DataArrayTexture
  /** The foam's cells and streaks' noise, built once (`createFoamTexture`): one lookup instead of noise per pixel. */
  protected readonly foamPatternTexture: DataTexture
  protected readonly foamPatternSampler: TextureNode
  protected readonly east = uniform(new Vector3(1, 0, 0))
  protected readonly north = uniform(new Vector3(0, 1, 0))
  protected readonly cameraFromAnchor = uniform(new Vector3())
  /** The camera on the wave plane: metres east and north of the anchor. */
  readonly cameraPlane = uniform(new Vector2())
  /** The camera's view direction in the plane's frame (x east, y north, z up), unit, as of the last `update`. */
  readonly cameraForward = new Vector3(0, 0, -1)
  /** The camera's height over the wave plane, metres (the plane lies at sea level under the anchor). */
  readonly cameraPlaneHeight = uniform(0)
  /** Sea level, metres above the ellipsoid: where a mesh of the waves lies. */
  seaLevelMeters = 0
  /** The camera's height above sea level, metres, from the last `update`. */
  cameraHeightAboveSeaMeters = Infinity
  /** The camera's height above the WGS84 ellipsoid and its geodetic position, as of the last `update`. */
  cameraHeightMeters = Infinity
  cameraLatitudeRadians = 0
  cameraLongitudeRadians = 0
  /**
   * The wave plane's frame in ECEF (the earth's frame) at sea level under the anchor: x east, y north, z up, metres. A mesh
   * of the waves placed in it lies on the plane; `curvatureRadiusMeters` bends it down with the Earth.
   */
  readonly planeFrame = new Matrix4()
  /** The Earth's mean radius of curvature at the anchor, metres. */
  curvatureRadiusMeters = EQUATORIAL_RADIUS_METERS
  protected laidSeaLevelMeters = 0
  /** Counts the anchor's moves, so a mesh knows to lay itself again. */
  anchorVersion = 0
  protected readonly meanSquareSlopes: UniformNode<'float', number>[]
  /**
   * Per cascade, what its depth response is taken from (`cascadeDepthWeightNode`): its wind sea's and its swell's mean
   * wavenumbers (rad/m), its swell's share of its height variance, and its share of the whole sea's (x, y, z, w).
   */
  protected readonly cascadeDepthSpectra: UniformNode<'vec4', Vector4>[]
  protected anchorEarthCenteredMeters: Vector3 | null = null
  protected readonly anchorEast = new Vector3()
  protected readonly anchorNorth = new Vector3()
  protected readonly anchorUp = new Vector3()
  protected timeSecondsValue = 0
  /** Texels a side of the GPU's simulation (`setLevel` changes it). */
  computeGridSize: number
  /** Whether fragments draw the close-up ripples and break the foam into cells (`setLevel` changes it, shaders and all). */
  get detail(): boolean {
    return this.detailWeight.value > 0.5
  }

  /** 1 while `detail` holds: the shaders branch on it, so turning it on or off needs no new ones. */
  readonly detailWeight = uniform(1)
  /** The GPU simulation steps every this many updates. */
  framesPerSimulationStep: number
  protected framesSinceStep = 0
  /** Whether the CPU field has stepped since it was made or took over: its first update always steps. */
  protected cpuStepped = false

  constructor({ computeGridSize = WAVE_COMPUTE_GRID_SIZE, detail = true, framesPerSimulationStep = 1, ...options }: WaveSurfaceOptions = {}) {
    checkComputeGridSize(computeGridSize)
    this.computeGridSize = computeGridSize
    this.detailWeight.value = detail ? 1 : 0
    checkFramesPerSimulationStep(framesPerSimulationStep)
    this.framesPerSimulationStep = framesPerSimulationStep
    this.fieldOptions = options
    this.cpuGridSizeFixed = options.gridSize !== undefined
    this.cpuField = new WaveField({ ...options, gridSize: options.gridSize ?? cpuGridSizeFor(computeGridSize) })
    this.meanSquareSlopes = this.field.cascades.map(() => uniform(0) as UniformNode<'float', number>)
    // Deep water's response until a sea state comes: no cascade feels the bottom.
    this.cascadeDepthSpectra = this.field.cascades.map(
      cascade => uniform(new Vector4(cascade.windMeanWavenumber, cascade.swellMeanWavenumber, 0, 0)) as UniformNode<'vec4', Vector4>,
    )
    this.texelSizes = this.field.cascades.map(cascade => uniform(cascade.lengthMeters / this.field.gridSize) as UniformNode<'float', number>)
    this.surfaceSampler = texture(this.field.texture)
    // Until the GPU writes them, no fold: zeros, one texel per cascade.
    const layers = this.field.cascades.length

    this.foamPatternTexture = createFoamTexture()
    this.foamPatternSampler = texture(this.foamPatternTexture)
    this.emptyFold = new DataArrayTexture(new Uint16Array(4 * layers), 1, 1, layers)
    this.emptyFold.format = RGBAFormat
    this.emptyFold.type = HalfFloatType
    // The GPU's sampling, which shaders built before the swap keep: filtered and repeating.
    this.emptyFold.wrapS = RepeatWrapping
    this.emptyFold.wrapT = RepeatWrapping
    this.emptyFold.minFilter = LinearFilter
    this.emptyFold.magFilter = LinearFilter
    this.emptyFold.generateMipmaps = false
    this.emptyFold.needsUpdate = true
    this.foldSampler = texture(this.emptyFold)
    this.foamSampler = texture(this.emptyFold)
  }

  /** Sets the share of the sea white with whitecaps (`whitecapCoverage`): the drawn foam covers as much. */
  setWhitecapCoverage(coverage: number): void {
    this.whitecapCoverage.value = coverage
    this.whitecapScore.value = inverseStandardNormal(coverage * WAVE_BREAKING_SHARE)
    if (this.computeField !== null) this.computeField.breakingScore.value = this.whitecapScore.value
  }

  /**
   * Sets the sea surface's whole slope variance (Cox & Munk's, from the wind): what the cascades do not draw, ripples
   * finer than the smallest, is drawn near the camera as detail (`WAVE_DETAIL_SCALES`), and stands as roughness beyond.
   */
  setSurfaceMeanSquareSlope(meanSquareSlope: number): void {
    this.surfaceMeanSquareSlope = meanSquareSlope
    this.useField(this.computeSpectrum ?? this.field)
  }

  /**
   * Sets the wind the foam follows: its speed in metres per second and where it blows from, degrees clockwise from north.
   * The waves steepen with it (`choppinessForWind`), the foam is blown into streaks along it from a near gale (beyond
   * 8 m/s, as Beaufort 8 describes), and spume tears off the crests from about 15 m/s.
   */
  setWind(windSpeedMetersPerSecond: number, windDirectionDegrees: number): void {
    this.choppiness.value = choppinessForWind(windSpeedMetersPerSecond)
    if (this.computeField !== null) this.computeField.choppiness.value = this.choppiness.value

    const towards = ((windDirectionDegrees + 180) * Math.PI) / 180

    this.downwind.value.set(Math.sin(towards), Math.cos(towards))
    this.foamDriftMetersPerSecond.copy(this.downwind.value).multiplyScalar(windSpeedMetersPerSecond * WAVE_FOAM_WIND_DRIFT_SHARE)
    this.computeField?.foamDriftMetersPerSecond.copy(this.foamDriftMetersPerSecond)
    this.streakStretch.value = 1 + Math.max(windSpeedMetersPerSecond - 8, 0) * WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND
    this.spume.value = Math.min(Math.max((windSpeedMetersPerSecond - 15) / 10, 0), 1)
  }

  /**
   * Changes what the waves cost while they run: a new `computeGridSize` restarts the GPU's simulation at that size on the
   * next update and resizes the CPU's (`cpuGridSizeFor`), `framesPerSimulationStep` applies at once on either, and
   * `detail` to the shaders built from now on (those built keep theirs).
   */
  setLevel({
    computeGridSize = this.computeGridSize,
    framesPerSimulationStep = this.framesPerSimulationStep,
    detail = this.detail,
  }: Pick<WaveSurfaceOptions, 'computeGridSize' | 'framesPerSimulationStep' | 'detail'>): void {
    checkComputeGridSize(computeGridSize)
    checkFramesPerSimulationStep(framesPerSimulationStep)
    if (computeGridSize !== this.computeGridSize) {
      this.computeGridSize = computeGridSize
      if (this.computeField !== null || this.pendingCompute !== null) this.stopCompute()

      if (!this.cpuGridSizeFixed) this.resizeCpuField(cpuGridSizeFor(computeGridSize))
    }

    this.framesPerSimulationStep = framesPerSimulationStep
    this.detailWeight.value = detail ? 1 : 0
  }

  /** A new CPU simulation of `gridSize` texels a side: the same seed and sea state, so its long waves stay as they were. */
  protected resizeCpuField(gridSize: number): void {
    if (gridSize === this.cpuField.gridSize) return

    const previous = this.cpuField

    this.cpuField = new WaveField({ ...this.fieldOptions, seed: previous.seed, gridSize })
    if (this.seaState !== null) this.cpuField.setSeaState(this.seaState)

    previous.dispose()
    if (this.computeField === null) {
      this.surfaceSampler.value = this.cpuField.texture
      this.useField(this.cpuField)
    }

    // The next update steps the new field at once: its texture starts empty.
    this.cpuStepped = false
  }

  /** The GPU simulation while a WebGPU renderer runs `update`; null on the CPU path (WebGL2). */
  get compute(): WaveComputeField | null {
    return this.computeField
  }

  /** True while the GPU simulation's shaders compile in the background (the CPU's waves draw meanwhile). */
  get computeCompiling(): boolean {
    return this.pendingCompute !== null
  }

  /**
   * The waves' clock, seconds. It advances with every `update`; set it (with the same seed) to show the same sea on
   * several devices at once, for example from a shared server time.
   */
  get timeSeconds(): number {
    return this.timeSecondsValue
  }

  set timeSeconds(value: number) {
    if (!Number.isFinite(value)) throw new Error(`WaveSurface: timeSeconds must be a finite number, got ${value}.`)

    this.timeSecondsValue = value
  }

  /** The seed of the waves' random phases: the same seed, sea state and time draw the same sea everywhere. */
  get seed(): number {
    return this.field.seed
  }

  /** Draws another sea from `seed` (any integer), in the same sea state. */
  setSeed(seed: number): void {
    if (seed === this.field.seed) return

    this.cpuStepped = false
    this.field.setSeed(seed)
    this.computeSpectrum?.setSeed(seed)
    this.pendingCompute?.spectrum.setSeed(seed)
    this.useField(this.computeSpectrum ?? this.field)
  }

  setSeaState(options: SeaStateOptions): void {
    // The same sea (a setting that left the waves as they were): nothing to compute again.
    if (this.seaState !== null && sameSeaState(this.seaState, options)) return

    this.seaState = { ...options, swell: options.swell === undefined || options.swell === null ? options.swell : { ...options.swell } }
    // The CPU's texture shows the new sea on the next update, with the roughness that already follows it.
    this.cpuStepped = false
    this.field.setSeaState(options)
    if (this.computeSpectrum === null) this.useField(this.field)

    if (this.computeSpectrum === null && this.pendingCompute === null) return

    // The GPU's larger spectrum follows on the next update (`followSeaState`).
    this.computeSeaStateStale = true
  }

  /**
   * Brings the GPU's spectrum, and the uniforms read from it, to the last sea state set: `update` does, once a frame
   * however many came since. Call it where `update` is skipped (the flat map) for the gloss to follow.
   */
  followSeaState(): void {
    if (!this.computeSeaStateStale) return

    this.computeSeaStateStale = false
    if (this.seaState === null) return

    this.computeSpectrum?.setSeaState(this.seaState)
    this.pendingCompute?.spectrum.setSeaState(this.seaState)
    this.useField(this.computeSpectrum ?? this.field)
  }

  /** Points the uniforms at the simulation drawn now: its texel sizes, slope variances and depth responses. */
  protected useField(field: WaveField): void {
    let drawn = 0
    const heightVariance = field.cascades.reduce((sum, cascade) => sum + cascade.heightVariance, 0)

    field.cascades.forEach((cascade, index) => {
      this.meanSquareSlopes[index]!.value = cascade.meanSquareSlope
      this.texelSizes[index]!.value = cascade.lengthMeters / field.gridSize
      const heightShare = heightVariance > 0 ? cascade.heightVariance / heightVariance : 0

      this.cascadeDepthSpectra[index]!.value.set(cascade.windMeanWavenumber, cascade.swellMeanWavenumber, cascade.swellShare, heightShare)
      drawn += cascade.meanSquareSlope
    })
    this.unresolvedMeanSquareSlope.value = Math.max(this.surfaceMeanSquareSlope - drawn, 0)
  }

  /**
   * Advances the waves and lays the plane under the camera. `earth` is the object whose frame is ECEF. With a WebGPU
   * `renderer` the simulation runs on the GPU (and draws foam); without one, or on WebGL2, on the CPU. Returns false,
   * doing nothing, when the camera is too high for any wave to show (`WAVE_MAXIMUM_CAMERA_HEIGHT_METERS`).
   */
  update(deltaSeconds: number, camera: Camera, earth: Object3D, renderer?: WebGPURenderer): boolean {
    this.timeSecondsValue += deltaSeconds
    // Before the height test: the far sea's gloss follows the spectrum too.
    this.followSeaState()
    const cameraWorld = scratchCamera.setFromMatrixPosition(camera.matrixWorld)
    const cameraEarth = scratchCameraEarth.copy(cameraWorld).applyMatrix4(scratchMatrix.copy(earth.matrixWorld).invert())
    const { latitude, height } = geodeticLatitudeAndHeight(cameraEarth)

    this.cameraHeightAboveSeaMeters = height - this.seaLevelMeters
    this.cameraHeightMeters = height
    this.cameraLatitudeRadians = latitude
    this.cameraLongitudeRadians = Math.atan2(cameraEarth.y, cameraEarth.x)
    const climb = Math.min(Math.max((this.cameraHeightAboveSeaMeters / WAVE_MAXIMUM_CAMERA_HEIGHT_METERS - 0.6) / 0.3, 0), 1)

    this.farWeight.value = this.weight.value * (1 - climb * climb * (3 - 2 * climb))
    if (height > WAVE_MAXIMUM_CAMERA_HEIGHT_METERS) return false

    const webgpu = renderer !== undefined && isWebGPUBackend(renderer)
    let starting = false

    if (webgpu && this.computeField === null) {
      // Built at once, drawn once its shaders compiled in the background: the CPU's waves stand in meanwhile.
      const pending = (this.pendingCompute ??= this.createCompute())

      if (this.computeCompilation.ready(renderer, pending.field.computeNodes)) {
        this.pendingCompute = null
        this.startCompute(pending.spectrum, pending.field)
        starting = true
      }
    } else if (!webgpu && (this.computeField !== null || this.pendingCompute !== null)) {
      // No WebGPU (or another renderer took over): back to the CPU, stepping as often as the GPU would.
      this.stopCompute()
    }

    if (webgpu && this.computeField !== null) {
      // Every `framesPerSimulationStep` updates: the textures hold the sea meanwhile, as fixed on the plane as ever.
      if (starting || ++this.framesSinceStep >= this.framesPerSimulationStep) {
        this.framesSinceStep = 0
        this.computeField.update(renderer, this.timeSecondsValue)
      }
    } else if (!this.cpuStepped || ++this.framesSinceStep >= this.framesPerSimulationStep) {
      this.framesSinceStep = 0
      this.cpuStepped = true
      this.cpuField.update(this.timeSecondsValue)
    }

    this.followCamera(cameraWorld, cameraEarth, earth)
    const forward = camera.getWorldDirection(scratchForward).transformDirection(scratchMatrix)

    this.directionToPlane(forward, this.cameraForward)

    return true
  }

  /** The GPU simulation at `computeGridSize`, for the seed and sea state drawn now, not drawn yet (`startCompute`). */
  protected createCompute(): { spectrum: WaveField; field: WaveComputeField } {
    const spectrum = new WaveField({ ...this.fieldOptions, seed: this.field.seed, gridSize: this.computeGridSize })

    if (this.seaState !== null) spectrum.setSeaState(this.seaState)

    return { spectrum, field: new WaveComputeField(spectrum) }
  }

  /** Moves the simulation to the GPU, its shaders compiled: the shaders already built sample its textures from now on. */
  protected startCompute(spectrum: WaveField, compute: WaveComputeField): void {
    this.computeSpectrum = spectrum
    this.computeField = compute
    this.useField(spectrum)
    this.surfaceSampler.value = compute.surfaceTexture
    this.foldSampler.value = compute.foldTexture
    this.foamSampler.value = compute.foamTexture
    this.slopeFiltering.value = 1
    compute.breakingScore.value = this.whitecapScore.value
    compute.choppiness.value = this.choppiness.value
    compute.foamDriftMetersPerSecond.copy(this.foamDriftMetersPerSecond)
    this.foamFromWaves.value = 1
  }

  /** Moves the simulation back to the CPU and frees the GPU's. */
  protected stopCompute(): void {
    this.surfaceSampler.value = this.field.texture
    this.foldSampler.value = this.emptyFold
    this.foamSampler.value = this.emptyFold
    this.slopeFiltering.value = 0
    this.foamFromWaves.value = 0
    this.computeField?.dispose()
    this.computeField = null
    this.computeSpectrum?.dispose()
    this.computeSpectrum = null
    const pending = this.pendingCompute

    if (pending !== null) {
      this.computeCompilation.afterCompile(() => {
        pending.field.dispose()
        pending.spectrum.dispose()
      })
    }

    this.pendingCompute = null
    this.computeCompilation.reset()
    this.cpuStepped = false
    this.useField(this.field)
  }

  protected followCamera(cameraWorld: Vector3, cameraEarth: Vector3, earth: Object3D): void {
    const anchor = this.anchorEarthCenteredMeters

    if (anchor === null || horizontalDistance(cameraEarth, anchor, this.anchorUp) > REANCHOR_DISTANCE_METERS) {
      this.anchorEarthCenteredMeters = cameraEarth.clone()
      const { east, north, up } = eastNorthAt(cameraEarth)

      this.anchorEast.copy(east)
      this.anchorNorth.copy(north)
      this.anchorUp.copy(up)
      this.layPlaneFrame(cameraEarth)
    } else if (this.laidSeaLevelMeters !== this.seaLevelMeters) {
      this.layPlaneFrame(anchor)
    }

    this.east.value.copy(this.anchorEast).transformDirection(earth.matrixWorld)
    this.north.value.copy(this.anchorNorth).transformDirection(earth.matrixWorld)
    // Both in 64-bit: the difference is small near the anchor, so it survives the shader's 32-bit floats.
    this.cameraFromAnchor.value.copy(cameraWorld).sub(scratchAnchor.copy(this.anchorEarthCenteredMeters!).applyMatrix4(earth.matrixWorld))
    const fromAnchor = scratchOffset.copy(cameraEarth).sub(this.anchorEarthCenteredMeters!)

    this.cameraPlane.value.set(fromAnchor.dot(this.anchorEast), fromAnchor.dot(this.anchorNorth))
    this.cameraPlaneHeight.value = scratchOffset.copy(cameraEarth).sub(scratchOrigin.setFromMatrixPosition(this.planeFrame)).dot(this.anchorUp)
  }

  /** Lays the plane's frame at sea level under the anchor, with the Earth's curvature there. */
  protected layPlaneFrame(anchor: Vector3): void {
    const { latitude, height } = geodeticLatitudeAndHeight(anchor)
    const origin = scratchOrigin.copy(anchor).addScaledVector(this.anchorUp, this.seaLevelMeters - height)

    this.planeFrame.makeBasis(this.anchorEast, this.anchorNorth, this.anchorUp).setPosition(origin)
    this.curvatureRadiusMeters = Math.sqrt(meridianRadiusOfCurvatureMeters(latitude) * primeVerticalRadiusOfCurvatureMeters(latitude))
    this.laidSeaLevelMeters = this.seaLevelMeters
    this.anchorVersion++
  }

  /**
   * The waves at the fragment of a surface lying on the sea (the terrain), from its camera-relative position: the plane
   * coordinates follow from it, and each cascade fades by the fragment's footprint. `where`, from the plane coordinates,
   * says where waves may be drawn at all: elsewhere (land, a surface another one covers) nothing is sampled.
   */
  createNodes(where?: (plane: Node<'vec2'>) => Node<'bool'>): WaveSurfaceNodes {
    const plane = this.fragmentPlane()

    return this.sampleWaves(plane, where?.(plane))
  }

  /** Where the fragment of a surface lying on the sea (the terrain) lies on the plane, from its camera-relative position. */
  fragmentPlane(): Node<'vec2'> {
    const offset = cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.add(this.cameraFromAnchor)

    return vec2(offset.dot(this.east), offset.dot(this.north)) as unknown as Node<'vec2'>
  }

  /**
   * The waves at a point of the plane (metres east and north of the anchor), in a fragment shader: each cascade read at
   * the mip level of the fragment's footprint on the plane, the slope variance inside the pixel given back to the
   * roughness (on the CPU path, faded out where the footprint covers several of its texels). Only where the waves show (on, and near
   * enough for the largest cascade) and `where` holds does it sample anything: elsewhere the fragment skips the work,
   * with no slope and the whitecap share as foam. With `depthMeters`, the water's depth there, each cascade's slopes
   * scale by its `depthWeights`, at most 1: the long waves flatten over the shallows as the mesh's do, and the swell's
   * shoaling, which the mesh caps by its breaking, never steepens them past deep water's.
   */
  sampleWaves(plane: Node<'vec2'>, where?: Node<'bool'>, depthMeters?: Node<'float'>): WaveSurfaceNodes {
    // Metres a pixel spans on the plane, and its derivatives: taken here, where every pixel runs, as the branch below
    // may not run for its neighbours.
    const footprint = max(fwidth(plane.x), fwidth(plane.y)) as unknown as Node<'float'>
    const gradients: PlaneGradients = { x: dFdx(plane) as unknown as Node<'vec2'>, y: dFdy(plane) as unknown as Node<'vec2'> }
    // Past twice the largest cascade's texel every cascade has faded out, or on the GPU path all but the largest, read
    // filtered on its own (`computeFarWaves`) until its waves are lost in the roughness too: nothing to sample beyond.
    const visible = this.weight.greaterThan(0).and(footprint.lessThan(this.texelSizes[0]!.mul(2)))
    const condition = where === undefined ? visible : visible.and(where)
    const farVisible = this.farWeight
      .greaterThan(0)
      .and(this.slopeFiltering.greaterThan(0.5))
      .and(footprint.lessThan(this.texelSizes[0]!.mul(2 ** WAVE_FILTERED_FADE_LEVELS[1])))
    const farCondition = where === undefined ? farVisible : farVisible.and(where)
    // Slope east and north, the slope variance drawn and the foam, then the bubbles; without waves, the whitecap share
    // spread evenly as foam, and no bubbles.
    const sampled = Fn(() => {
      const result = vec4(0, 0, 0, this.whitecapCoverage).toVar()
      const bubbles = float(0).toVar()
      // The footprint the mip levels follow, as the hardware takes it (the longer of the pixel's two steps on the
      // plane): declared before the branch, so every pixel of a quad takes it.
      const mipFootprint = max(gradients.x.length(), gradients.y.length()).toVar() as unknown as Node<'float'>

      If(condition, () => {
        const waves = this.computeWaves(plane, footprint, mipFootprint, gradients, depthMeters)

        result.assign(waves.packed)
        bubbles.assign(waves.bubbles)
      }).ElseIf(farCondition, () => {
        result.assign(this.computeFarWaves(plane, footprint, mipFootprint, depthMeters))
      })

      return WaveSamplesStruct(result, bubbles)
    })() as unknown as { toVar(): { get(member: 'packed'): Node<'vec4'>; get(member: 'bubbles'): Node<'float'> } }
    const samples = sampled.toVar()
    const packed = samples.get('packed')

    return {
      plane,
      slope: packed.xy as unknown as Node<'vec2'>,
      resolvedMeanSquareSlope: packed.z as unknown as Node<'float'>,
      east: this.east as unknown as Node<'vec3'>,
      north: this.north as unknown as Node<'vec3'>,
      foam: packed.w as unknown as Node<'float'>,
      bubbles: samples.get('bubbles'),
    }
  }

  /**
   * Foam of a density (0 to 1) broken into the foam's bubbly patches at a point of the plane, in a fragment shader, as
   * the whitecaps are: thin foam clears into a web, then wisps; far away, the density itself. Without `detail`, the
   * density as given. Call it where every pixel runs (it takes the plane's derivatives).
   */
  patternFoam(plane: Node<'vec2'>, density: Node<'float'>): Node<'float'> {
    const footprint = max(fwidth(plane.x), fwidth(plane.y)) as unknown as Node<'float'>
    const gradients: PlaneGradients = { x: dFdx(plane) as unknown as Node<'vec2'>, y: dFdy(plane) as unknown as Node<'vec2'> }

    return Fn(() => {
      const foam = float(density).toVar()

      If(this.detailWeight.greaterThan(0.5), () => {
        foam.assign(this.foamPattern(plane, footprint, density, gradients))
      })

      return foam
    })() as unknown as Node<'float'>
  }

  /**
   * The waves at a point of the plane, packed (slope east and north, the slope variance drawn, the foam), and the bubbles
   * under the surface, inside a branch: textures read at an explicit level (each cascade's from `mipFootprint`, metres),
   * or by the gradients taken before it.
   */
  protected computeWaves(
    plane: Node<'vec2'>,
    footprint: Node<'float'>,
    mipFootprint: Node<'float'>,
    gradients: PlaneGradients,
    depthMeters?: Node<'float'>,
  ): { packed: Node<'vec4'>; bubbles: Node<'float'> } {
    const depthWeights = depthMeters === undefined ? undefined : this.depthWeights(depthMeters).map(weight => min(weight, 1) as unknown as Node<'float'>)
    // With the textures filtered, every cascade stays to the edge of this branch (the largest cascade's fade), its
    // variance moving to the roughness texel by texel; the largest carries on past it (`computeFarWaves`).
    const edgeFade = this.cascadeFade(0, footprint).toVar() as unknown as Node<'float'>
    let slope: Node = vec2(0)
    // ∂Dx/∂x, ∂Dy/∂y and ∂Dx/∂y of the displacement, summed over the cascades.
    let stretch: Node = vec2(0)
    let shear: Node = float(0)
    // The foam the cascades' crests left, and the bubbles they drove under, weighted by the slope variance each brings
    // here (`present`), drawn or filtered.
    let left: Node = float(0)
    let bubbles: Node = float(0)
    let present: Node = float(0)
    let resolved: Node = float(0)
    let total: Node = float(0)

    this.field.cascades.forEach((cascade, index) => {
      // The foam's fade, and the slopes': the same but for the largest cascade's, which filtered goes on past this branch.
      const fade = mix(this.cascadeFade(index, footprint), edgeFade, this.slopeFiltering).toVar() as unknown as Node<'float'>
      // Filtered, the largest cascade's slopes carry on into `computeFarWaves` at `farWeight`: the same here, so no seam.
      const slopeFade = index === 0 ? (mix(fade, this.farWeight, this.slopeFiltering) as unknown as Node<'float'>) : fade
      // The depth scales the cascade's waves, so their slopes and the displacement's derivatives; the variance it takes
      // away is gone from the sea, not left to the roughness, so the variance drawn keeps the fade alone.
      const depthWeight = depthWeights?.[index]
      const shaped = this.weighted(slopeFade, depthWeight)
      const { surface, foamAndShear, drawnMeanSquareSlope } = this.sampleFilteredCascade(index, plane, mipFootprint, slopeFade, depthWeight)

      slope = (slope as Node<'vec2'>).add(surface.xy.mul(shaped))
      stretch = (stretch as Node<'vec2'>).add(surface.zw.mul(shaped))
      shear = (shear as Node<'float'>).add(foamAndShear.y.mul(shaped))
      resolved = (resolved as Node<'float'>).add(drawnMeanSquareSlope)
      const brought = this.meanSquareSlopes[index]!.mul(fade.mul(fade))

      present = (present as Node<'float'>).add(brought)
      left = (left as Node<'float'>).add(foamAndShear.x.mul(brought))
      bubbles = (bubbles as Node<'float'>).add(foamAndShear.z.mul(brought))
      total = (total as Node<'float'>).add(this.meanSquareSlopes[index]!)
    })
    const stretched = stretch as Node<'vec2'>
    const sheared = shear as Node<'float'>
    const lambda = this.choppiness
    const jacobian = float(1)
      .sub(stretched.x.mul(lambda))
      .mul(float(1).sub(stretched.y.mul(lambda)))
      .sub(sheared.mul(sheared).mul(lambda.mul(lambda)))
    // The Jacobian's spread here (first order): λ σ, σ² the slope variance drawn. Foam below 1 + λ z σ, softly.
    const spread = sqrt(max(resolved as Node<'float'>, 0)).mul(lambda)
    const threshold = float(1).add(spread.mul(this.whitecapScore))
    const edge = spread.mul(0.25).add(1e-4)
    const breaking = float(1).sub(smoothstep(threshold.sub(edge), threshold.add(edge), jacobian))
    // Spume: in a strong gale the wind tears the breaking crests into spray, whitening the steep faces around them too.
    const spumeThreshold = float(1).add(spread.mul(this.whitecapScore.add(WAVE_SPUME_REACH)))
    const spume = float(1)
      .sub(smoothstep(threshold, spumeThreshold.add(edge), jacobian))
      .mul(this.spume)
      .mul(WAVE_SPUME_OPACITY)
    // The close-up ripples and the foam's cells only with `detail`: skipped, not just weighted away, without it.
    const detailSlope = vec2(0).toVar()
    const detailMeanSquareSlope = float(0).toVar()

    If(this.detailWeight.greaterThan(0.5), () => {
      const ripples = this.sampleDetail(plane, footprint)

      detailSlope.assign(ripples.slope)
      detailMeanSquareSlope.assign(ripples.meanSquareSlope)
    })
    // Crests breaking now, and the foam left where they broke, fading.
    const lingering = (left as Node<'float'>).div(max(present as Node<'float'>, 1e-8))
    // The foam left behind is blown into streaks along the wind; fresh breakers stay whole.
    const density = max(max(breaking, spume), lingering.mul(this.foamStreaks(plane, footprint, gradients)))
    // Where the waves fade out, their foam gives way to the whitecap share spread evenly.
    const drawnShare = (present as Node<'float'>).div(max(total as Node<'float'>, 1e-8)).mul(this.foamFromWaves)
    const patterned = float(density as Node<'float'>).toVar()

    If(this.detailWeight.greaterThan(0.5), () => {
      patterned.assign(this.foamPattern(plane, footprint, density as Node<'float'>, gradients))
    })
    const foam = mix(this.whitecapCoverage, patterned, drawnShare)
    // The bubbles only where the waves are drawn: a close-up glow, faded out with them.
    const bubbleCloud = (bubbles as Node<'float'>).div(max(present as Node<'float'>, 1e-8)).mul(drawnShare)
    const totalSlope = (slope as Node<'vec2'>).add(detailSlope)

    return {
      packed: vec4(totalSlope, (resolved as Node<'float'>).add(detailMeanSquareSlope), foam) as unknown as Node<'vec4'>,
      bubbles: bubbleCloud as unknown as Node<'float'>,
    }
  }

  /**
   * A cascade read at the mip level of `mipFootprint` (metres; level 0 on the CPU path, whose texture has no mips), inside
   * a branch: its surface and foam texels, and the slope variance its slopes draw there, `fade` and `depthWeight` applied
   * as to its slopes: its whole less what the filtered slopes leave inside the pixel (`filteredSlopeVarianceNode`),
   * which the roughness takes. The foam texture's moments are 0 on the CPU path: the variance drawn is then the faded whole.
   */
  protected sampleFilteredCascade(
    index: number,
    plane: Node<'vec2'>,
    mipFootprint: Node<'float'>,
    fade: Node<'float'>,
    depthWeight: Node<'float'> | undefined,
  ): { surface: Node<'vec4'>; foamAndShear: Node<'vec4'>; drawnMeanSquareSlope: Node<'float'> } {
    const filtered = (texelMeters: Node<'float'>) => cascadeMipLevelNode(mipFootprint, texelMeters).mul(this.slopeFiltering).toVar() as unknown as Node<'float'>
    const { first, second, weights } = this.cascadeCopies(index, plane, (uv, copy) => {
      const level = copy === 0 ? filtered(this.texelSizes[index]!) : filtered(this.texelSizes[index]!.mul(WAVE_TILE_VARIATION_SCALE))
      // The foam, the shear ∂Dx/∂y and the slopes' mean square share a texture: two reads a copy, not three.
      const surface = this.surfaceSampler.sample(uv).depth(int(index)).level(level) as unknown as Node<'vec4'>
      const foam = this.foamSampler.sample(uv).depth(int(index)).level(level) as unknown as Node<'vec4'>

      return { surface, foam, level }
    })
    const a = weights.x
    const b = weights.y
    const aa = a.mul(a)
    const bb = b.mul(b)
    // The share of the cascade's slope variance the mix keeps (1 with the first copy alone, 1 / scale² with the second).
    const kept = aa.add(bb)
    // Slopes and their derivatives mix as the weights, mean squares as their squares; the foam's and the bubbles'
    // densities as the copies' shares of the area, which those squares give once summed to 1 (`tileVariation.ts`).
    const surface = first.surface.mul(a).add(second.surface.mul(b)) as unknown as Node<'vec4'>
    const firstShare = aa.div(kept)
    const secondShare = bb.div(kept)
    const foamAndShear = vec4(
      first.foam.x.mul(firstShare).add(second.foam.x.mul(secondShare)),
      first.foam.y.mul(a).add(second.foam.y.mul(b)),
      first.foam.z.mul(firstShare).add(second.foam.z.mul(secondShare)),
      first.foam.w.mul(aa).add(second.foam.w.mul(bb)),
    ) as unknown as Node<'vec4'>
    const hiddenOf = (copy: { surface: Node<'vec4'>; foam: Node<'vec4'>; level: Node<'float'> }) =>
      filteredSlopeVarianceNode(copy.foam.w as unknown as Node<'float'>, copy.surface.xy as unknown as Node<'vec2'>, copy.level)
    const hidden = hiddenOf(first).mul(aa).add(hiddenOf(second).mul(bb))
    const hiddenShaped = depthWeight === undefined ? hidden : hidden.mul(depthWeight.mul(depthWeight))
    // What the mix leaves out of the cascade's slopes is not drawn either: the roughness takes it, as what filtering hides.
    const drawn = this.meanSquareSlopes[index]!.mul(kept).sub(hiddenShaped).mul(fade.mul(fade))

    return { surface, foamAndShear, drawnMeanSquareSlope: drawn as unknown as Node<'float'> }
  }

  /**
   * The waves past the near branch of `sampleWaves`, on the GPU path, packed as `computeWaves` packs them: the largest
   * cascade alone, filtered, as the others have long given all their slopes to the roughness, fading out between levels
   * `WAVE_FILTERED_FADE_LEVELS` of its mip chain by `footprint` (as `sampleWaves` stops by it), where it nearly has
   * too. Two reads; the foam is the whitecap share spread evenly, as beyond the waves.
   */
  protected computeFarWaves(plane: Node<'vec2'>, footprint: Node<'float'>, mipFootprint: Node<'float'>, depthMeters?: Node<'float'>): Node<'vec4'> {
    const texelMeters = this.texelSizes[0]!
    const fade = float(1)
      .sub(smoothstep(texelMeters.mul(2 ** WAVE_FILTERED_FADE_LEVELS[0]), texelMeters.mul(2 ** WAVE_FILTERED_FADE_LEVELS[1]), footprint))
      .mul(this.farWeight) as unknown as Node<'float'>
    const depthWeight =
      depthMeters === undefined
        ? undefined
        : (min(cascadeDepthWeightNode(this.cascadeDepthSpectra[0] as unknown as Node<'vec4'>, depthMeters), 1) as unknown as Node<'float'>)
    const { surface, drawnMeanSquareSlope } = this.sampleFilteredCascade(0, plane, mipFootprint, fade, depthWeight)

    return vec4(surface.xy.mul(this.weighted(fade, depthWeight)), drawnMeanSquareSlope, this.whitecapCoverage) as unknown as Node<'vec4'>
  }

  /**
   * The ripples finer than the smallest cascade, near the camera: its texture read again shrunk by each of
   * `WAVE_DETAIL_SCALES` and turned, scaled so that together they carry the slope variance the cascades leave out. Each
   * fades as a cascade does, by its own texels; the variance drawn comes back with them, for the roughness to give up.
   */
  protected sampleDetail(plane: Node<'vec2'>, footprint: Node<'float'>): { slope: Node<'vec2'>; meanSquareSlope: Node<'float'> } {
    const last = this.field.cascades.length - 1
    const lengthMeters = this.field.cascades[last]!.lengthMeters
    const share = this.unresolvedMeanSquareSlope.div(WAVE_DETAIL_SCALES.length)
    const gain = sqrt(share.div(max(this.meanSquareSlopes[last]!, 1e-8)))
    let slope: Node = vec2(0)
    let drawn: Node = float(0)

    WAVE_DETAIL_SCALES.forEach((scale, index) => {
      const angle = WAVE_DETAIL_ANGLES_RADIANS[index]!
      const cosine = Math.cos(angle)
      const sine = Math.sin(angle)
      const turned = vec2(plane.x.mul(cosine).sub(plane.y.mul(sine)), plane.x.mul(sine).add(plane.y.mul(cosine)))
      const texelMeters = this.texelSizes[last]!.div(scale)
      const fade = float(1)
        .sub(smoothstep(texelMeters.mul(0.75), texelMeters.mul(2), footprint))
        .mul(this.weight)
      const sampled = this.surfaceSampler
        .sample(turned.mul(scale / lengthMeters))
        .depth(int(last))
        .level(float(0)).xy
      // The slope found in the turned frame, turned back.
      const back = vec2(sampled.x.mul(cosine).add(sampled.y.mul(sine)), sampled.y.mul(cosine).sub(sampled.x.mul(sine)))

      slope = (slope as Node<'vec2'>).add(back.mul(gain.mul(fade)))
      drawn = (drawn as Node<'float'>).add(share.mul(fade.mul(fade)))
    })

    return { slope: slope as Node<'vec2'>, meanSquareSlope: drawn as Node<'float'> }
  }

  /**
   * How much each cascade's waves are scaled in water `depthMeters` deep, against deep water, before they break
   * (`cascadeDepthWeight`): the long waves feel the bottom where it is shallower than about half their wavelength, the
   * short chop runs on. Exactly 1 in deep water (`WAVE_UNKNOWN_DEPTH_METERS` where nothing gives the depth). Its
   * swell's shoaling makes it more than 1 in the shallows: cap the sea's height by its breaking (`depthShapedHeightRatio`).
   */
  depthWeights(depthMeters: Node<'float'>): Node<'float'>[] {
    return this.cascadeDepthSpectra.map(spectrum => cascadeDepthWeightNode(spectrum as unknown as Node<'vec4'>, depthMeters))
  }

  /** The share of the sea's significant wave height left by the cascades' `depthWeights`: `√(Σ wᵢ² vᵢ)`, vᵢ their shares of its variance. */
  depthShapedHeightRatio(weights: readonly Node<'float'>[]): Node<'float'> {
    let variance: Node = float(0)

    weights.forEach((weight, index) => {
      variance = (variance as Node<'float'>).add(weight.mul(weight).mul(this.cascadeDepthSpectra[index]!.w))
    })

    return sqrt(variance as Node<'float'>) as unknown as Node<'float'>
  }

  /**
   * The surface's displacement at a point of the plane, in a vertex shader: east and north (the choppy waves' pull
   * towards the crests, -λ D) and up (the height), metres. Each cascade fades where `spacingMeters` (the vertices'
   * spacing) covers several of its texels, so a coarse mesh does not alias the short waves, and scales by its
   * `depthWeights` when given. Zero on the CPU path, which transforms neither.
   */
  sampleDisplacement(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec3'> {
    let displacement: Node = vec3(0)

    this.field.cascades.forEach((_, index) => {
      const fade = this.weighted(this.cascadeFade(index, spacingMeters), depthWeights?.[index])
      // The second copy is the same sea scaled up: its displacements scale with it (`tileVariation.ts`).
      const { first, second, weights } = this.cascadeCopies(index, plane, uv => this.foldSampler.sample(uv).depth(int(index)).level(float(0)))
      const fold = first.mul(weights.x).add(second.mul(weights.y.mul(WAVE_TILE_VARIATION_SCALE)))

      displacement = (displacement as Node<'vec3'>).add(vec3(fold.z.mul(this.choppiness.negate()), fold.w.mul(this.choppiness.negate()), fold.y).mul(fade))
    })

    return (displacement as Node<'vec3'>).mul(this.foamFromWaves) as unknown as Node<'vec3'>
  }

  /**
   * The surface's slopes (east, north) at a point of the plane, outside a fragment shader: each cascade fades where
   * `spacingMeters` covers several of its texels, and scales by its `depthWeights` when given, as in `sampleDisplacement`.
   */
  sampleSlope(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec2'> {
    let slope: Node = vec2(0)

    this.field.cascades.forEach((_, index) => {
      const fade = this.weighted(this.cascadeFade(index, spacingMeters), depthWeights?.[index])

      slope = (slope as Node<'vec2'>).add(this.sampleCascadeSlope(index, plane).mul(fade))
    })

    return slope as Node<'vec2'>
  }

  /**
   * How the waves curve over a point of the seafloor: the Laplacian of their height (∂²h/∂x² + ∂²h/∂y², per metre),
   * what focuses sunlight into caustics, where the surface sent the light that lands at `plane`. A ray through a surface
   * of slope s lands `displacementPerSlopeMeters` × s along the plane from where it crossed it (the caustics' focusing
   * times the depth), so the curvature is read back there, one step from the slope at `plane`: without that step, the
   * bright foci, which gather light from wide stretches of the surface, would be drawn as wide as those stretches.
   *
   * It comes from the slopes of the shortest cascades, where curvature lives (it grows as the square of the
   * wavenumber), differenced over `baselineMeters` (at least a texel), which smooths away the waves shorter than it;
   * each cascade fades out where the baseline passes a sixteenth of its tile. The two shortest with `detail`, the
   * shortest alone without: four reads a cascade (eight but for the smallest, read as two copies), at an explicit level, so callable inside a branch.
   */
  sampleCurvature(plane: Node<'vec2'>, baselineMeters: Node<'float'>, displacementPerSlopeMeters: Node<'float'>): Node<'float'> {
    const cascades = this.field.cascades
    const curvatureOf = (index: number): Node<'float'> => {
      const lengthMeters = cascades[index]!.lengthMeters
      const step = max(baselineMeters, this.texelSizes[index]!)
      const sample = (point: Node<'vec2'>): Node<'vec2'> => this.sampleCascadeSlope(index, point)
      const landing = sample(plane)
      const source = plane.sub(landing.xy.mul(displacementPerSlopeMeters.mul(this.weight))) as unknown as Node<'vec2'>
      const here = sample(source)
      const east = sample(source.add(vec2(step, 0)) as unknown as Node<'vec2'>)
      const north = sample(source.add(vec2(0, step)) as unknown as Node<'vec2'>)
      const laplacian = east.x.sub(here.x).add(north.y.sub(here.y)).div(step)
      const fade = float(1).sub(smoothstep(lengthMeters / 16, lengthMeters / 4, step))

      return laplacian.mul(fade) as unknown as Node<'float'>
    }
    const last = cascades.length - 1

    return Fn(() => {
      const curvature = float(curvatureOf(last)).toVar()

      if (last > 0) {
        If(this.detailWeight.greaterThan(0.5).and(baselineMeters.lessThan(cascades[last - 1]!.lengthMeters / 4)), () => {
          curvature.addAssign(curvatureOf(last - 1))
        })
      }

      return curvature.mul(this.weight)
    })() as unknown as Node<'float'>
  }

  /**
   * The plane's origin in ECEF metres (at sea level under its anchor), into `target`. Null before the plane is first
   * laid. With `planeDirectionToEarth`, it places a point of the plane in ECEF: origin + east·x + north·y + up·z.
   */
  planeOrigin(target: Vector3): Vector3 | null {
    return this.anchorEarthCenteredMeters === null ? null : target.setFromMatrixPosition(this.planeFrame)
  }

  /**
   * Where a point given in ECEF metres lies on the wave plane: metres east and north of its anchor, into `target`. Null
   * before the plane is first laid (the first `update` below `WAVE_MAXIMUM_CAMERA_HEIGHT_METERS`).
   */
  planePosition(earthCentered: Vector3, target: Vector2): Vector2 | null {
    const anchor = this.anchorEarthCenteredMeters

    if (anchor === null) return null

    const offset = scratchOffset.copy(earthCentered).sub(anchor)

    return target.set(offset.dot(this.anchorEast), offset.dot(this.anchorNorth))
  }

  /** Turns a direction from ECEF into the plane's frame (x east, y north, z up, at the anchor), into `target`. */
  directionToPlane(direction: Vector3, target: Vector3): Vector3 {
    return target.set(direction.dot(this.anchorEast), direction.dot(this.anchorNorth), direction.dot(this.anchorUp))
  }

  /** Turns a direction from the plane's frame (x east, y north, z up, at the anchor) into ECEF, in place. */
  planeDirectionToEarth(direction: Vector3): Vector3 {
    const { x, y, z } = direction

    return direction.copy(this.anchorEast).multiplyScalar(x).addScaledVector(this.anchorNorth, y).addScaledVector(this.anchorUp, z)
  }

  /**
   * Bands of foam along the wind, 0 to about 2 (mean 1): the foam texture's noise stretched downwind by `streakStretch`,
   * so lingering foam lies in streaks once the wind blows them out. 1 (no streaks) at a stretch of 1, and farther than a
   * pixel per streak.
   */
  protected foamStreaks(plane: Node<'vec2'>, footprint: Node<'float'>, gradients: PlaneGradients): Node<'float'> {
    const downwind = this.downwind as unknown as Node<'vec2'>
    const across = vec2(downwind.y, downwind.x.negate())
    // Into the streaks' frame (across, along), a tile spanning two streaks (the green channel has two features a tile).
    const toStreaks = (offset: Node<'vec2'>) => vec2(offset.dot(across), offset.dot(downwind).div(this.streakStretch)).div(FOAM_STREAK_WIDTH_METERS * 2)
    const bands = this.foamPatternSampler.sample(toStreaks(plane)).grad(toStreaks(gradients.x), toStreaks(gradients.y)).y.mul(2).sub(1)
    const strength = smoothstep(1, 3, this.streakStretch).mul(float(1).sub(smoothstep(FOAM_STREAK_WIDTH_METERS * 0.25, FOAM_STREAK_WIDTH_METERS, footprint)))

    return float(1).add(bands.mul(2.2).mul(strength)).max(0) as unknown as Node<'float'>
  }

  /**
   * Foam of `density` (0 to 1) broken into bubbly cells, from the foam texture: fresh foam covers them all, thinning foam
   * opens their middles into a web, then wisps. Farther than a pixel per cell, the density itself.
   */
  protected foamPattern(plane: Node<'vec2'>, footprint: Node<'float'>, density: Node<'float'>, gradients: PlaneGradients): Node<'float'> {
    const pattern = this.foamPatternSampler.sample(plane.div(FOAM_TILE_METERS)).grad(gradients.x.div(FOAM_TILE_METERS), gradients.y.div(FOAM_TILE_METERS)).x
    const patches = smoothstep(pattern.sub(0.1), pattern.add(0.1), density)

    return mix(patches, density, smoothstep(FOAM_CELL_METERS * 0.5, FOAM_CELL_METERS * 2, footprint)) as unknown as Node<'float'>
  }

  /**
   * Cascade `index` read at a point of the plane as its two copies (`tileVariation.ts`), by `read` at each copy's
   * texture coordinates (`copy` 1 for the second, whose texels are `WAVE_TILE_VARIATION_SCALE` times larger), and the
   * weights (a, b) that mix them, a² + b² scale² = 1. The smallest cascade is read once, as both, weighted (1, 0).
   */
  protected cascadeCopies<T>(index: number, plane: Node<'vec2'>, read: (uv: Node<'vec2'>, copy: 0 | 1) => T): { first: T; second: T; weights: Node<'vec2'> } {
    const lengthMeters = this.field.cascades[index]!.lengthMeters
    const tile = plane.div(lengthMeters) as unknown as Node<'vec2'>

    // The smallest cascade alone, read once (`tileVariation.ts`): weights (1, 0), its read standing for both copies.
    if (index === this.field.cascades.length - 1) {
      const only = read(tile, 0)

      return { first: only, second: only, weights: vec2(1, 0) as unknown as Node<'vec2'> }
    }

    const secondTile = plane.div(lengthMeters * WAVE_TILE_VARIATION_SCALE).add(vec2(...WAVE_TILE_VARIATION_OFFSET)) as unknown as Node<'vec2'>

    return { first: read(tile, 0), second: read(secondTile, 1), weights: tileVariationWeightsNode(index, tile) }
  }

  /** Cascade `index`'s slopes (east, north) at a point of the plane, its two copies mixed, at level 0. */
  protected sampleCascadeSlope(index: number, plane: Node<'vec2'>): Node<'vec2'> {
    const { first, second, weights } = this.cascadeCopies(index, plane, uv => this.surfaceSampler.sample(uv).depth(int(index)).level(float(0)).xy)

    return first.mul(weights.x).add(second.mul(weights.y)) as unknown as Node<'vec2'>
  }

  /** A cascade's fade times its depth weight, when there is one. */
  protected weighted(fade: Node<'float'>, depthWeight: Node<'float'> | undefined): Node<'float'> {
    return depthWeight === undefined ? fade : (fade.mul(depthWeight) as unknown as Node<'float'>)
  }

  /**
   * 1 while a cascade's texels are well sampled at `footprint` metres, falling to 0 before it spans two of them: for
   * what reads level 0 alone (the vertices, the CPU path), where a cascade sampled sparser than that shimmers.
   */
  protected cascadeFade(index: number, footprint: Node<'float'>): Node<'float'> {
    const texelMeters = this.texelSizes[index]!

    return float(1)
      .sub(smoothstep(texelMeters.mul(0.75), texelMeters.mul(2), footprint))
      .mul(this.weight) as unknown as Node<'float'>
  }

  dispose(): void {
    this.stopCompute()
    this.field.dispose()
    this.emptyFold.dispose()
    this.foamPatternTexture.dispose()
  }
}

/**
 * How much smaller than the smallest cascade the close-up ripples are drawn: two scales that never line up, so the
 * detail does not repeat visibly. With 256 texels on the GPU, the finest texel is a few millimetres.
 */
export const WAVE_DETAIL_SCALES = [3.7, 6.3] as const
/** The detail layers' turns from the wind, radians: their own directions, as capillary ripples have. */
const WAVE_DETAIL_ANGLES_RADIANS = [0.9, 2.3] as const

/**
 * Between which levels of its mip chain the largest cascade, filtered, fades out on the GPU path (`computeFarWaves`):
 * 5 to 7, a pixel spanning 100 to 400 m at 256 texels a side, where the slope variance it leaves inside a pixel is
 * nearly all of it and the roughness alone draws the same sea.
 */
export const WAVE_FILTERED_FADE_LEVELS = [5, 7] as const

/** What `WaveSurface.sampleWaves` reads in its branch: the packed waves and the bubbles. */
const WaveSamplesStruct = /*#__PURE__*/ struct({ packed: 'vec4', bubbles: 'float' }, 'WaveSamples')

/** How long the foam's streaks grow per m/s of wind beyond 8 m/s, against their width: 5 at 18 m/s. */
export const WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND = 0.4
/** The foam streaks' width, metres: the bands foam is blown into, as seen in a gale. */
const FOAM_STREAK_WIDTH_METERS = 6
/** How far beyond the breaking crests the spume reaches, in the Jacobian's standard deviations. */
const WAVE_SPUME_REACH = 1.2
/** How white the spume is at its fullest. */
const WAVE_SPUME_OPACITY = 0.7
/** The size of the foam's bubbly cells, metres. */
const FOAM_CELL_METERS = 0.6
/** One tile of the foam texture, metres. */
const FOAM_TILE_METERS = FOAM_CELL_METERS * FOAM_TEXTURE_CELLS

const checkComputeGridSize = (computeGridSize: number): void => {
  if (!Number.isInteger(Math.log2(computeGridSize)) || computeGridSize < 16 || computeGridSize > 512) {
    throw new Error(`WaveSurface: computeGridSize must be a power of two from 16 to 512, got ${computeGridSize}.`)
  }
}

const checkFramesPerSimulationStep = (framesPerSimulationStep: number): void => {
  if (!Number.isInteger(framesPerSimulationStep) || framesPerSimulationStep < 1 || framesPerSimulationStep > 8) {
    throw new Error(`WaveSurface: framesPerSimulationStep must be a whole number from 1 to 8, got ${framesPerSimulationStep}.`)
  }
}

const isWebGPUBackend = (renderer: WebGPURenderer): boolean => {
  return (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
}

/**
 * Internal. The local east and north directions at a point given in ECEF metres, from the ellipsoid's normal there.
 * @example
 * // no-check
 * // const { east, north, up } = eastNorthAt(earthCenteredPoint) // unit vectors in ECEF
 */
export const eastNorthAt = (
  point: Vector3,
  target: { east: Vector3; north: Vector3; up: Vector3 } = { east: new Vector3(), north: new Vector3(), up: new Vector3() },
): { east: Vector3; north: Vector3; up: Vector3 } => {
  const { east, north, up } = target

  up.set(point.x / EQUATORIAL_RADIUS_METERS ** 2, point.y / EQUATORIAL_RADIUS_METERS ** 2, point.z / POLAR_RADIUS_METERS ** 2).normalize()
  east.set(-point.y, point.x, 0)
  // At a pole every direction is south: pick one.
  if (east.lengthSq() < 1e-6) east.set(0, 1, 0)

  east.normalize()
  north.crossVectors(up, east).normalize()

  return target
}

const scratchCamera = new Vector3()
const scratchOrigin = new Vector3()
const scratchCameraEarth = new Vector3()
const scratchAnchor = new Vector3()
const scratchOffset = new Vector3()
const scratchMatrix = new Matrix4()
const scratchForward = new Vector3()

const horizontalDistance = (point: Vector3, anchor: Vector3, up: Vector3): number => {
  const offset = scratchOffset.copy(point).sub(anchor)
  const vertical = offset.dot(up)

  return Math.sqrt(Math.max(offset.lengthSq() - vertical * vertical, 0))
}

const scratchEarthCentered = new Float64Array(3)
const scratchGeodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * A geographic position (WGS84 degrees, metres above the ellipsoid) in ECEF metres, into `target`.
 * @example
 * import { earthCenteredFromGeographic } from '@earthkit/water/nodes'
 * import { Vector3 } from 'three'
 *
 * const point = earthCenteredFromGeographic(0.19, 49.71, 0, new Vector3())
 */
export const earthCenteredFromGeographic = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number, target: Vector3): Vector3 => {
  geodeticToEarthCentered((longitudeDegrees * Math.PI) / 180, (latitudeDegrees * Math.PI) / 180, heightMeters, scratchEarthCentered)

  return target.set(scratchEarthCentered[0]!, scratchEarthCentered[1]!, scratchEarthCentered[2]!)
}

/**
 * Internal. Geodetic latitude (radians) and height above the WGS84 ellipsoid (metres) of an ECEF point, to the millimetre (Bowring).
 * @example
 * // no-check
 * // const { latitude, height } = geodeticLatitudeAndHeight(earthCenteredPoint) // radians, metres
 */
export const geodeticLatitudeAndHeight = (point: Vector3): { latitude: number; height: number } => {
  const { latitude, heightMeters } = earthCenteredToGeodetic(point.x, point.y, point.z, scratchGeodetic)

  return { latitude, height: heightMeters }
}

/** Whether two sea states draw the same waves. */
const sameSeaState = (a: SeaStateOptions, b: SeaStateOptions): boolean => {
  if (
    a.windSpeedMetersPerSecond !== b.windSpeedMetersPerSecond ||
    a.windDirectionDegrees !== b.windDirectionDegrees ||
    a.fetchKilometers !== b.fetchKilometers ||
    a.temperatureCelsius !== b.temperatureCelsius ||
    a.salinityPartsPerThousand !== b.salinityPartsPerThousand
  ) {
    return false
  }

  const swellA = a.swell ?? null
  const swellB = b.swell ?? null

  if (swellA === null || swellB === null) return swellA === swellB

  return swellA.heightMeters === swellB.heightMeters && swellA.periodSeconds === swellB.periodSeconds && swellA.directionDegrees === swellB.directionDegrees
}
