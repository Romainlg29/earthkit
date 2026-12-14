import { meridianRadiusOfCurvatureMeters, primeVerticalRadiusOfCurvatureMeters } from '@earthkit/globe/geodesy'

import type { GeographicTuple } from '@earthkit/globe'

import type { WaveProbe } from './WaveProbe.js'

/** A hull to float: where it lies, where its bow points and its size. Its four corners are sampled. */
export interface WaveBuoyancyHull {
  /** Where it lies: `[longitudeDegrees, latitudeDegrees]`; a height is ignored (the sea decides it). */
  position: GeographicTuple
  /** Where the bow points, degrees clockwise from north. */
  headingDegrees: number
  /** From stern to bow, metres. */
  lengthMeters: number
  /** From port to starboard, metres. */
  beamMeters: number
}

/** How a hull follows the sea. */
export interface WaveBuoyancyOptions {
  /**
   * How long the hull takes to follow the sea, seconds: a heavy boat lags and smooths out the short chop, a light one
   * rides every wave. The time constant of an exponential follow. Default: `WAVE_BUOYANCY_RESPONSE_SECONDS`.
   */
  responseSeconds?: number
  /** How deep the hull sits, metres: its waterline lies this far above `heightMeters`. Default: 0. */
  draftMeters?: number
}

/** How the sea holds a hull, as of the last update. */
export interface WaveBuoyancyState {
  /** The hull's keel height above the WGS84 ellipsoid, metres: the mean of its corners' sea, less the draft. */
  heightMeters: number
  /** Bow up, radians (pitch about the hull's beam). */
  pitchRadians: number
  /** Starboard up, radians (roll about the hull's length). */
  rollRadians: number
  /** False until the first reading of all four corners lands. */
  ready: boolean
}

/** How long a hull takes to follow the sea unless told otherwise, seconds. */
export const WAVE_BUOYANCY_RESPONSE_SECONDS = 0.35

/** The hull's corners, in its frame: metres starboard and forward, as fractions of beam and length. */
const CORNERS = [
  [-0.5, 0.5],
  [0.5, 0.5],
  [-0.5, -0.5],
  [0.5, -0.5],
] as const

/**
 * Floats a hull on the waves from four probes at its corners (bow port, bow starboard, stern port, stern starboard): the
 * mean of their heights gives its heave, the bow against the stern its pitch, starboard against port its roll, each
 * followed with a lag of `responseSeconds` so the hull rides the swell rather than every ripple. The probes read what
 * the wave mesh draws, a frame or two late.
 *
 * Create it with `water.createBuoyancy(hull)`, which updates it every frame; `dispose` stops it.
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * const buoyancy = water.createBuoyancy({ position: [0.19, 49.71], headingDegrees: 90, lengthMeters: 11, beamMeters: 3.6 }, { draftMeters: 0.4 })
 * // Each frame, once `ready`: the keel's height above the ellipsoid, bow up, starboard up.
 * const { ready, heightMeters, pitchRadians, rollRadians } = buoyancy.state
 * buoyancy.dispose()
 */
export class WaveBuoyancy {
  readonly state: WaveBuoyancyState = { heightMeters: 0, pitchRadians: 0, rollRadians: 0, ready: false }
  readonly probe: WaveProbe
  readonly responseSeconds: number
  readonly draftMeters: number
  protected readonly hullValue: WaveBuoyancyHull
  /** The corners last given to the probe, reused each time; null before the first. */
  protected cornersValue: Array<[longitudeDegrees: number, latitudeDegrees: number]> | null = null
  protected readonly onDispose: (buoyancy: WaveBuoyancy) => void
  protected disposed = false

  constructor(
    probe: WaveProbe,
    hull: WaveBuoyancyHull,
    { responseSeconds = WAVE_BUOYANCY_RESPONSE_SECONDS, draftMeters = 0 }: WaveBuoyancyOptions = {},
    onDispose: (buoyancy: WaveBuoyancy) => void = () => {},
  ) {
    if (!(responseSeconds >= 0) || !Number.isFinite(responseSeconds)) {
      throw new Error(`WaveBuoyancy: responseSeconds must be a finite number of 0 or more, got ${responseSeconds}.`)
    }

    if (!Number.isFinite(draftMeters)) throw new Error(`WaveBuoyancy: draftMeters must be a finite number, got ${draftMeters}.`)

    if (probe.capacity < 4) throw new Error(`WaveBuoyancy: its probe holds ${probe.capacity} points; it needs 4, one per corner.`)

    this.probe = probe
    this.responseSeconds = responseSeconds
    this.draftMeters = draftMeters
    this.onDispose = onDispose
    this.hullValue = { ...hull, position: [hull.position[0], hull.position[1]] }
    this.setHull(hull)
  }

  get hull(): Readonly<Omit<WaveBuoyancyHull, 'position'>> & { readonly position: Readonly<GeographicTuple> } {
    return this.hullValue
  }

  /** Moves, turns or resizes the hull: its corners are sampled anew, and the state follows from the next reading. */
  setHull(hull: WaveBuoyancyHull): void {
    if (this.disposed) throw new Error('WaveBuoyancy: it was disposed; create another with `water.createBuoyancy()`.')

    const {
      position: [longitudeDegrees, latitudeDegrees],
      headingDegrees,
      lengthMeters,
      beamMeters,
    } = hull

    if (![longitudeDegrees, latitudeDegrees, headingDegrees].every(value => Number.isFinite(value))) {
      throw new Error(`WaveBuoyancy: the hull needs a finite position and headingDegrees, got [${longitudeDegrees}, ${latitudeDegrees}] and ${headingDegrees}.`)
    }

    if (!(lengthMeters > 0) || !(beamMeters > 0) || !Number.isFinite(lengthMeters) || !Number.isFinite(beamMeters)) {
      throw new Error(`WaveBuoyancy: the hull needs a positive lengthMeters and beamMeters, got ${lengthMeters} and ${beamMeters}.`)
    }

    const held = this.hullValue

    // Called every frame by a moving boat, often with a hull that did not move: nothing to sample anew then.
    if (
      this.cornersValue !== null &&
      held.position[0] === longitudeDegrees &&
      held.position[1] === latitudeDegrees &&
      held.headingDegrees === headingDegrees &&
      held.lengthMeters === lengthMeters &&
      held.beamMeters === beamMeters
    ) {
      return
    }

    held.position[0] = longitudeDegrees
    held.position[1] = latitudeDegrees
    held.headingDegrees = headingDegrees
    held.lengthMeters = lengthMeters
    held.beamMeters = beamMeters
    this.cornersValue = hullCorners(held, this.cornersValue ?? undefined)
    this.probe.setPoints(this.cornersValue)
  }

  /** Follows the corners' latest reading over `deltaSeconds`. `Water` calls it every frame. */
  update(deltaSeconds: number): void {
    if (this.disposed) return

    const [bowPort, bowStarboard, sternPort, sternStarboard] = this.probe.samples

    if (bowPort === undefined || bowStarboard === undefined || sternPort === undefined || sternStarboard === undefined) return

    if (!bowPort.ready || !bowStarboard.ready || !sternPort.ready || !sternStarboard.ready) return

    const { lengthMeters, beamMeters } = this.hullValue
    const bow = (bowPort.heightMeters + bowStarboard.heightMeters) / 2
    const stern = (sternPort.heightMeters + sternStarboard.heightMeters) / 2
    const port = (bowPort.heightMeters + sternPort.heightMeters) / 2
    const starboard = (bowStarboard.heightMeters + sternStarboard.heightMeters) / 2
    const height = (bow + stern) / 2 - this.draftMeters
    const pitch = Math.atan2(bow - stern, lengthMeters)
    const roll = Math.atan2(starboard - port, beamMeters)
    const { state } = this
    // The first reading places the hull; after it, an exponential follow (exact for any frame time).
    const follow = state.ready && this.responseSeconds > 0 ? 1 - Math.exp(-Math.max(deltaSeconds, 0) / this.responseSeconds) : 1

    state.heightMeters += (height - state.heightMeters) * follow
    state.pitchRadians += (pitch - state.pitchRadians) * follow
    state.rollRadians += (roll - state.rollRadians) * follow
    state.ready = true
  }

  /** Stops sampling and frees the probe. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.probe.dispose()
    this.onDispose(this)
  }
}

/**
 * A hull's four corners as geographic points: bow port, bow starboard, stern port, stern starboard. Offsets in metres
 * turn into degrees with the ellipsoid's radii of curvature at the hull's latitude.
 * @example
 * import { hullCorners } from '@earthkit/water'
 *
 * // Bow port, bow starboard, stern port, stern starboard, as [longitudeDegrees, latitudeDegrees].
 * const corners = hullCorners({ position: [0.19, 49.71], headingDegrees: 90, lengthMeters: 11, beamMeters: 3.6 })
 */
export const hullCorners = (
  { position: [longitudeDegrees, latitudeDegrees], headingDegrees, lengthMeters, beamMeters }: WaveBuoyancyHull,
  target: Array<[longitudeDegrees: number, latitudeDegrees: number]> = [],
): Array<[longitudeDegrees: number, latitudeDegrees: number]> => {
  const heading = (headingDegrees * Math.PI) / 180
  const latitude = (latitudeDegrees * Math.PI) / 180
  const meridianRadius = meridianRadiusOfCurvatureMeters(latitude)
  const parallelRadius = Math.max(primeVerticalRadiusOfCurvatureMeters(latitude) * Math.cos(latitude), 1e-6)
  const headingSine = Math.sin(heading)
  const headingCosine = Math.cos(heading)

  for (let index = 0; index < CORNERS.length; index++) {
    const corner = CORNERS[index]!
    const starboard = corner[0] * beamMeters
    const forward = corner[1] * lengthMeters
    const east = forward * headingSine + starboard * headingCosine
    const north = forward * headingCosine - starboard * headingSine
    const point = (target[index] ??= [0, 0])

    point[0] = longitudeDegrees + ((east / parallelRadius) * 180) / Math.PI
    point[1] = latitudeDegrees + ((north / meridianRadius) * 180) / Math.PI
  }

  target.length = CORNERS.length

  return target
}
