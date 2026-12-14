import { meridianRadiusOfCurvatureMeters, primeVerticalRadiusOfCurvatureMeters } from '@earthkit/globe/geodesy'
import {
  numberInteractionArithmetic,
  pressureWeight,
  type PressurePatchExtent,
  WAVE_INTERACTION_GRAVITY,
  WAVE_INTERACTION_WATER_DENSITY,
} from '@earthkit/water/physics'

/** A hull's size: what it presses on the water and how it floats. */
export interface HullShape {
  /** Waterline length, stern to bow, metres. */
  lengthMeters: number
  /** Beam, port to starboard, metres. */
  beamMeters: number
  /** How deep it sits at rest, metres. */
  draftMeters: number
  /**
   * The share of the box `length × beam × draft` its hull fills below the waterline: about 0.4 for a planing motorboat,
   * 0.5 for a yacht or a trawler, 0.8 for a tanker. Sets how much water it displaces, so how tall its wake is. Default:
   * `BOAT_BLOCK_COEFFICIENT`.
   */
  blockCoefficient?: number
}

/** A patch of the water a boat presses or whitens, in the boat's frame. */
export interface HullPatch {
  /** Where its centre lies ahead of the hull's centre, metres (negative: astern). */
  forwardMeters: number
  lengthMeters: number
  widthMeters: number
  /** At its centre, pascals. */
  pressurePascals: number
  /** At its centre, per second. */
  foamPerSecond: number
}

/** A hull's block coefficient unless told otherwise: a yacht's or a trawler's. */
export const BOAT_BLOCK_COEFFICIENT = 0.5
/**
 * The Froude number (speed over √(g × length)) where a hull starts to plane and where it planes in full: its wetted
 * length shrinks aft to `BOAT_PLANING_WETTED_SHARE` of the waterline between the two, the weight it carries unchanged.
 */
export const BOAT_PLANING_FROUDE_NUMBERS = [0.5, 1.2] as const
/** The share of its waterline a hull planing in full keeps in the water. */
export const BOAT_PLANING_WETTED_SHARE = 0.45
/**
 * The Froude numbers over which a hull's bow wave starts to break and breaks in full (Baba's breaking bow waves begin
 * around 0.25 for full hulls): foam on either bow, and spray.
 */
export const BOAT_BOW_BREAKING_FROUDE_NUMBERS = [0.25, 0.45] as const
/** How white the turbulent wake behind the stern is where the boat just passed, 0 to 1 (before it fades). */
export const BOAT_STERN_FOAM = 0.7
/** How white the breaking bow wave leaves the water along the bows, 0 to 1, at full breaking. */
export const BOAT_BOW_FOAM = 0.35
/** Speeds over which the propeller wash and the stern's turbulence start to whiten the water, m/s. */
export const BOAT_STERN_FOAM_SPEEDS = [0.5, 2.5] as const

/**
 * How long a hull of a length takes to follow the sea unless told otherwise, seconds: 0.35 s at 11 m, as √(length / 11).
 *
 * @example
 * import { boatResponseSeconds } from '@earthkit/boats/hull'
 *
 * const responseSeconds = boatResponseSeconds(24)
 */
export const boatResponseSeconds = (lengthMeters: number): number => {
  return 0.35 * Math.sqrt(lengthMeters / 11)
}

/**
 * Speed over √(g × length): the hull's speed in units of its own wave's, which sets the wake's shape.
 *
 * @example
 * import { froudeNumber } from '@earthkit/boats/hull'
 *
 * const froude = froudeNumber(6, 12)
 */
export const froudeNumber = (speedMetersPerSecond: number, lengthMeters: number): number => {
  return Math.abs(speedMetersPerSecond) / Math.sqrt(WAVE_INTERACTION_GRAVITY * lengthMeters)
}

/**
 * How far a hull planes at a Froude number, 0 (displacement) to 1 (planing in full).
 *
 * @example
 * import { froudeNumber, planingShare } from '@earthkit/boats/hull'
 *
 * const planing = planingShare(froudeNumber(12, 12))
 */
export const planingShare = (froude: number): number => {
  return smoothstep(BOAT_PLANING_FROUDE_NUMBERS[0], BOAT_PLANING_FROUDE_NUMBERS[1], froude)
}

/**
 * What the hull presses: an ellipse over its waterline whose pressure (peak at the centre, (1 - r²)² across, as the water
 * package presses it) carries the weight of the water it displaces, ρ g × block coefficient × length × beam × draft.
 * Planing, it rides on its aft part: the patch shortens aft and presses harder, the weight the same.
 *
 * @example
 * import { hullPressurePatch } from '@earthkit/boats/hull'
 *
 * const patch = hullPressurePatch({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 6)
 * console.log(patch.pressurePascals)
 */
export const hullPressurePatch = (shape: HullShape, speedMetersPerSecond: number): HullPatch => {
  const { lengthMeters, beamMeters, draftMeters, blockCoefficient = BOAT_BLOCK_COEFFICIENT } = shape
  const planing = planingShare(froudeNumber(speedMetersPerSecond, lengthMeters))
  const wetted = 1 - (1 - BOAT_PLANING_WETTED_SHARE) * planing
  const patchLength = lengthMeters * wetted
  // ∫ (1 - r²)² over an ellipse of axes a and b is π a b / 3: the peak that carries the displaced weight.
  const weight = WAVE_INTERACTION_WATER_DENSITY * WAVE_INTERACTION_GRAVITY * blockCoefficient * lengthMeters * beamMeters * draftMeters
  const pressurePascals = (weight * 3) / ((Math.PI * patchLength * beamMeters) / 4)

  return { forwardMeters: (patchLength - lengthMeters) / 2, lengthMeters: patchLength, widthMeters: beamMeters, pressurePascals, foamPerSecond: 0 }
}

/**
 * The turbulent wake and propeller wash behind the stern: a patch a beam long right astern that whitens the water the
 * boat leaves to `BOAT_STERN_FOAM` (as it passes, its foam per second times the time it takes to pass a point).
 *
 * @example
 * import { sternFoamPatch } from '@earthkit/boats/hull'
 *
 * const patch = sternFoamPatch({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 6)
 * console.log(patch.foamPerSecond)
 */
export const sternFoamPatch = (shape: HullShape, speedMetersPerSecond: number): HullPatch => {
  const { lengthMeters, beamMeters } = shape
  const speed = Math.abs(speedMetersPerSecond)
  const patchLength = beamMeters
  const foam = BOAT_STERN_FOAM * smoothstep(BOAT_STERN_FOAM_SPEEDS[0], BOAT_STERN_FOAM_SPEEDS[1], speed)

  return {
    forwardMeters: -(lengthMeters + patchLength) / 2,
    lengthMeters: patchLength,
    widthMeters: beamMeters * 0.8,
    pressurePascals: 0,
    foamPerSecond: (foam * speed) / patchLength,
  }
}

/**
 * The breaking bow wave: a patch along the bows from the stem (`stemForwardMeters` ahead of the hull's centre, its waterline's;
 * default half its length), a little wider than the beam, whiter as the hull speeds up.
 *
 * @example
 * import { bowFoamPatch } from '@earthkit/boats/hull'
 *
 * const patch = bowFoamPatch({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 6)
 * console.log(patch.foamPerSecond)
 */
export const bowFoamPatch = (shape: HullShape, speedMetersPerSecond: number, stemForwardMeters = shape.lengthMeters / 2): HullPatch => {
  const { lengthMeters, beamMeters } = shape
  const speed = Math.abs(speedMetersPerSecond)
  const breaking = smoothstep(BOAT_BOW_BREAKING_FROUDE_NUMBERS[0], BOAT_BOW_BREAKING_FROUDE_NUMBERS[1], froudeNumber(speed, lengthMeters))
  const patchLength = lengthMeters * 0.3

  return {
    forwardMeters: stemForwardMeters - lengthMeters * 0.2,
    lengthMeters: patchLength,
    widthMeters: beamMeters * 1.4,
    pressurePascals: 0,
    foamPerSecond: (BOAT_BOW_FOAM * breaking * speed) / patchLength,
  }
}

/**
 * How far a patch presses the water down at a point `forwardMeters` ahead and `starboardMeters` to starboard of the
 * hull's centre where it stands still, as a share of its peak: its weight there.
 *
 * @example
 * import { hullPressurePatch, patchWeightAt } from '@earthkit/boats/hull'
 *
 * const patch = hullPressurePatch({ lengthMeters: 12, beamMeters: 4, draftMeters: 0.6 }, 0)
 * const weight = patchWeightAt(patch, 0, 0)
 */
export const patchWeightAt = (patch: HullPatch, forwardMeters: number, starboardMeters: number): number => {
  patchExtent.halfLengthMeters = patch.lengthMeters / 2
  patchExtent.halfWidthMeters = patch.widthMeters / 2

  return pressureWeight(forwardMeters - patch.forwardMeters, starboardMeters, patchExtent, numberInteractionArithmetic)
}

/** `patchWeightAt`'s patch halves, reused across calls. */
const patchExtent: PressurePatchExtent<number> = { halfLengthMeters: 0, halfWidthMeters: 0 }

const radii = { meridianRadius: 0, parallelRadius: 0 }

/** The WGS84 ellipsoid's radii of curvature along a meridian and along a parallel at a latitude, metres. Returns a shared object: read it before the next call. */
const curvatureRadii = (latitudeDegrees: number): { meridianRadius: number; parallelRadius: number } => {
  const latitude = (latitudeDegrees * Math.PI) / 180

  radii.meridianRadius = meridianRadiusOfCurvatureMeters(latitude)
  radii.parallelRadius = primeVerticalRadiusOfCurvatureMeters(latitude) * Math.cos(latitude)

  return radii
}

/** A geographic point and a heading from it, degrees (the heading clockwise from north). */
export interface GeographicHeading {
  /** Longitude, degrees. */
  longitudeDegrees: number
  /** Latitude, degrees. */
  latitudeDegrees: number
  /** Heading, degrees clockwise from north. */
  headingDegrees: number
}

/**
 * A point `forwardMeters` along `from`'s heading and `starboardMeters` to its right of `from`'s point, with the WGS84
 * ellipsoid's radii of curvature there: exact enough within a few kilometres.
 *
 * @example
 * import { offsetGeographic } from '@earthkit/boats/hull'
 *
 * // 100 m ahead of a boat heading east.
 * const ahead = offsetGeographic({ longitudeDegrees: 0.19, latitudeDegrees: 49.7, headingDegrees: 90 }, 100)
 */
export const offsetGeographic = (
  from: Readonly<GeographicHeading>,
  forwardMeters: number,
  starboardMeters = 0,
): { longitudeDegrees: number; latitudeDegrees: number } => {
  const { longitudeDegrees, latitudeDegrees, headingDegrees } = from
  const heading = (headingDegrees * Math.PI) / 180
  const { meridianRadius, parallelRadius } = curvatureRadii(latitudeDegrees)
  const east = forwardMeters * Math.sin(heading) + starboardMeters * Math.cos(heading)
  const north = forwardMeters * Math.cos(heading) - starboardMeters * Math.sin(heading)

  return {
    longitudeDegrees: longitudeDegrees + ((east / Math.max(parallelRadius, 1e-6)) * 180) / Math.PI,
    latitudeDegrees: latitudeDegrees + ((north / meridianRadius) * 180) / Math.PI,
  }
}

/**
 * How far east and north of a geographic point another lies, metres, with the WGS84 radii there: within a few kilometres.
 *
 * @example
 * import { geographicOffsetMeters } from '@earthkit/boats/hull'
 *
 * const { eastMeters, northMeters } = geographicOffsetMeters(0.19, 49.7, 0.2, 49.71)
 */
export const geographicOffsetMeters = (
  fromLongitudeDegrees: number,
  fromLatitudeDegrees: number,
  longitudeDegrees: number,
  latitudeDegrees: number,
): { eastMeters: number; northMeters: number } => {
  const { meridianRadius, parallelRadius } = curvatureRadii(fromLatitudeDegrees)
  // The shorter way round the antimeridian.
  const longitudeDifference = ((((longitudeDegrees - fromLongitudeDegrees) % 360) + 540) % 360) - 180

  return {
    eastMeters: (longitudeDifference * Math.PI * parallelRadius) / 180,
    northMeters: ((latitudeDegrees - fromLatitudeDegrees) * Math.PI * meridianRadius) / 180,
  }
}

/**
 * Internal: the smooth 0 to 1 ramp between two edges (0 below the first, 1 above the second) the hull model blends its Froude-number thresholds with.
 *
 * @example
 * // no-check
 * import { smoothstep } from './hull/hullModel.js'
 *
 * const share = smoothstep(0.25, 0.45, 0.35)
 */
export const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const parameter = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1)

  return parameter * parameter * (3 - 2 * parameter)
}
