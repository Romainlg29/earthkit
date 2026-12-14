import type { GeographicTuple } from '@earthkit/globe'
import { ClampToEdgeWrapping, DataTexture, HalfFloatType, LinearFilter, RGBAFormat, Vector2, Vector3 } from 'three'
import {
  cos,
  exp,
  float,
  floor,
  instancedArray,
  int,
  ivec2,
  Loop,
  max,
  min,
  select,
  sin,
  smoothstep,
  sqrt,
  storageTexture,
  texture,
  uniform,
  vec2,
  vec4,
} from 'three/tsl'
import { StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type TextureNode, type WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from './computeCompilation.js'
import { createFourierTwiddles, fourierPass } from './fourierPass.js'
import {
  interactionStepCoefficients,
  shortWaveKept,
  pressureWeight,
  spongeKept,
  WAVE_INTERACTION_BREAKING_SLOPES,
  WAVE_INTERACTION_FOAM_LIFETIME_SECONDS,
  WAVE_INTERACTION_GRAVITY,
  WAVE_INTERACTION_LENGTH_METERS,
  WAVE_INTERACTION_MAXIMUM_STEP_SECONDS,
  WAVE_INTERACTION_RAMP_SECONDS,
  WAVE_INTERACTION_SLEEP_SECONDS,
  WAVE_INTERACTION_WATER_DENSITY,
  type InteractionArithmetic,
} from './interaction.js'
import { earthCenteredFromGeographic, type WaveSurface } from './WaveSurface.js'

/** Pressures a `WaveInteraction` presses at once; more are left out (the first created first). */
export const WAVE_INTERACTION_PRESSURE_CAPACITY = 32
/** The interactive waves' texels a side at quality high (half at low). */
export const WAVE_INTERACTION_GRID_SIZE = 256

/** What a `WavePressure` presses on the water: an ellipse along its heading. */
export interface WavePressureOptions {
  /** Along the heading, metres (a hull's waterline length). */
  lengthMeters: number
  /** Across it, metres (a hull's beam). */
  widthMeters: number
  /**
   * The pressure at its centre, pascals: a floating hull presses with the weight of the water it displaces, about ρ g
   * times its draft (10 kPa a metre). Raises the waves it makes in proportion. Default: 0.
   */
  pressurePascals?: number
  /** Foam it leaves on the water at its centre, per second (0 to about 4: 1 whitens it in a second). Default: 0. */
  foamPerSecond?: number
}

/** Where a `WavePressure` lies: `[longitudeDegrees, latitudeDegrees]` (a height is ignored), and where it heads, degrees clockwise from north. */
export interface WavePressurePose {
  position: GeographicTuple
  headingDegrees: number
}

/**
 * A pressure on the water that makes waves as it moves, such as a hull: create it with `water.createWavePressure`, move
 * it every frame with `setPose`, and `dispose` it when done. It presses in over `WAVE_INTERACTION_RAMP_SECONDS`.
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * // A hull pressing about 4 kPa (0.4 m of draft) leaves a wake as it moves.
 * const pressure = water.createWavePressure({ lengthMeters: 11, widthMeters: 3.6, pressurePascals: 4000, foamPerSecond: 1 })
 * pressure.setPose({ position: [0.19, 49.71], headingDegrees: 90 })
 * pressure.dispose()
 */
export class WavePressure {
  readonly options: Required<WavePressureOptions>
  readonly pose: WavePressurePose = { position: [0, 0], headingDegrees: 0 }
  /** Whether a pose was set: it presses nowhere until then. */
  placed = false
  /** Seconds since it was first placed, for its ramp. */
  ageSeconds = 0
  /** Its pose in ECEF metres, from the last `setPose`. */
  readonly earthCentered = new Vector3()
  protected readonly onDispose: (pressure: WavePressure) => void
  protected disposed = false

  constructor(options: WavePressureOptions, onDispose: (pressure: WavePressure) => void = () => {}) {
    this.options = { pressurePascals: 0, foamPerSecond: 0, ...options }
    checkPressureOptions(this.options)
    this.onDispose = onDispose
  }

  /**
   * How far it presses the water down where it stands still, metres: p / (ρ g) at its centre, as pressed in so far. A hull
   * floated by buoyancy sits in this dip already (its draft), so add it back to what the buoyancy reads under it.
   */
  get staticDepthMeters(): number {
    return ((this.placed ? pressureRamp(this.ageSeconds) : 0) * this.options.pressurePascals) / (WAVE_INTERACTION_WATER_DENSITY * WAVE_INTERACTION_GRAVITY)
  }

  /** Moves it: call it every frame for a moving hull. */
  setPose(pose: WavePressurePose): void {
    if (this.disposed) throw new Error('WavePressure: it was disposed; create another with `water.createWavePressure()`.')

    const {
      position: [longitudeDegrees, latitudeDegrees],
      headingDegrees,
    } = pose

    if (![longitudeDegrees, latitudeDegrees, headingDegrees].every(value => Number.isFinite(value))) {
      throw new Error(`WavePressure: setPose needs a finite position and headingDegrees, got [${longitudeDegrees}, ${latitudeDegrees}] and ${headingDegrees}.`)
    }

    this.pose.position[0] = longitudeDegrees
    this.pose.position[1] = latitudeDegrees
    this.pose.headingDegrees = headingDegrees
    earthCenteredFromGeographic(longitudeDegrees, latitudeDegrees, 0, this.earthCentered)
    this.placed = true
  }

  /** Changes its size, pressure or foam, from now on. */
  setOptions(options: Partial<WavePressureOptions>): void {
    const next = { ...this.options, ...options }

    checkPressureOptions(next)
    Object.assign(this.options, next)
  }

  /** Stops it pressing: the waves it made run on. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.onDispose(this)
  }
}

/**
 * Waves that pressures on the water make (boats' wakes), on the wave mesh: Tessendorf's eWave (`interaction.ts`), a
 * square of `WAVE_INTERACTION_LENGTH_METERS` laid on the wave plane near the camera, stepped exactly in Fourier space on
 * the GPU. Each step is four dispatches of the wind waves' own transform (`fourierPass`): rows and columns forward, the
 * pressures, the sponge at its edges and the scroll folded into the first one's reads; rows and columns back, the step
 * per wavenumber folded into the first one's reads and the slopes taken there in Fourier space. The last writes a texture
 * (height, slopes, foam) the mesh's vertices and pixels read once each.
 *
 * The square follows the camera like a clipmap, by whole texels, only when it strays an eighth of its side; it sleeps
 * (no work, nothing drawn) when no pressure has been over it for `WAVE_INTERACTION_SLEEP_SECONDS`. Its GPU resources
 * are made on first use, so a sea without pressures costs nothing.
 *
 * Its waves break where they steepen (`WAVE_INTERACTION_BREAKING_SLOPES`) and the pressures leave foam
 * (`foamPerSecond`); the foam fades over `WAVE_INTERACTION_FOAM_LIFETIME_SECONDS`.
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * // `Water` owns one; its pressures are made through it, or directly.
 * const pressure = water.waveInteraction.createPressure({ lengthMeters: 11, widthMeters: 3.6, pressurePascals: 4000 })
 * pressure.setPose({ position: [0.19, 49.71], headingDegrees: 90 })
 */
export class WaveInteraction {
  /** 1 while the waves run, 0 asleep: what the shaders read is multiplied by it. */
  readonly weight = uniform(0)
  /** Where the square's south-west corner lies on the wave plane, metres east and north of its anchor. */
  readonly origin = uniform(new Vector2())
  /** The square's side, metres. */
  readonly lengthMeters = WAVE_INTERACTION_LENGTH_METERS
  /** A texel's side, metres. */
  protected readonly texelMeters = uniform(WAVE_INTERACTION_LENGTH_METERS / WAVE_INTERACTION_GRID_SIZE)
  protected gridSizeValue: number
  protected readonly surface: WaveSurface
  protected readonly pressures: WavePressure[] = []
  protected readonly sampler: TextureNode
  protected readonly emptyTexture: DataTexture
  protected resources: InteractionResources | null = null
  /** The kernels compile in the background before the first step: the waves stay asleep meanwhile. */
  protected readonly compilation: ComputeCompilation
  /** The corner in ECEF metres, so it holds still when the plane is laid again. */
  protected readonly originEarthCentered = new Vector3()
  protected laidAnchorVersion = -1
  protected awake = false
  protected secondsWithoutPressure = Infinity
  protected readonly stepSeconds = uniform(0)
  /** 1 to carry the state over, 0 to start from still water (waking, or a jump too far to scroll). */
  protected readonly keep = uniform(0)
  /** Texels the square scrolled this step, east and north. */
  protected readonly shift = new Vector2()
  protected readonly shiftColumns = uniform(0, 'int')
  protected readonly shiftRows = uniform(0, 'int')
  protected readonly pressureCount = uniform(0, 'int')
  protected readonly foamKept = uniform(1)
  /**
   * Per pressure, two vec4: its centre in the square's metres from the corner and its heading's cosine and sine; its half
   * length and half width, the potential's forcing over the step (Δt p / ρ, m²/s) and the foam it adds over the step.
   */
  protected readonly pressureData = new Float32Array(WAVE_INTERACTION_PRESSURE_CAPACITY * 8)

  constructor(surface: WaveSurface, gridSize = WAVE_INTERACTION_GRID_SIZE) {
    checkGridSize(gridSize)
    this.surface = surface
    this.gridSizeValue = gridSize
    this.compilation = new ComputeCompilation(surface.compilationHooks)
    this.texelMeters.value = this.lengthMeters / gridSize
    this.emptyTexture = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType)
    // The GPU's sampling, which shaders built before the swap keep: filtered like the waves' texture. Nearest here would
    // make every later read a texel lookup, the waves drawn in squares.
    this.emptyTexture.minFilter = LinearFilter
    this.emptyTexture.magFilter = LinearFilter
    this.emptyTexture.wrapS = ClampToEdgeWrapping
    this.emptyTexture.wrapT = ClampToEdgeWrapping
    this.emptyTexture.generateMipmaps = false
    this.emptyTexture.needsUpdate = true
    this.sampler = texture(this.emptyTexture)
  }

  /** Texels a side. */
  get gridSize(): number {
    return this.gridSizeValue
  }

  /** Changes the texels a side (a quality level): the waves start again from still water. */
  setGridSize(gridSize: number): void {
    checkGridSize(gridSize)
    if (gridSize === this.gridSizeValue) return

    this.gridSizeValue = gridSize
    this.texelMeters.value = this.lengthMeters / gridSize
    this.releaseResources()
  }

  /** A pressure that makes waves where it is placed (`setPose`). Prefer `water.createWavePressure`. */
  createPressure(options: WavePressureOptions): WavePressure {
    const pressure = new WavePressure(options, disposed => {
      const index = this.pressures.indexOf(disposed)

      if (index >= 0) this.pressures.splice(index, 1)
    })

    this.pressures.push(pressure)

    return pressure
  }

  /** The pressures pressing, in order of creation. */
  get activePressures(): readonly WavePressure[] {
    return this.pressures
  }

  /**
   * Compiles the waves' shaders now, in the background (they otherwise compile on the first pressure, which makes no
   * waves until they are ready): settles once they are. For a boat that appears later, or a test that steps at once.
   */
  compileAsync(renderer: WebGPURenderer): Promise<void> {
    this.resources ??= this.createResources()

    return this.compilation.whenReady(renderer, this.resources.kernels)
  }

  /**
   * Steps the waves, on the GPU, while `visible` (the wave mesh may draw: the camera close enough, whether or not its
   * blocks are in view this frame) and a pressure was over the square lately; lays the square near the camera. `centre` is where the mesh centres on the plane: the square leans towards it.
   */
  update(deltaSeconds: number, renderer: WebGPURenderer | undefined, visible: boolean, centre: Vector2): void {
    const surface = this.surface

    for (const pressure of this.pressures) if (pressure.placed) pressure.ageSeconds += deltaSeconds

    if (!visible || renderer === undefined || (this.pressures.length === 0 && !this.awake)) {
      this.sleep()

      return
    }

    const step = Math.min(Math.max(deltaSeconds, 0), WAVE_INTERACTION_MAXIMUM_STEP_SECONDS)
    const size = this.gridSizeValue
    const texel = this.lengthMeters / size
    // Halfway from the camera towards the mesh's centre, at most a quarter of the side: the square holds what is in view.
    const camera = surface.cameraPlane.value
    const lean = scratchLean.copy(centre).sub(camera)
    const leanLength = lean.length()

    if (leanLength > this.lengthMeters / 4) lean.multiplyScalar(this.lengthMeters / 4 / leanLength)

    const wanted = scratchWanted
      .copy(camera)
      .add(lean)
      .subScalar(this.lengthMeters / 2)
    const origin = this.origin.value

    // The plane laid again: the corner stays where it was on Earth, the grid takes the new plane's axes (turned by the
    // angle between the two frames, a fraction of a texel across the square for the plane's 20 km).
    if (this.awake && this.laidAnchorVersion !== surface.anchorVersion) surface.planePosition(this.originEarthCentered, origin)

    this.laidAnchorVersion = surface.anchorVersion
    const shift = this.shift.set(0, 0)
    const offset = scratchOffset.copy(wanted).sub(origin)
    let fresh = !this.awake

    if (!fresh && Math.max(Math.abs(offset.x), Math.abs(offset.y)) > this.lengthMeters / 2) fresh = true

    if (fresh) {
      origin.copy(wanted)
    } else if (Math.max(Math.abs(offset.x), Math.abs(offset.y)) > this.lengthMeters / 8) {
      shift.set(Math.round(offset.x / texel), Math.round(offset.y / texel))
      origin.addScaledVector(shift, texel)
    }

    if (fresh || shift.x !== 0 || shift.y !== 0) this.rememberOrigin()

    this.shiftColumns.value = shift.x
    this.shiftRows.value = shift.y
    const anyOver = this.writePressures(step)

    this.secondsWithoutPressure = anyOver ? 0 : this.secondsWithoutPressure + Math.max(deltaSeconds, 0)
    if (!fresh && this.secondsWithoutPressure > WAVE_INTERACTION_SLEEP_SECONDS) {
      this.sleep()

      return
    }

    if (fresh && !anyOver) {
      // Nothing to press on still water: stay asleep.
      this.sleep()

      return
    }

    const resources = (this.resources ??= this.createResources())

    if (!this.compilation.ready(renderer, resources.kernels)) {
      this.sleep()

      return
    }

    this.sampler.value = resources.texture
    this.keep.value = fresh ? 0 : 1
    this.stepSeconds.value = step
    this.foamKept.value = Math.exp(-step / WAVE_INTERACTION_FOAM_LIFETIME_SECONDS)
    void renderer.compute(resources.kernels)
    this.awake = true
    this.weight.value = 1
  }

  /**
   * The waves at a point of the plane, from the texture: height (metres), slope east and north, foam (0 to 1). 0 outside
   * the square and asleep. Read through a cubic B-spline (four reads at level 0): callable from vertices, fragments and compute.
   */
  sample(plane: Node<'vec2'>, spacingMeters?: Node<'float'>): Node<'vec4'> {
    const uv = plane.sub(this.origin).div(this.lengthMeters)
    const inside = smoothstep(0, 0.01, min(min(uv.x, uv.y), min(float(1).sub(uv.x), float(1).sub(uv.y))))
    // Vertices spaced wider than a couple of texels would alias the waves: they fade out there, as the wind's cascades do.
    const texel = this.texelMeters as unknown as Node<'float'>
    const resolved = spacingMeters === undefined ? float(1) : float(1).sub(smoothstep(texel.mul(2), texel.mul(4), spacingMeters))

    return this.sampleSmooth(uv).mul(inside.mul(this.weight).mul(resolved)) as unknown as Node<'vec4'>
  }

  /**
   * The texture at `uv` through a cubic B-spline rather than bilinearly: four bilinear taps (Sigg and Hadwiger 2005). A
   * texel is 1.5 m, which bilinear filtering shows up close as squares of foam and facets; the cubic is smooth to its second
   * derivative, so the heights, the slopes that light them and the foam all stay round.
   */
  protected sampleSmooth(uv: Node<'vec2'>): Node<'vec4'> {
    const size = float(this.lengthMeters).div(this.texelMeters as unknown as Node<'float'>)
    const position = uv.mul(size).sub(0.5)
    const base = floor(position)
    const f = position.sub(base)
    const f2 = f.mul(f)
    const f3 = f2.mul(f)
    const w0 = float(1).sub(f).pow(3).div(6)
    const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6)
    const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6)
    const w3 = f3.div(6)
    const before = w0.add(w1)
    const after = w2.add(w3)
    // Each pair of texels in one bilinear tap, placed between them by their weights.
    const first = base.sub(0.5).add(w1.div(before)).div(size)
    const second = base.add(1.5).add(w3.div(after)).div(size)
    const tap = (x: Node<'float'>, y: Node<'float'>) => this.sampler.sample(vec2(x, y)).level(float(0))
    const south = tap(first.x, first.y).mul(before.x).add(tap(second.x, first.y).mul(after.x))
    const north = tap(first.x, second.y).mul(before.x).add(tap(second.x, second.y).mul(after.x))

    return south.mul(before.y).add(north.mul(after.y)) as unknown as Node<'vec4'>
  }

  /** The compute nodes of one step, as dispatched together: for GPU timings. Empty until first used. */
  get computeNodes(): readonly ComputeNode[] {
    return this.resources?.kernels ?? []
  }

  dispose(): void {
    this.releaseResources()
    this.emptyTexture.dispose()
    for (const pressure of [...this.pressures]) pressure.dispose()
  }

  protected sleep(): void {
    this.awake = false
    this.weight.value = 0
    this.secondsWithoutPressure = Infinity
  }

  protected rememberOrigin(): void {
    const surface = this.surface

    if (surface.planeOrigin(this.originEarthCentered) === null) return

    const origin = this.origin.value

    this.originEarthCentered.add(surface.planeDirectionToEarth(scratchDirection.set(origin.x, origin.y, 0)))
  }

  /** Uploads the placed pressures, in the square's metres from its corner. Returns whether any presses within it. */
  protected writePressures(step: number): boolean {
    const surface = this.surface
    const resources = this.resources
    const data = this.pressureData
    const origin = this.origin.value
    let count = 0
    let anyOver = false

    for (const pressure of this.pressures) {
      if (count >= WAVE_INTERACTION_PRESSURE_CAPACITY) break

      // One that neither presses nor whitens (a slow hull's bow) takes no slot and keeps nothing awake.
      if (
        !pressure.placed ||
        (pressure.options.pressurePascals === 0 && pressure.options.foamPerSecond === 0) ||
        surface.planePosition(pressure.earthCentered, scratchPlane) === null
      ) {
        continue
      }

      const x = scratchPlane.x - origin.x
      const y = scratchPlane.y - origin.y
      const reach = Math.max(pressure.options.lengthMeters, pressure.options.widthMeters)

      if (x < -reach || y < -reach || x > this.lengthMeters + reach || y > this.lengthMeters + reach) continue

      anyOver = true
      // The heading in the plane's frame: clockwise from north there, as in the pressure's own (a turn of a fraction of
      // a degree within the plane's 20 km).
      const heading = ((90 - pressure.pose.headingDegrees) * Math.PI) / 180
      const ramp = pressureRamp(pressure.ageSeconds)
      // At least about a texel and a half each way, its total force kept: a patch finer than the grid would alias as it moves.
      const texel = this.lengthMeters / this.gridSizeValue
      const halfLength = Math.max(pressure.options.lengthMeters / 2, 1.5 * texel)
      const halfWidth = Math.max(pressure.options.widthMeters / 2, 1.5 * texel)
      const spread = (pressure.options.lengthMeters * pressure.options.widthMeters) / (4 * halfLength * halfWidth)
      const offset = count * 8

      data[offset] = x
      data[offset + 1] = y
      data[offset + 2] = Math.cos(heading)
      data[offset + 3] = Math.sin(heading)
      data[offset + 4] = halfLength
      data[offset + 5] = halfWidth
      // The potential's forcing over the step, m²/s: Δt p / ρ.
      data[offset + 6] = (step * ramp * spread * pressure.options.pressurePascals) / WAVE_INTERACTION_WATER_DENSITY
      data[offset + 7] = step * ramp * spread * pressure.options.foamPerSecond
      count++
    }

    this.pressureCount.value = count
    // Only the placed pressures' floats go up (an empty range list uploads all); with none, the step ignores the buffer.
    if (resources !== null && count > 0) {
      const attribute = resources.pressures.value

      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, count * 8)
      attribute.needsUpdate = true
    }

    return anyOver
  }

  protected releaseResources(): void {
    const resources = this.resources

    if (resources === null) return

    this.compilation.afterCompile(() => {
      for (const kernel of resources.kernels) kernel.dispose()

      for (const buffer of resources.buffers) buffer.value.dispose()

      resources.texture.dispose()
    })
    this.resources = null
    this.sampler.value = this.emptyTexture
    this.sleep()
  }

  protected createResources(): InteractionResources {
    const size = this.gridSizeValue
    const cells = size * size
    const texel = this.lengthMeters / size
    const result = new StorageTexture(size, size)

    result.type = HalfFloatType
    result.minFilter = LinearFilter
    result.magFilter = LinearFilter
    result.wrapS = ClampToEdgeWrapping
    result.wrapT = ClampToEdgeWrapping
    result.generateMipmaps = false
    result.name = 'WaveInteraction'
    // Height, potential, foam per texel; between the passes, the lanes; the foam carried to the last pass.
    const state = instancedArray(cells, 'vec4')
    const lanes = instancedArray(cells, 'vec4')
    const spectrum = instancedArray(cells, 'vec4')
    const foam = instancedArray(cells, 'float')
    // The buffer holds `pressureData` itself: what `writePressures` wrote before it existed is this step's.
    const pressures = instancedArray(this.pressureData, 'vec4')
    const twiddles = createFourierTwiddles(size)
    const step = this.stepSeconds as unknown as Node<'float'>
    const last = size - 1

    // Forward rows: each texel's state from where the square scrolled it from (still water past the old edge), the sponge
    // and the pressures applied; the foam set aside for the last pass. Transformed as the conjugate of h + iφ.
    const forwardRows = fourierPass({
      size,
      horizontal: true,
      twiddles,
      lanes: 1,
      load: (column, line) => {
        const row = line.across
        const sourceColumn = column.add(this.shiftColumns).toVar()
        const sourceRow = row.add(this.shiftRows).toVar()
        const inside = sourceColumn.greaterThanEqual(0).and(sourceColumn.lessThan(size)).and(sourceRow.greaterThanEqual(0)).and(sourceRow.lessThan(size))
        const clampIndex = (value: Node<'int'>) =>
          select(value.lessThan(0), int(0), select(value.greaterThan(last), int(last), value)) as unknown as Node<'int'>
        const source = state.element(
          clampIndex(sourceRow as unknown as Node<'int'>)
            .mul(size)
            .add(clampIndex(sourceColumn as unknown as Node<'int'>)),
        )
        const previous = select(inside, source, vec4(0)).mul(this.keep).toVar()
        const x = float(column).add(0.5).mul(texel)
        const y = float(row).add(0.5).mul(texel)
        const forcing = vec2(0).toVar()

        Loop({ start: int(0), end: this.pressureCount, type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
          const placement = pressures.element(i.mul(2))
          const shape = pressures.element(i.mul(2).add(1))
          const dx = x.sub(placement.x)
          const dy = y.sub(placement.y)
          const along = dx.mul(placement.z).add(dy.mul(placement.w))
          const across = dx.mul(placement.w).sub(dy.mul(placement.z))
          const extent = { halfLengthMeters: shape.x as Node<'float'>, halfWidthMeters: shape.y as Node<'float'> }
          const weight = pressureWeight(along as Node<'float'>, across as Node<'float'>, extent, nodeArithmetic)

          forcing.addAssign(shape.zw.mul(weight))
        })
        const distance = min(min(float(column), float(row)), min(float(last).sub(float(column)), float(last).sub(float(row)))).add(0.5)
        const kept = spongeKept(distance as Node<'float'>, size, step, nodeArithmetic)
        const height = previous.x.mul(kept)
        const potential = previous.y.sub(forcing.x).mul(kept)

        foam.element(line.element(column)).assign(min(previous.z.mul(this.foamKept).add(forcing.y), 1).mul(kept))

        return [vec4(height, potential.negate(), 0, 0) as unknown as Node<'vec4'>]
      },
      store: (position, [value], line) => {
        lanes.element(line.element(position)).assign(value!)
      },
    })
    // Forward columns: Z, the transform of h + iφ, conjugated back.
    const forwardColumns = fourierPass({
      size,
      horizontal: false,
      twiddles,
      lanes: 1,
      load: (along, line) => [lanes.element(line.element(along)) as unknown as Node<'vec4'>],
      store: (position, [value], line) => {
        spectrum.element(line.element(position)).assign(vec4(value!.x, value!.y.negate(), 0, 0))
      },
    })
    // Back by rows: per wavenumber, H and Φ split from Z and its mirror, stepped, packed as H' + iΦ' with the slopes'
    // transform (i kx H' + i · i ky H') beside it.
    const wavenumberStep = (2 * Math.PI) / this.lengthMeters
    const signed = (index: Node<'int'>): Node<'float'> =>
      float(select(index.lessThan(size / 2), index, index.sub(size))).mul(wavenumberStep) as unknown as Node<'float'>
    const inverseRows = fourierPass({
      size,
      horizontal: true,
      twiddles,
      lanes: 1,
      load: (column, line) => {
        const row = line.across
        const z = spectrum.element(row.mul(size).add(column)).xy.toVar()
        const mirror = spectrum.element(int(size).sub(row).bitAnd(last).mul(size).add(int(size).sub(column).bitAnd(last))).xy.toVar()
        const normalisation = 1 / cells
        const height = vec2(z.x.add(mirror.x), z.y.sub(mirror.y))
          .mul(0.5 * normalisation)
          .toVar()
        const potential = vec2(z.y.add(mirror.y), z.x.sub(mirror.x).negate())
          .mul(0.5 * normalisation)
          .toVar()
        const kx = signed(column)
        const ky = signed(row)
        const k = sqrt(kx.mul(kx).add(ky.mul(ky)))
        const { cosine, heightFromPotential, potentialFromHeight } = interactionStepCoefficients(k as Node<'float'>, step, nodeArithmetic)
        const kept = shortWaveKept(k as Node<'float'>, (size / 2) * wavenumberStep, step, nodeArithmetic)
        const nextHeight = height.mul(cosine).add(potential.mul(heightFromPotential)).mul(kept).toVar()
        const nextPotential = potential.mul(cosine).sub(height.mul(potentialFromHeight)).mul(kept).toVar()
        // No mean level, and no slope from the Nyquist rows (their derivative is not real).
        const zero = k.lessThan(1e-6)
        const slopeX = select(column.equal(size / 2), float(0), kx)
        const slopeY = select(row.equal(size / 2), float(0), ky)
        const packed = vec2(nextHeight.x.sub(nextPotential.y), nextHeight.y.add(nextPotential.x))
        const slopes = vec2(slopeX.mul(nextHeight.y).add(slopeY.mul(nextHeight.x)).negate(), slopeX.mul(nextHeight.x).sub(slopeY.mul(nextHeight.y)))

        return [select(zero, vec4(0), vec4(packed, slopes)) as unknown as Node<'vec4'>]
      },
      store: (position, [value], line) => {
        lanes.element(line.element(position)).assign(value!)
      },
    })
    // Back by columns: h, φ and the slopes in space; the foam where the waves break; the state and the texture.
    const [breakStart, breakEnd] = WAVE_INTERACTION_BREAKING_SLOPES
    const inverseColumns = fourierPass({
      size,
      horizontal: false,
      twiddles,
      lanes: 1,
      load: (along, line) => [lanes.element(line.element(along)) as unknown as Node<'vec4'>],
      store: (row, [value], line) => {
        const at = line.element(row)
        const breaking = smoothstep(breakStart, breakEnd, value!.zw.length())
        const foamHere = max(foam.element(at), breaking)

        state.element(at).assign(vec4(value!.x, value!.y, foamHere, 0))
        storageTexture(result, ivec2(line.across, row), vec4(value!.x, value!.z, value!.w, foamHere)).toStack()
      },
    })

    return {
      texture: result,
      kernels: [forwardRows, forwardColumns, inverseRows, inverseColumns],
      buffers: [state, lanes, spectrum, foam, pressures, twiddles],
      pressures,
    }
  }
}

interface InteractionResources {
  texture: StorageTexture
  kernels: ComputeNode[]
  buffers: ReadonlyArray<{ readonly value: { dispose(): void } }>
  pressures: StorageBufferNode<'vec4'>
}

const checkGridSize = (gridSize: number): void => {
  if (!Number.isInteger(Math.log2(gridSize)) || gridSize < 32 || gridSize > 512) {
    throw new Error(`WaveInteraction: the grid size must be a power of two from 32 to 512, got ${gridSize}.`)
  }
}

const checkPressureOptions = ({ lengthMeters, widthMeters, pressurePascals, foamPerSecond }: Required<WavePressureOptions>): void => {
  if (!(lengthMeters > 0) || !(widthMeters > 0) || !Number.isFinite(lengthMeters) || !Number.isFinite(widthMeters)) {
    throw new Error(`WavePressure: lengthMeters and widthMeters must be finite and above 0, got ${lengthMeters} and ${widthMeters}.`)
  }

  if (!Number.isFinite(pressurePascals)) throw new Error(`WavePressure: pressurePascals must be finite, got ${pressurePascals}.`)

  if (!(foamPerSecond >= 0) || !Number.isFinite(foamPerSecond)) {
    throw new Error(`WavePressure: foamPerSecond must be finite and at least 0, got ${foamPerSecond}.`)
  }
}

/**
 * How much of its pressure a pressure placed `ageSeconds` ago presses, 0 to 1: eased in over `WAVE_INTERACTION_RAMP_SECONDS` (smootherstep).
 * @example
 * import { pressureRamp } from '@earthkit/water'
 *
 * // A pressure placed a second ago presses most of its weight; after 1.5 s, all of it.
 * const share = pressureRamp(1)
 */
export const pressureRamp = (ageSeconds: number): number => {
  const t = Math.min(Math.max(ageSeconds / WAVE_INTERACTION_RAMP_SECONDS, 0), 1)

  return t * t * t * (t * (t * 6 - 15) + 10)
}

const nodeArithmetic: InteractionArithmetic<Node<'float'>> = {
  constant: value => float(value) as unknown as Node<'float'>,
  add: (value, other) => value.add(other) as unknown as Node<'float'>,
  subtract: (value, other) => value.sub(other) as unknown as Node<'float'>,
  multiply: (value, other) => value.mul(other) as unknown as Node<'float'>,
  divide: (value, other) => value.div(other) as unknown as Node<'float'>,
  squareRoot: value => sqrt(value) as unknown as Node<'float'>,
  sine: value => sin(value) as unknown as Node<'float'>,
  cosine: value => cos(value) as unknown as Node<'float'>,
  exponential: value => exp(value) as unknown as Node<'float'>,
  maximum: (value, other) => max(value, other) as unknown as Node<'float'>,
  minimum: (value, other) => min(value, other) as unknown as Node<'float'>,
}

const scratchLean = new Vector2()
const scratchWanted = new Vector2()
const scratchOffset = new Vector2()
const scratchPlane = new Vector2()
const scratchDirection = new Vector3()
