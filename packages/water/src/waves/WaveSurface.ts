import { type DataArrayTexture, type DataTexture, Matrix4, Vector2, Vector3, Vector4, type Camera, type Object3D } from 'three'
import { cameraWorldMatrix, positionView, texture, uniform, vec2, vec4 } from 'three/tsl'
import type { Node, TextureNode, UniformNode, WebGPURenderer } from 'three/webgpu'
import { meridianRadiusOfCurvatureMeters, primeVerticalRadiusOfCurvatureMeters } from '@earthkit/globe/geodesy'

import { choppinessForWind, inverseStandardNormal, WAVE_BREAKING_SHARE, WAVE_CHOPPINESS, WAVE_FOAM_WIND_DRIFT_SHARE } from './foam.js'
import type { SeaStateOptions } from './spectrum.js'
import { createFoamTexture } from './foamTexture.js'
import { WaveComputeField } from './WaveComputeField.js'
import { ComputeCompilation, type ComputeCompilationHooks } from './computeCompilation.js'
import { WaveField, type WaveFieldOptions } from './WaveField.js'
import { WaveSurfaceSampling } from './waveSurfaceSampling.js'
import {
  WAVE_MAXIMUM_CAMERA_HEIGHT_METERS,
  WAVE_COMPUTE_GRID_SIZE,
  cpuGridSizeFor,
  type WaveSurfaceNodes,
  type WaveSurfaceOptions,
  WAVE_FOAM_STREAK_STRETCH_PER_METER_PER_SECOND,
} from './waveSurfaceDefinitions.js'
import { checkComputeGridSize, checkFramesPerSimulationStep, createEmptyFold, isWebGPUBackend, sameSeaState } from './waveSurfaceChecks.js'
import { EQUATORIAL_RADIUS_METERS, eastNorthAt, geodeticLatitudeAndHeight, horizontalDistance } from './waveGeodesy.js'

/**
 * How far the camera may move along the sea from the wave plane's anchor before it is laid again under the camera, metres.
 * The plane is flat, and its coordinates lose precision far from the anchor; laying it again shifts the waves once.
 */
const REANCHOR_DISTANCE_METERS = 20_000

/**
 * The wave field laid on the globe: a flat plane tangent to the ellipsoid under the camera, on which the cascades tile,
 * holding still to the millimetre anywhere on Earth. On the GPU path each cascade is read at the mip level of the pixel's
 * footprint, what a pixel cannot draw becoming roughness; on the CPU path each cascade fades out instead. See
 * docs/spike/SPIKE.md, "WaveSurface: the plane on the globe".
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
  /** The anchor's east, north and up together, for `eastNorthAt` to lay. */
  protected readonly anchorFrame = { east: this.anchorEast, north: this.anchorNorth, up: this.anchorUp }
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
  /** Updates since the last step; Infinity where the next one must step. */
  protected framesSinceStep = Infinity
  /** The waves read in shaders (`sampleWaves` and the others), from the nodes above. */
  protected readonly sampling: WaveSurfaceSampling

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
    this.emptyFold = createEmptyFold(layers)
    this.foldSampler = texture(this.emptyFold)
    this.foamSampler = texture(this.emptyFold)
    this.sampling = this.createSampling()
  }

  /** The helper that reads the waves in shaders, on this surface's nodes; the field it reads follows `field`. Called while constructing: a subclass's own fields are not set yet. */
  protected createSampling(): WaveSurfaceSampling {
    return new WaveSurfaceSampling({
      weight: this.weight,
      whitecapCoverage: this.whitecapCoverage,
      whitecapScore: this.whitecapScore,
      unresolvedMeanSquareSlope: this.unresolvedMeanSquareSlope,
      choppiness: this.choppiness,
      downwind: this.downwind,
      streakStretch: this.streakStretch,
      spume: this.spume,
      foamFromWaves: this.foamFromWaves,
      slopeFiltering: this.slopeFiltering,
      farWeight: this.farWeight,
      surfaceSampler: this.surfaceSampler,
      foldSampler: this.foldSampler,
      foamSampler: this.foamSampler,
      foamPatternSampler: this.foamPatternSampler,
      east: this.east,
      north: this.north,
      texelSizes: this.texelSizes,
      meanSquareSlopes: this.meanSquareSlopes,
      cascadeDepthSpectra: this.cascadeDepthSpectra,
      detailWeight: this.detailWeight,
      cascades: () => this.field.cascades,
    })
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
    this.framesSinceStep = Infinity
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

  /** Lets time pass while nothing shows or reads the waves: their clock alone, and the next `update` steps at once. @hot */
  rest(deltaSeconds: number): void {
    this.timeSecondsValue += deltaSeconds
    this.framesSinceStep = Infinity
  }

  /** The seed of the waves' random phases: the same seed, sea state and time draw the same sea everywhere. */
  get seed(): number {
    return this.field.seed
  }

  /** Draws another sea from `seed` (any integer), in the same sea state. */
  setSeed(seed: number): void {
    if (seed === this.field.seed) return

    this.framesSinceStep = Infinity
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
    this.framesSinceStep = Infinity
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
   *
   * @hot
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

    this.step(renderer)
    this.followCamera(cameraWorld, cameraEarth, earth)
    this.directionToPlane(camera.getWorldDirection(scratchForward).transformDirection(scratchMatrix), this.cameraForward)

    return true
  }

  /**
   * Steps the simulation: on the GPU with a WebGPU `renderer` (once its shaders compiled), else on the CPU.
   *
   * @hot
   */
  protected step(renderer: WebGPURenderer | undefined): void {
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

    // Every `framesPerSimulationStep` updates: the textures hold the sea meanwhile, as fixed on the plane as ever.
    if (!starting && ++this.framesSinceStep < this.framesPerSimulationStep) return

    this.framesSinceStep = 0
    if (webgpu && this.computeField !== null) this.computeField.update(renderer, this.timeSecondsValue)
    else this.cpuField.update(this.timeSecondsValue)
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
    this.framesSinceStep = Infinity
    this.useField(this.field)
  }

  protected followCamera(cameraWorld: Vector3, cameraEarth: Vector3, earth: Object3D): void {
    const anchor = this.anchorEarthCenteredMeters

    if (anchor === null || horizontalDistance(cameraEarth, anchor, this.anchorUp) > REANCHOR_DISTANCE_METERS) {
      this.anchorEarthCenteredMeters = cameraEarth.clone()
      eastNorthAt(cameraEarth, this.anchorFrame)
      this.layPlaneFrame(cameraEarth)
    } else if (this.laidSeaLevelMeters !== this.seaLevelMeters) {
      this.layPlaneFrame(anchor)
    }

    this.east.value.copy(this.anchorEast).transformDirection(earth.matrixWorld)
    this.north.value.copy(this.anchorNorth).transformDirection(earth.matrixWorld)
    // Both in 64-bit: the difference is small near the anchor, so it survives the shader's 32-bit floats.
    this.cameraFromAnchor.value.copy(cameraWorld).sub(scratchAnchor.copy(this.anchorEarthCenteredMeters!).applyMatrix4(earth.matrixWorld))
    this.planePosition(cameraEarth, this.cameraPlane.value)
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
   * the mip level of the fragment's footprint, only where the waves show and `where` holds. With `depthMeters`, each
   * cascade's slopes scale by its `depthWeights`, at most 1. See `WaveSurfaceSampling.sampleWaves`.
   */
  sampleWaves(plane: Node<'vec2'>, where?: Node<'bool'>, depthMeters?: Node<'float'>): WaveSurfaceNodes {
    return this.sampling.sampleWaves(plane, where, depthMeters)
  }

  /**
   * Foam of a density (0 to 1) broken into the foam's bubbly patches at a point of the plane, in a fragment shader, as
   * the whitecaps are. Without `detail`, the density as given. Call it where every pixel runs (it takes the plane's
   * derivatives).
   */
  patternFoam(plane: Node<'vec2'>, density: Node<'float'>): Node<'float'> {
    return this.sampling.patternFoam(plane, density)
  }

  /**
   * How much each cascade's waves are scaled in water `depthMeters` deep, against deep water, before they break
   * (`cascadeDepthWeight`): exactly 1 in deep water, more than 1 where the swell shoals (cap the sea's height by its
   * breaking, `depthShapedHeightRatio`).
   */
  depthWeights(depthMeters: Node<'float'>): Node<'float'>[] {
    return this.sampling.depthWeights(depthMeters)
  }

  /** The share of the sea's significant wave height left by the cascades' `depthWeights`: `√(Σ wᵢ² vᵢ)`, vᵢ their shares of its variance. */
  depthShapedHeightRatio(weights: readonly Node<'float'>[]): Node<'float'> {
    return this.sampling.depthShapedHeightRatio(weights)
  }

  /**
   * The surface's displacement at a point of the plane, in a vertex shader: east and north (the choppy waves' pull
   * towards the crests) and up (the height), metres, each cascade faded by `spacingMeters` and scaled by its
   * `depthWeights` when given. Zero on the CPU path.
   */
  sampleDisplacement(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec3'> {
    return this.sampling.sampleDisplacement(plane, spacingMeters, depthWeights)
  }

  /**
   * The surface's slopes (east, north) at a point of the plane, outside a fragment shader: each cascade fades where
   * `spacingMeters` covers several of its texels, and scales by its `depthWeights` when given, as in `sampleDisplacement`.
   */
  sampleSlope(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec2'> {
    return this.sampling.sampleSlope(plane, spacingMeters, depthWeights)
  }

  /**
   * How the waves curve over a point of the seafloor (the Laplacian of their height, per metre), what focuses sunlight
   * into caustics, read where the surface sent the light that lands at `plane`, differenced over `baselineMeters`. See
   * `WaveSurfaceSampling.sampleCurvature`.
   */
  sampleCurvature(plane: Node<'vec2'>, baselineMeters: Node<'float'>, displacementPerSlopeMeters: Node<'float'>): Node<'float'> {
    return this.sampling.sampleCurvature(plane, baselineMeters, displacementPerSlopeMeters)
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

  dispose(): void {
    this.stopCompute()
    this.field.dispose()
    this.emptyFold.dispose()
    this.foamPatternTexture.dispose()
  }
}

const scratchCamera = new Vector3()
const scratchOrigin = new Vector3()
const scratchCameraEarth = new Vector3()
const scratchAnchor = new Vector3()
const scratchOffset = new Vector3()
const scratchMatrix = new Matrix4()
const scratchForward = new Vector3()
