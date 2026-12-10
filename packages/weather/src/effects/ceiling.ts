/**
 * The highest the drops fall from, metres above the ellipsoid, whatever the ceiling: a camera above it (an aircraft, the
 * globe from orbit) sees no rain or snow, and its lens stays dry.
 */
export const PRECIPITATION_MAXIMUM_HEIGHT_METERS = 10_000

/** Over this height under the ceiling, metres, the drops fade out. */
export const CEILING_FADE_METERS = 30

/** A ceiling as the effects use it: never above `PRECIPITATION_MAXIMUM_HEIGHT_METERS`. */
export const effectiveCeilingMeters = (ceilingMeters: number): number => {
  return Math.min(ceilingMeters, PRECIPITATION_MAXIMUM_HEIGHT_METERS)
}

/** How much of the rain reaches a camera at a height, 0 to 1: all below the ceiling, none from `CEILING_FADE_METERS` above it. */
export const shareBelowCeiling = (heightMeters: number, ceilingMeters: number): number => {
  return Math.min(Math.max((effectiveCeilingMeters(ceilingMeters) + CEILING_FADE_METERS - heightMeters) / CEILING_FADE_METERS, 0), 1)
}
