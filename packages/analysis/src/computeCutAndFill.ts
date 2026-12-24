import { EARTH_MEAN_RADIUS_METERS } from '@earthkit/globe/geodesy'

import type { HeightQuery } from './ElevationGrid.js'

const DEGREES = Math.PI / 180

/** A place, as GeoJSON writes it; a height after the two is ignored. */
export type AnalysisPosition = readonly number[]

/** What `computeCutAndFill` is asked. */
export interface CutAndFillOptions {
  /** The height to level the ground to. Null: the one that needs no soil brought or taken away. Default: null. */
  targetHeightMeters?: number | null
  /** Heights read along the longer side of the area. More are slower and more exact. Default: 128. */
  samples?: number
}

/** The earth to move to level an area. */
export interface CutAndFillResult {
  targetHeightMeters: number
  /** To dig away above the target. */
  cutCubicMeters: number
  /** To bring in below it. */
  fillCubicMeters: number
  areaSquareMeters: number
  meanHeightMeters: number
  lowestMeters: number
  highestMeters: number
  /** The share of the area whose ground is not known, left out of the volumes. */
  missingShare: number
}

/** Whether a point lies in a polygon's rings: inside the first, outside its holes. */
const isInside = (longitude: number, latitude: number, rings: readonly (readonly AnalysisPosition[])[]): boolean => {
  let inside = false

  for (const ring of rings) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const [x = 0, y = 0] = ring[index]!
      const [previousX = 0, previousY = 0] = ring[previous]!

      if (y > latitude !== previousY > latitude && longitude < ((previousX - x) * (latitude - y)) / (previousY - y) + x) inside = !inside
    }
  }

  return inside
}

/** The rings with each longitude beside the last: a polygon across the antimeridian in one piece, its holes with it. */
const unwrapRings = (rings: readonly (readonly AnalysisPosition[])[]): AnalysisPosition[][] => {
  const start = rings[0]?.[0]?.[0] ?? 0

  return rings.map(ring => {
    let last = start

    return ring.map(([longitude = 0, latitude = 0]) => {
      last = longitude - Math.round((longitude - last) / 360) * 360

      return [last, latitude]
    })
  })
}

/** The heights read inside the polygon, each with the area it stands for. */
interface Soundings {
  heights: number[]
  areas: number[]
  areaSquareMeters: number
}

const sound = (rings: readonly (readonly AnalysisPosition[])[], heightAt: HeightQuery, samples: number): Soundings => {
  const outer = rings[0] ?? []
  const longitudes = outer.map(position => position[0]!)
  const latitudes = outer.map(position => position[1]!)
  const west = Math.min(...longitudes)
  const south = Math.min(...latitudes)
  const width = Math.max(...longitudes) - west
  const height = Math.max(...latitudes) - south
  const shrink = Math.cos((south + height / 2) * DEGREES)
  const step = Math.max(width * shrink, height) / samples
  const columns = Math.max(1, Math.round((width * shrink) / step))
  const rows = Math.max(1, Math.round(height / step))
  const soundings: Soundings = { heights: [], areas: [], areaSquareMeters: 0 }

  for (let row = 0; row < rows; row++) {
    const latitude = south + ((row + 0.5) * height) / rows
    const area = (width / columns) * (height / rows) * DEGREES * DEGREES * EARTH_MEAN_RADIUS_METERS ** 2 * Math.cos(latitude * DEGREES)

    for (let column = 0; column < columns; column++) {
      const longitude = west + ((column + 0.5) * width) / columns

      if (!isInside(longitude, latitude, rings)) continue

      const ground = heightAt(longitude, latitude)

      soundings.areaSquareMeters += area
      if (ground === null) continue

      soundings.heights.push(ground)
      soundings.areas.push(area)
    }
  }

  return soundings
}

/**
 * How much earth to dig away and bring in to level a polygon to a height: a building plot, a runway, a reservoir (its fill
 * is the water it would hold).
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { computeCutAndFill, createTerrainHeightQuery } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const plot = [[[5.72, 45.18], [5.73, 45.18], [5.73, 45.19], [5.72, 45.19], [5.72, 45.18]]]
 * const { targetHeightMeters, cutCubicMeters } = computeCutAndFill(plot, createTerrainHeightQuery(earth))
 * console.log(`Level at ${targetHeightMeters.toFixed(1)} m, moving ${Math.round(cutCubicMeters)} m³`)
 * ```
 */
export const computeCutAndFill = (
  /** A GeoJSON polygon's `coordinates`: its outline, then its holes. */
  rings: readonly (readonly AnalysisPosition[])[],
  heightAt: HeightQuery,
  { targetHeightMeters = null, samples = 128 }: CutAndFillOptions = {},
): CutAndFillResult => {
  if ((rings[0]?.length ?? 0) < 3) {
    throw new Error("computeCutAndFill: pass a polygon's coordinates, [outline, ...holes], with 3 positions or more in the outline.")
  }

  const { heights, areas, areaSquareMeters } = sound(unwrapRings(rings), heightAt, Math.max(1, samples))
  let known = 0
  let weighted = 0
  let lowestMeters = Infinity
  let highestMeters = -Infinity

  for (const [index, height] of heights.entries()) {
    known += areas[index]!
    weighted += height * areas[index]!
    lowestMeters = Math.min(lowestMeters, height)
    highestMeters = Math.max(highestMeters, height)
  }

  const meanHeightMeters = known === 0 ? Number.NaN : weighted / known
  // At the mean height, what is dug away fills the hollows.
  const target = targetHeightMeters ?? meanHeightMeters
  let cutCubicMeters = 0
  let fillCubicMeters = 0

  for (const [index, height] of heights.entries()) {
    const above = (height - target) * areas[index]!

    if (above > 0) cutCubicMeters += above
    else fillCubicMeters -= above
  }

  return {
    targetHeightMeters: target,
    cutCubicMeters,
    fillCubicMeters,
    areaSquareMeters,
    meanHeightMeters,
    lowestMeters: known === 0 ? Number.NaN : lowestMeters,
    highestMeters: known === 0 ? Number.NaN : highestMeters,
    missingShare: areaSquareMeters === 0 ? 1 : 1 - known / areaSquareMeters,
  }
}
