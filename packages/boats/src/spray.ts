import { WAVE_INTERACTION_GRAVITY } from '@earthkit/water/physics'

import { BOAT_BOW_BREAKING_FROUDE_NUMBERS, froudeNumber, smoothstep, type HullShape } from './hull/hullModel.js'
import type { HullWaterline } from './waterline.js'

/** Spray clumps one boat holds at once unless told otherwise: about two seconds of a fast boat's bow spray. */
export const BOAT_SPRAY_CAPACITY = 768
/**
 * Clumps a bow throws a second per metre of beam and metre per second of speed, at full breaking: a sheet off each bow
 * that breaks into drops (Ihmsen et al. 2012 seed spray where the water's kinetic energy is high).
 */
export const BOAT_SPRAY_RATE = 8
/** The bow's descent, m/s, past which it slams into the sea and throws a burst sideways. */
export const BOAT_SPRAY_SLAM_SPEED_METERS_PER_SECOND = 0.8
/** Clumps a second a slamming bow throws per metre of beam and m/s of descent past `BOAT_SPRAY_SLAM_SPEED_METERS_PER_SECOND`. */
export const BOAT_SPRAY_SLAM_CLUMPS = 40
/**
 * How fast a clump's velocity relaxes to the wind's, per second: air drag on drops a few millimetres across, which slow
 * from 10 m/s within a second or two.
 */
export const BOAT_SPRAY_DRAG_PER_SECOND = 1.2
/** The angle a bow's sheet leaves the hull above the water, degrees (bow sheets of planing hulls rise 30 to 45°). */
export const BOAT_SPRAY_LAUNCH_ELEVATION_DEGREES = 35

/** One clump's launch: where, how fast, how big, in a local east-north-up frame (metres, m/s). */
export interface SprayLaunch {
  east: number
  north: number
  up: number
  velocityEast: number
  velocityNorth: number
  velocityUp: number
  sizeMeters: number
}

/** The velocity each axis relaxes to, m/s: scratch of `SprayParticles.step`. */
const axisTargets = new Float64Array(3)

/**
 * Spray drops as clumps on the CPU: thrown ballistically, slowed towards the wind by air drag, growing as they spread and
 * gone when they fall back below the water. A few hundred per boat cost a few microseconds a frame and work on WebGL2 too.
 * Positions are in a local east-north-up frame, metres.
 *
 * @example
 * import { SprayParticles } from '@earthkit/boats'
 *
 * const particles = new SprayParticles(128)
 * particles.emit({ east: 0, north: 5, up: 0.2, velocityEast: 1, velocityNorth: 4, velocityUp: 3, sizeMeters: 0.3 })
 * particles.step(1 / 60, 0, 1, 0)
 */
export class SprayParticles {
  readonly capacity: number
  /** Per clump: east, north, up, metres. */
  readonly positions: Float32Array
  /** Per clump: east, north, up, m/s. */
  readonly velocities: Float32Array
  /** Per clump: seconds since thrown. */
  readonly ages: Float32Array
  /** Per clump: its size when thrown, metres. */
  readonly sizes: Float32Array
  /** Per clump: a number of its own, kept as it moves between slots, that shapes its drops when drawn. */
  readonly seeds: Float32Array
  /** Live clumps: the first `count` of each array. */
  count = 0
  /** Clumps thrown so far, which numbers their seeds. */
  protected thrown = 0

  constructor(capacity = BOAT_SPRAY_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error(`SprayParticles: capacity must be a whole number above 0, got ${capacity}.`)

    this.capacity = capacity
    this.positions = new Float32Array(capacity * 3)
    this.velocities = new Float32Array(capacity * 3)
    this.ages = new Float32Array(capacity)
    this.sizes = new Float32Array(capacity)
    this.seeds = new Float32Array(capacity)
  }

  /** Throws one clump; when full, the oldest goes. */
  emit(launch: SprayLaunch): void {
    let index = this.count

    if (index >= this.capacity) {
      index = this.oldest()
    } else {
      this.count++
    }

    const offset = index * 3

    this.positions[offset] = launch.east
    this.positions[offset + 1] = launch.north
    this.positions[offset + 2] = launch.up
    this.velocities[offset] = launch.velocityEast
    this.velocities[offset + 1] = launch.velocityNorth
    this.velocities[offset + 2] = launch.velocityUp
    this.ages[index] = 0
    this.sizes[index] = launch.sizeMeters
    // Small whole numbers, exact in 32 bits, that repeat only after many clumps.
    this.seeds[index] = this.thrown++ % 4096
  }

  /**
   * Moves every clump over `deltaSeconds`: gravity, and drag towards the wind (`windEast`, `windNorth`, m/s). A clump that
   * falls below `waterUp` (the water's height in the frame) while coming down is gone.
   */
  step(deltaSeconds: number, waterUp: number, windEast = 0, windNorth = 0): void {
    const step = Math.max(deltaSeconds, 0)
    // Exact for linear drag over the step: v relaxes to the wind (and to the fall's terminal speed) as e^(-k t).
    const kept = Math.exp(-BOAT_SPRAY_DRAG_PER_SECOND * step)
    const travelled = (1 - kept) / BOAT_SPRAY_DRAG_PER_SECOND

    axisTargets[0] = windEast
    axisTargets[1] = windNorth
    axisTargets[2] = -WAVE_INTERACTION_GRAVITY / BOAT_SPRAY_DRAG_PER_SECOND
    const { positions, velocities, ages, sizes, seeds } = this
    let index = 0

    while (index < this.count) {
      const offset = index * 3

      for (let axis = 0; axis < 3; axis++) {
        const target = axisTargets[axis]!
        const velocity = velocities[offset + axis]!

        positions[offset + axis]! += target * step + (velocity - target) * travelled
        velocities[offset + axis] = target + (velocity - target) * kept
      }

      ages[index]! += step
      if (positions[offset + 2]! < waterUp && velocities[offset + 2]! < 0) {
        // Gone: the last live clump takes its place.
        this.count--
        const last = this.count

        positions.copyWithin(offset, last * 3, last * 3 + 3)
        velocities.copyWithin(offset, last * 3, last * 3 + 3)
        ages[index] = ages[last]!
        sizes[index] = sizes[last]!
        seeds[index] = seeds[last]!
        continue
      }

      index++
    }
  }

  /** Moves every clump by an offset (when the frame they live in is laid again elsewhere). */
  shift(east: number, north: number, up: number): void {
    for (let index = 0; index < this.count; index++) {
      this.positions[index * 3]! += east
      this.positions[index * 3 + 1]! += north
      this.positions[index * 3 + 2]! += up
    }
  }

  clear(): void {
    this.count = 0
  }

  protected oldest(): number {
    let oldest = 0

    for (let index = 1; index < this.count; index++) if (this.ages[index]! > this.ages[oldest]!) oldest = index

    return oldest
  }
}

/**
 * How far a hull's bow wave breaks at a speed, 0 (smooth) to 1 (breaking in full): Baba's Froude numbers.
 *
 * @example
 * import { bowBreaking } from '@earthkit/boats'
 *
 * const breaking = bowBreaking({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 6)
 */
export const bowBreaking = (shape: HullShape, speedMetersPerSecond: number): number => {
  return smoothstep(BOAT_BOW_BREAKING_FROUDE_NUMBERS[0], BOAT_BOW_BREAKING_FROUDE_NUMBERS[1], froudeNumber(speedMetersPerSecond, shape.lengthMeters))
}

/**
 * Clumps a second a hull's bows throw at a speed (both sides together).
 *
 * @example
 * import { bowSprayRate } from '@earthkit/boats'
 *
 * const clumpsPerSecond = bowSprayRate({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 8)
 */
export const bowSprayRate = (shape: HullShape, speedMetersPerSecond: number): number => {
  return BOAT_SPRAY_RATE * bowBreaking(shape, speedMetersPerSecond) * Math.abs(speedMetersPerSecond) * shape.beamMeters
}

/**
 * The speed a bow's sheet leaves the hull at, m/s: the water pushed aside by a bow of half-entrance angle α meets it at
 * 2 U sin α, α from the waterline's widest half-width over its entrance's length (without one, the half beam over a
 * quarter of the length), at most 45°.
 *
 * @example
 * import { bowSheetSpeed } from '@earthkit/boats'
 *
 * const metersPerSecond = bowSheetSpeed({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 8)
 */
export const bowSheetSpeed = (shape: HullShape, speedMetersPerSecond: number, waterline?: HullWaterline): number => {
  const halfEntrance =
    waterline === undefined
      ? Math.atan2(shape.beamMeters / 2, shape.lengthMeters / 4)
      : // At most 45°: a blunt (box) bow's one-station entrance would otherwise throw the sheet at nearly 2 U.
        Math.min(Math.atan2(waterline.maximumHalfWidthMeters, Math.max(waterline.stemForwardMeters - waterline.shoulderForwardMeters, 1e-6)), Math.PI / 4)

  return 2 * Math.abs(speedMetersPerSecond) * Math.sin(halfEntrance)
}

/**
 * Clumps a second a bow slamming down at `descentMetersPerSecond` (positive down) throws.
 *
 * @example
 * import { slamSprayRate } from '@earthkit/boats'
 *
 * const clumpsPerSecond = slamSprayRate({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 3)
 */
export const slamSprayRate = (shape: HullShape, descentMetersPerSecond: number): number => {
  return Math.max(descentMetersPerSecond - BOAT_SPRAY_SLAM_SPEED_METERS_PER_SECOND, 0) * shape.beamMeters * BOAT_SPRAY_SLAM_CLUMPS
}

/**
 * A small seeded random generator (mulberry32): the same seed, the same spray.
 *
 * @example
 * import { seededRandom } from '@earthkit/boats'
 *
 * const random = seededRandom(42)
 * const first = random()
 */
export const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state

    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}
