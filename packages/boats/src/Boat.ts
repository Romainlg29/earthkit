import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { type Earth, type Anchor } from '@earthkit/globe'
import { WAVE_INTERACTION_MAXIMUM_STEP_SECONDS } from '@earthkit/water/physics'
import { type Water, type WaveBuoyancy, type WavePressure } from '@earthkit/water'
import { Group, Mesh, type Object3D } from 'three'

import { BoatSpray, type BoatSprayInput } from './BoatSpray.js'
import {
  BOAT_BLOCK_COEFFICIENT,
  boatResponseSeconds,
  bowFoamPatch,
  froudeNumber,
  hullPressurePatch,
  offsetGeographic,
  sternFoamPatch,
  type HullPatch,
  type HullShape,
} from './hull/hullModel.js'
import { measureWaterline, waterlineFromShape, type HullWaterline } from './waterline.js'

/**
 * What a `Boat` is made from: the sea it floats on, its place and course, and its hull's size.
 */
export interface BoatOptions extends HullShape {
  /** The sea it floats on: an installed `Water` plugin (a `<Boat>` takes the one of the `<Water>` around it). */
  water: Water
  /** Unique on an earth. Default: `boat-1`, `boat-2`, … */
  name?: string
  /** Where it floats: `[longitudeDegrees, latitudeDegrees]`. */
  position: readonly [longitudeDegrees: number, latitudeDegrees: number]
  /** Where the bow points, degrees clockwise from north. Default: 0. */
  headingDegrees?: number
  /** Speed through the water, m/s (negative astern). It moves on its own at it. Default: 0. */
  speedMetersPerSecond?: number
  /** How fast it turns, degrees a second, clockwise positive (starboard). Default: 0. */
  rateOfTurnDegreesPerSecond?: number
  /**
   * How long the hull takes to follow the sea, seconds: a heavier boat lags and rides the swell rather than the chop.
   * Default: `boatResponseSeconds(lengthMeters)`, 0.35 s at 11 m, growing as the square root of the length.
   */
  responseSeconds?: number
  /** Press the water (the wake) and whiten it (the stern's trail, the bow's breaking). Default: true. */
  wake?: boolean
  /**
   * Throw spray: a sheet off each bow once its bow wave breaks (past a Froude number of 0.25), and a burst when the bow
   * slams into a wave (under way, over 1 m/s), drifting with the sea's wind. Default: true.
   */
  spray?: boolean
}

/** Where a boat is and how the sea holds it, as of the last frame. */
export interface BoatState {
  longitudeDegrees: number
  latitudeDegrees: number
  headingDegrees: number
  speedMetersPerSecond: number
  rateOfTurnDegreesPerSecond: number
  /** Speed over √(g × length): under 0.4 a displacement hull's wake, 0.5 to 1.2 it starts to plane. */
  froudeNumber: number
  /** The keel's height above the WGS84 ellipsoid, metres. */
  heightMeters: number
  /** Bow up, radians. */
  pitchRadians: number
  /** Starboard up, radians. */
  rollRadians: number
  /** False until the sea under it was first read. */
  floating: boolean
}

let boatCount = 0
const scratchPose = { position: [0, 0] as [number, number], headingDegrees: 0 }
const scratchHull = { position: [0, 0] as [number, number], headingDegrees: 0, lengthMeters: 1, beamMeters: 1 }

/** How long a boat may go installed without its sea being read before it warns that the `Water` is missing, seconds. */
export const BOAT_UNREAD_WARNING_SECONDS = 10

/**
 * A boat on an `@earthkit/water` sea, as a plugin: it moves on its own at its speed and rate of turn (or where
 * `setPosition` puts it), floats on the waves (a `WaveBuoyancy` at its corners) and presses the water with its weight
 * (a `WavePressure` over its waterline), so it makes its own wake, the Kelvin pattern from deep water's dispersion, in
 * which other boats rock. It leaves a turbulent trail of foam astern and, past a Froude number of 0.25, its bow wave
 * breaks white. Ships no model: put yours in `boat.hull` (x starboard, y forward, z up, metres, the keel at 0), which
 * heaves, pitches and rolls with the sea. Its bow foam and spray follow that model's waterline (where the plane at
 * `draftMeters` above the keel cuts it), measured when a model is added or removed or the draft changes
 * (`measureWaterline()` after editing a model already in it); without one, a pointed bow over the front quarter.
 *
 * @example
 * import { Boat } from '@earthkit/boats'
 * import type { Water } from '@earthkit/water'
 * import type { Object3D } from 'three'
 *
 * declare const water: Water
 * declare const model: Object3D
 *
 * const boat = new Boat({ water, lengthMeters: 12, beamMeters: 4, draftMeters: 0.6, position: [0.19, 49.7], speedMetersPerSecond: 6 })
 * boat.hull.add(model)
 * earth.addPlugin(boat)
 */
export class Boat implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly water: Water
  /** Put the boat's model in it: x starboard, y forward, z up, the keel at 0. */
  readonly hull = new Group()
  readonly state: BoatState
  protected shape: Required<HullShape>
  protected responseSeconds: number
  protected wake: boolean
  /** Where the boat lies on Earth, turned to its heading; holds `hull`. Null while not installed. */
  protected anchorValue: Anchor | null = null
  /** Handed to `Anchor.setPosition` every frame, so the frame allocates nothing. */
  protected readonly anchorPosition: [number, number, number] = [0, 0, 0]
  protected buoyancy: WaveBuoyancy | null = null
  /** Null while not installed or without `wake`: a boat that makes no wake holds none of the sea's pressures. */
  protected pressures: { hull: WavePressure; stern: WavePressure; bow: WavePressure } | null = null
  protected earth: Earth | null = null
  /** Seconds installed with the sea never read, for the warning that the `Water` is missing. */
  protected secondsUnread = 0
  protected warnedUnread = false
  protected sprayEnabled: boolean
  /** Null while not installed or without `spray`. */
  protected sprayValue: BoatSpray | null = null
  /** Takes the spray's frame off the earth (from `context.addObject`). */
  protected removeSprayFrame: (() => void) | null = null
  protected context: PluginContext | null = null
  protected readonly sprayInput: BoatSprayInput
  /** The hull's waterline: its model's, or its shape's without one. */
  protected waterlineValue: HullWaterline
  /** Whether the model or the draft changed since the waterline was measured: measured again at the next frame. */
  protected waterlineStale = true
  protected readonly markWaterlineStale = ({ child }: { child: Object3D }) => {
    // A light, a helper or an empty group changes nothing the waterline is measured from.
    let holdsMesh = false

    child.traverse(object => {
      if (object instanceof Mesh) holdsMesh = true
    })
    if (!holdsMesh) return

    this.waterlineStale = true
    this.earth?.requestFrame()
  }

  constructor({
    water,
    name,
    position: [longitudeDegrees, latitudeDegrees],
    headingDegrees = 0,
    speedMetersPerSecond = 0,
    rateOfTurnDegreesPerSecond = 0,
    responseSeconds,
    wake = true,
    spray = true,
    ...shape
  }: BoatOptions) {
    if (water === undefined || water === null) {
      throw new Error('Boat: pass the `water` it floats on (a `Water` plugin from @earthkit/water, installed on the same earth).')
    }

    this.water = water
    this.name = name ?? `boat-${++boatCount}`
    this.shape = checkShape({ blockCoefficient: BOAT_BLOCK_COEFFICIENT, ...shape })
    this.responseSeconds = checkResponse(responseSeconds ?? boatResponseSeconds(this.shape.lengthMeters))
    this.wake = wake
    this.sprayEnabled = spray
    this.state = {
      longitudeDegrees,
      latitudeDegrees,
      headingDegrees,
      speedMetersPerSecond,
      rateOfTurnDegreesPerSecond,
      froudeNumber: froudeNumber(speedMetersPerSecond, this.shape.lengthMeters),
      heightMeters: 0,
      pitchRadians: 0,
      rollRadians: 0,
      floating: false,
    }
    checkFinite(this.state)
    this.hull.name = 'BoatHull'
    this.hull.addEventListener('childadded', this.markWaterlineStale)
    this.hull.addEventListener('childremoved', this.markWaterlineStale)
    this.waterlineValue = waterlineFromShape(this.shape)
    this.sprayInput = { ...this.state, shape: this.shape, waterline: this.waterlineValue, windDirectionDegrees: 0, windSpeedMetersPerSecond: 0, cloudCover: 0 }
  }

  /** Whether it presses and whitens the water (its wake): `<BoatWake>` turns it on in React. */
  get hasWake(): boolean {
    return this.wake
  }

  /** Whether it throws spray: `<BoatSpray>` turns it on in React. */
  get hasSpray(): boolean {
    return this.sprayEnabled
  }

  /** Its spray (`BoatSpray`: the clumps and their draw), or null while not installed or without `spray`. */
  get spray(): BoatSpray | null {
    return this.sprayValue
  }

  /** Where it lies on Earth (its east-north-up frame turned to the heading), holding `hull`. Null while not installed. */
  get anchor(): Anchor | null {
    return this.anchorValue
  }

  get hullShape(): Readonly<Required<HullShape>> {
    return this.shape
  }

  /**
   * The hull's waterline its bow foam and spray follow: where the plane at `draftMeters` above the keel cuts the model in
   * `hull`, or a pointed bow from its length and beam when no model reaches it.
   */
  get waterline(): HullWaterline {
    if (this.waterlineStale) this.measureWaterline()

    return this.waterlineValue
  }

  /**
   * Measures the model's waterline again. Done on its own when a model is added to `hull` or taken off, or the size or
   * draft changes; call it after moving, scaling or editing a model already in it. It reads every vertex once.
   */
  measureWaterline(): HullWaterline {
    this.waterlineStale = false
    this.waterlineValue = measureWaterline(this.hull, this.shape.draftMeters) ?? waterlineFromShape(this.shape)

    return this.waterlineValue
  }

  /** Changes its speed and rate of turn (and its heading, at once): it carries on at them on its own. */
  setCourse({
    speedMetersPerSecond,
    rateOfTurnDegreesPerSecond,
    headingDegrees,
  }: {
    speedMetersPerSecond?: number
    rateOfTurnDegreesPerSecond?: number
    headingDegrees?: number
  }): void {
    const { state } = this

    if (speedMetersPerSecond !== undefined) state.speedMetersPerSecond = speedMetersPerSecond

    if (rateOfTurnDegreesPerSecond !== undefined) state.rateOfTurnDegreesPerSecond = rateOfTurnDegreesPerSecond

    if (headingDegrees !== undefined) state.headingDegrees = headingDegrees

    checkFinite(state)
    this.earth?.requestFrame()
  }

  /** Puts it somewhere (and turns it), as a ship's track or a network update does. It still moves at its speed after. */
  setPosition({ position: [longitudeDegrees, latitudeDegrees], headingDegrees }: { position: readonly [number, number]; headingDegrees?: number }): void {
    const { state } = this

    state.longitudeDegrees = longitudeDegrees
    state.latitudeDegrees = latitudeDegrees
    if (headingDegrees !== undefined) state.headingDegrees = headingDegrees

    checkFinite(state)
    // Put there, not moved there: its bow did not slam down on the way.
    this.sprayValue?.forgetBow()
    this.earth?.requestFrame()
  }

  /** Changes the hull's size, its response, or whether it makes a wake and throws spray. */
  setShape(shape: Partial<HullShape> & { responseSeconds?: number; wake?: boolean; spray?: boolean }): void {
    const { responseSeconds, wake, spray, ...hull } = shape
    const previous = this.shape
    const previousResponse = this.responseSeconds

    this.shape = checkShape({ ...previous, ...hull })
    if (this.shape.draftMeters !== previous.draftMeters || this.shape.lengthMeters !== previous.lengthMeters || this.shape.beamMeters !== previous.beamMeters) {
      this.waterlineStale = true
    }

    if (responseSeconds !== undefined) this.responseSeconds = checkResponse(responseSeconds)

    if (wake !== undefined) this.wake = wake

    if (spray !== undefined) this.sprayEnabled = spray

    // The buoyancy reads the size every frame; only the draft and the response are set when it is made.
    if (this.buoyancy !== null && (this.shape.draftMeters !== previous.draftMeters || this.responseSeconds !== previousResponse)) {
      this.recreateBuoyancy()
      // The new buoyancy's first reading jumps the keel: no slam.
      this.sprayValue?.forgetBow()
    }

    if (this.earth !== null) {
      this.syncPressures()
      this.syncSpray()
    }

    this.earth?.requestFrame()
  }

  install(context: PluginContext): void {
    const { earth } = context
    const { state } = this

    // The buoyancy first: it checks the options, before anything is made that would need undoing.
    this.recreateBuoyancy()
    const anchor = earth.createAnchor([state.longitudeDegrees, state.latitudeDegrees, 0], { headingDegrees: state.headingDegrees })

    anchor.name = `Boat ${this.name}`
    anchor.add(this.hull)
    this.anchorValue = anchor
    this.earth = earth
    this.context = context
    this.secondsUnread = 0
    context.addObject(anchor)
    context.onDispose(() => {
      this.buoyancy?.dispose()
      this.buoyancy = null
      this.earth = null
      this.context = null
      this.syncPressures()
      this.syncSpray()
      anchor.remove(this.hull)
      anchor.dispose()
      this.anchorValue = null
      state.floating = false
    })
    this.syncPressures()
    this.syncSpray()
    context.onUpdate(({ deltaSeconds }) => this.update(deltaSeconds))
  }

  inspect(): BoatState & { hull: Required<HullShape> } {
    return { ...this.state, hull: { ...this.shape } }
  }

  /** Moves it by its course, presses the water, and floats it on what the probes read. Returns whether it or its spray moves. */
  protected update(deltaSeconds: number): boolean {
    const { state, shape } = this
    // In the waves' own time: a slow frame steps them at most 50 ms, and a boat outrunning its waves would leave no wake.
    const step = Math.min(Math.max(deltaSeconds, 0), WAVE_INTERACTION_MAXIMUM_STEP_SECONDS)

    state.headingDegrees = (((state.headingDegrees + state.rateOfTurnDegreesPerSecond * step) % 360) + 360) % 360
    if (state.speedMetersPerSecond !== 0) {
      Object.assign(state, offsetGeographic(state.longitudeDegrees, state.latitudeDegrees, state.headingDegrees, state.speedMetersPerSecond * step))
    }

    state.froudeNumber = froudeNumber(state.speedMetersPerSecond, shape.lengthMeters)
    // Measured once the model is in, ahead of the frame (not when the bow first breaks).
    if (this.waterlineStale && (this.pressures !== null || this.sprayValue !== null)) this.measureWaterline()

    if (this.pressures !== null) {
      const { hull, stern, bow } = this.pressures

      this.placePatch(hull, hullPressurePatch(shape, state.speedMetersPerSecond))
      this.placePatch(stern, sternFoamPatch(shape, state.speedMetersPerSecond))
      this.placePatch(bow, bowFoamPatch(shape, state.speedMetersPerSecond, this.waterlineValue.stemForwardMeters))
    }

    const buoyancy = this.buoyancy

    if (buoyancy !== null) {
      scratchHull.position[0] = state.longitudeDegrees
      scratchHull.position[1] = state.latitudeDegrees
      scratchHull.headingDegrees = state.headingDegrees
      scratchHull.lengthMeters = shape.lengthMeters
      scratchHull.beamMeters = shape.beamMeters
      buoyancy.setHull(scratchHull)
      const floated = buoyancy.state

      this.secondsUnread = floated.ready ? 0 : this.secondsUnread + Math.max(deltaSeconds, 0)
      if (this.secondsUnread > BOAT_UNREAD_WARNING_SECONDS && !this.warnedUnread) {
        this.warnedUnread = true
        console.warn(
          `Boat "${this.name}": the sea has not been read in ${BOAT_UNREAD_WARNING_SECONDS} s. Install its \`water\` (the Water plugin) on the same earth as the boat; in React put the <Boat> inside the <Water>.`,
        )
      }

      if (floated.ready) {
        // The corners lie off the pressed ellipse, where a hull at rest leaves the water level (the static sink,
        // p / ρ g, is pointwise): they feel only its waves under way, as the hull rides its own bow and stern waves.
        state.heightMeters = floated.heightMeters
        state.pitchRadians = floated.pitchRadians
        state.rollRadians = floated.rollRadians
        state.floating = true
      }
    }

    const anchor = this.anchorValue

    if (anchor !== null) {
      const position = this.anchorPosition

      position[0] = state.longitudeDegrees
      position[1] = state.latitudeDegrees
      position[2] = state.heightMeters
      anchor.setPosition(position, state.headingDegrees)
      // The earth placed its anchors before the plugins ran: placed again, the hull shows this frame with its wake.
      if (this.earth !== null) anchor.update(this.earth.view)

      // In the anchor's frame turned to the heading: x starboard, y forward, z up.
      this.hull.rotation.set(state.pitchRadians, -state.rollRadians, 0)
    }

    if (this.sprayValue !== null) this.sprayValue.update(step, this.readSprayInput(), this.earth, Math.max(deltaSeconds, 0))

    return state.speedMetersPerSecond !== 0 || state.rateOfTurnDegreesPerSecond !== 0 || (this.sprayValue?.particles.count ?? 0) > 0
  }

  /** Places a pressure at a patch of the boat's frame. */
  protected placePatch(pressure: WavePressure, patch: HullPatch): void {
    const { state } = this
    const { options } = pressure

    if (
      options.lengthMeters !== patch.lengthMeters ||
      options.widthMeters !== patch.widthMeters ||
      options.pressurePascals !== patch.pressurePascals ||
      options.foamPerSecond !== patch.foamPerSecond
    ) {
      pressure.setOptions({
        lengthMeters: patch.lengthMeters,
        widthMeters: patch.widthMeters,
        pressurePascals: patch.pressurePascals,
        foamPerSecond: patch.foamPerSecond,
      })
    }

    const { longitudeDegrees, latitudeDegrees } = offsetGeographic(state.longitudeDegrees, state.latitudeDegrees, state.headingDegrees, patch.forwardMeters)

    scratchPose.position[0] = longitudeDegrees
    scratchPose.position[1] = latitudeDegrees
    scratchPose.headingDegrees = state.headingDegrees
    pressure.setPose(scratchPose)
  }

  /** Makes its spray while installed with `spray`, and lets it go otherwise. */
  protected syncSpray(): void {
    const wanted = this.context !== null && this.sprayEnabled

    if (wanted && this.sprayValue === null) {
      const spray = new BoatSpray()

      this.removeSprayFrame = this.context!.addObject(spray.install(this.context!.earth, this.readSprayInput()))
      this.sprayValue = spray
    } else if (!wanted && this.sprayValue !== null) {
      // While installed, take its frame off now; on removal, the earth already did.
      if (this.context !== null) this.removeSprayFrame?.()

      this.removeSprayFrame = null
      this.sprayValue.dispose()
      this.sprayValue = null
    }
  }

  /** What the spray reads this frame, in one object reused. */
  protected readSprayInput(): BoatSprayInput {
    const input = this.sprayInput
    const { state } = this
    const water = this.water.state

    input.longitudeDegrees = state.longitudeDegrees
    input.latitudeDegrees = state.latitudeDegrees
    input.headingDegrees = state.headingDegrees
    input.speedMetersPerSecond = state.speedMetersPerSecond
    input.heightMeters = state.heightMeters
    input.pitchRadians = state.pitchRadians
    input.floating = state.floating
    input.shape = this.shape
    input.waterline = this.waterlineValue
    input.windDirectionDegrees = water.windDirectionDegrees
    input.windSpeedMetersPerSecond = water.windSpeedMetersPerSecond
    input.cloudCover = water.cloudCover

    return input
  }

  /** Holds the sea's three pressures while installed with `wake`, and none otherwise (each presses in anew). */
  protected syncPressures(): void {
    const wanted = this.earth !== null && this.wake

    if (wanted && this.pressures === null) {
      const create = () => this.water.createWavePressure({ lengthMeters: this.shape.lengthMeters, widthMeters: this.shape.beamMeters })

      this.pressures = { hull: create(), stern: create(), bow: create() }
    } else if (!wanted && this.pressures !== null) {
      for (const pressure of Object.values(this.pressures)) pressure.dispose()

      this.pressures = null
    }
  }

  /** A buoyancy for the hull's current shape, sinking it to its draft. */
  protected recreateBuoyancy(): void {
    this.buoyancy?.dispose()
    const { state, shape } = this

    this.buoyancy = this.water.createBuoyancy(
      {
        position: [state.longitudeDegrees, state.latitudeDegrees],
        headingDegrees: state.headingDegrees,
        lengthMeters: shape.lengthMeters,
        beamMeters: shape.beamMeters,
      },
      { draftMeters: shape.draftMeters, responseSeconds: this.responseSeconds },
    )
  }
}

const checkShape = (shape: Required<HullShape>): Required<HullShape> => {
  const { lengthMeters, beamMeters, draftMeters, blockCoefficient } = shape

  for (const [name, value] of Object.entries({ lengthMeters, beamMeters, draftMeters })) {
    if (!(value > 0) || !Number.isFinite(value)) throw new Error(`Boat: ${name} must be a finite number above 0, got ${value}.`)
  }

  if (!(blockCoefficient > 0 && blockCoefficient <= 1)) {
    throw new Error(`Boat: blockCoefficient must be above 0 and at most 1 (0.4 a motorboat, 0.8 a tanker), got ${blockCoefficient}.`)
  }

  return { ...shape }
}

const checkResponse = (responseSeconds: number): number => {
  if (!(responseSeconds >= 0) || !Number.isFinite(responseSeconds)) {
    throw new Error(`Boat: responseSeconds must be a finite number of 0 or more (0.35 for an 11 m boat, more for a heavier one), got ${responseSeconds}.`)
  }

  return responseSeconds
}

const checkFinite = (state: BoatState): void => {
  const { longitudeDegrees, latitudeDegrees, headingDegrees, speedMetersPerSecond, rateOfTurnDegreesPerSecond } = state

  if (![longitudeDegrees, latitudeDegrees, headingDegrees, speedMetersPerSecond, rateOfTurnDegreesPerSecond].every(Number.isFinite)) {
    throw new Error(
      `Boat: longitudeDegrees, latitudeDegrees, headingDegrees, speedMetersPerSecond and rateOfTurnDegreesPerSecond must be finite, got ${longitudeDegrees}, ${latitudeDegrees}, ${headingDegrees}, ${speedMetersPerSecond}, ${rateOfTurnDegreesPerSecond}.`,
    )
  }
}
