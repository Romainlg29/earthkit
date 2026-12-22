import { EARTH_MEAN_RADIUS_METERS, greatCircleDistanceMeters } from '@earthkit/globe/geodesy'

import type { HeightQuery } from './ElevationGrid.js'

/**
 * How much the air bends light down, as a share of the Earth's curve: surveyors' usual 0.13. Radio waves bend more, by
 * about 0.25.
 */
export const DEFAULT_REFRACTION = 0.13

/**
 * The Earth's radius as light bent by the air sees it.
 *
 * @internal
 */
export const effectiveRadiusMeters = (refraction: number): number => {
  if (!(refraction >= 0 && refraction < 1)) throw new Error(`refraction must be from 0 to below 1 (0.13 for light), got ${refraction}.`)

  return EARTH_MEAN_RADIUS_METERS / (1 - refraction)
}

/** An end of a line of sight. */
export interface SightPoint {
  position: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]]
  /** Above the ground: an eye at 1.7, a mast at 30. Default: 1.7. */
  heightAboveGroundMeters?: number
}

/** One point of the ground along a line of sight. */
export interface SightSample {
  longitudeDegrees: number
  latitudeDegrees: number
  distanceMeters: number
  /** The ground's height, or null where it is not known. */
  groundHeightMeters: number | null
  /** The line's height there. */
  lineHeightMeters: number
}

/** What `computeLineOfSight` finds. */
export interface LineOfSightResult {
  /** Whether the ends see each other, as far as the ground is known. */
  visible: boolean
  /** Whether the ground was known all along the line. */
  complete: boolean
  distanceMeters: number
  /** The first ground in the way, from the observer. */
  obstruction: SightSample | null
  /** The least room between the line and the ground: how far a mast could come down, or, negative, about how much is in the way. */
  clearanceMeters: number
  /** Points along the line from the observer, the ends included: for a profile. */
  samples: SightSample[]
}

/** The options of `computeLineOfSight`. */
export interface LineOfSightOptions {
  /** Points looked at along the way. Default: 256. */
  sampleCount?: number
  /** Default: `DEFAULT_REFRACTION`, 0.13. */
  refraction?: number
}

const DEFAULT_HEIGHT_METERS = 1.7

/**
 * Whether two places see each other over the terrain, with the Earth's curve and the bending of light. Throws when the
 * ground at either end is not known.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { computeLineOfSight, createTerrainHeightQuery } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const { visible, obstruction } = computeLineOfSight(
 *   { position: [6.63, 46.52], heightAboveGroundMeters: 30 },
 *   { position: [6.86, 45.83] },
 *   createTerrainHeightQuery(earth),
 * )
 * console.log(visible, obstruction?.distanceMeters)
 * ```
 */
export const computeLineOfSight = (
  observer: SightPoint,
  target: SightPoint,
  heightAt: HeightQuery,
  { sampleCount = 256, refraction = DEFAULT_REFRACTION }: LineOfSightOptions = {},
): LineOfSightResult => {
  const [fromLongitude, fromLatitude] = observer.position
  const [toLongitude, toLatitude] = target.position
  const observerGround = heightAt(fromLongitude, fromLatitude)
  const targetGround = heightAt(toLongitude, toLatitude)

  if (observerGround === null || targetGround === null) {
    throw new Error('computeLineOfSight: the ground at both ends must be known; wait for the terrain to load there (heightAt returned null).')
  }

  const count = Math.max(2, Math.round(sampleCount))
  const radius = effectiveRadiusMeters(refraction)
  const distanceMeters = greatCircleDistanceMeters([fromLongitude, fromLatitude], [toLongitude, toLatitude])
  const start = observerGround + (observer.heightAboveGroundMeters ?? DEFAULT_HEIGHT_METERS)
  const end = targetGround + (target.heightAboveGroundMeters ?? DEFAULT_HEIGHT_METERS)
  const samples: SightSample[] = []
  let obstruction: SightSample | null = null
  let clearanceMeters = Infinity
  let complete = true

  for (let index = 0; index < count; index++) {
    const share = index / (count - 1)
    const along = share * distanceMeters
    const [longitudeDegrees, latitudeDegrees] = greatCirclePoint([fromLongitude, fromLatitude], [toLongitude, toLatitude], share)
    const groundHeightMeters = heightAt(longitudeDegrees, latitudeDegrees)
    // The line is straight while the sea curves away under it: seen from the sea, it dips between its ends.
    const lineHeightMeters = start + (end - start) * share - (along * (distanceMeters - along)) / (2 * radius)
    const sample = { longitudeDegrees, latitudeDegrees, distanceMeters: along, groundHeightMeters, lineHeightMeters }

    samples.push(sample)
    if (groundHeightMeters === null) {
      complete = false
      continue
    }

    const room = lineHeightMeters - groundHeightMeters

    // The ends stand on the ground, whatever their height.
    if (index > 0 && index < count - 1) {
      clearanceMeters = Math.min(clearanceMeters, room)
      if (room < 0) obstruction ??= sample
    }
  }

  return { visible: obstruction === null, complete, distanceMeters, obstruction, clearanceMeters, samples }
}

const DEGREES = Math.PI / 180

/**
 * A share of the way along the great circle between two positions.
 *
 * @internal
 */
export const greatCirclePoint = (
  from: readonly [number, number],
  to: readonly [number, number],
  share: number,
): [longitudeDegrees: number, latitudeDegrees: number] => {
  const angle = greatCircleDistanceMeters([from[0], from[1]], [to[0], to[1]]) / EARTH_MEAN_RADIUS_METERS

  if (angle < 1e-12) return [from[0], from[1]]

  const start = Math.sin((1 - share) * angle) / Math.sin(angle)
  const end = Math.sin(share * angle) / Math.sin(angle)
  const fromAcross = Math.cos(from[1] * DEGREES) * start
  const toAcross = Math.cos(to[1] * DEGREES) * end
  const x = fromAcross * Math.cos(from[0] * DEGREES) + toAcross * Math.cos(to[0] * DEGREES)
  const y = fromAcross * Math.sin(from[0] * DEGREES) + toAcross * Math.sin(to[0] * DEGREES)
  const z = Math.sin(from[1] * DEGREES) * start + Math.sin(to[1] * DEGREES) * end

  return [Math.atan2(y, x) / DEGREES, Math.atan2(z, Math.hypot(x, y)) / DEGREES]
}
