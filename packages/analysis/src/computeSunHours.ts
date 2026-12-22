import { getSunDirectionECEF } from '@earthkit/globe/atmosphere'
import { Vector3 } from 'three'

import type { ElevationGrid } from './ElevationGrid.js'
import { finish } from './computeViewshed.js'

const DEGREES = Math.PI / 180

/** What `computeSunHours` is asked. */
export interface SunHoursOptions {
  /** The day: the one, in local solar time at the middle of the grid, that holds this instant. */
  date: Date
  /** Minutes between two positions of the sun. Default: 15. */
  stepMinutes?: number
}

/** The direct sunshine a grid gets in a day. */
export interface SunHoursResult {
  /** Hours of sunshine per point of the grid, in its order; NaN where the ground is not known. */
  hours: Float32Array
  /** Hours the sun is up over a flat plain there. */
  daylightHours: number
  meanHours: number
}

/** Where the sun stands in the sky of a place. */
export interface SunPosition {
  /** Clockwise from north. */
  azimuthDegrees: number
  /** Above the horizon; negative at night. */
  elevationDegrees: number
}

const sun = new Vector3()

/**
 * Where the sun stands in the sky of a place at a time, without the bending of light near the horizon.
 *
 * @example
 * ```ts
 * import { getSunPosition } from '@earthkit/analysis'
 *
 * const { azimuthDegrees, elevationDegrees } = getSunPosition([2.35, 48.86], new Date('2026-06-21T12:00:00Z'))
 * console.log(azimuthDegrees, elevationDegrees) // a little west of south, 64° up
 * ```
 */
export const getSunPosition = ([longitudeDegrees, latitudeDegrees]: readonly [number, number, ...unknown[]], date: Date): SunPosition => {
  getSunDirectionECEF(date, sun)
  const longitude = longitudeDegrees * DEGREES
  const latitude = latitudeDegrees * DEGREES
  const towards = Math.cos(longitude) * sun.x + Math.sin(longitude) * sun.y
  const east = -Math.sin(longitude) * sun.x + Math.cos(longitude) * sun.y
  const north = -Math.sin(latitude) * towards + Math.cos(latitude) * sun.z
  const up = Math.cos(latitude) * towards + Math.sin(latitude) * sun.z

  return { azimuthDegrees: (Math.atan2(east, north) / DEGREES + 360) % 360, elevationDegrees: Math.asin(Math.min(Math.max(up, -1), 1)) / DEGREES }
}

/** The start of the solar day at a longitude that holds an instant. */
const solarDayStart = (date: Date, longitudeDegrees: number): number => {
  const offset = (longitudeDegrees / 360) * 86_400_000

  return Math.floor((date.getTime() + offset) / 86_400_000) * 86_400_000 - offset
}

/** One position of the sun, as the shadow pass reads it. */
interface ShadowPass {
  grid: ElevationGrid
  /** The height of the shadows over each cell. */
  shadows: Float32Array
  hours: Float32Array
  stepHours: number
}

/** The way the shadows of one position of the sun run over the grid: lines of cells, each shaded by the one before. */
interface ShadowSweep {
  /** Lines in a grid, and cells in a line. */
  lines: number
  cells: number
  cellStride: number
  /** From the first cell of a line to that of the next, away from the sun. */
  lineStride: number
  firstLine: number
  /** From one line to the one before: the cells moved across, and how much lower the shadow gets. */
  drift: number
  fallMeters: number
}

const createShadowSweep = (grid: ElevationGrid, { azimuthDegrees, elevationDegrees }: SunPosition): ShadowSweep => {
  const { columns, rows } = grid
  // Towards the sun, in columns and rows (which count from the north).
  const toColumn = Math.sin(azimuthDegrees * DEGREES)
  const toRow = -Math.cos(azimuthDegrees * DEGREES)
  const alongRows = Math.abs(toRow) >= Math.abs(toColumn)
  const major = alongRows ? toRow : toColumn
  const lines = alongRows ? rows : columns
  const stride = alongRows ? columns : 1

  return {
    lines,
    cells: alongRows ? columns : rows,
    cellStride: alongRows ? 1 : columns,
    lineStride: major < 0 ? stride : -stride,
    firstLine: major < 0 ? 0 : (lines - 1) * stride,
    drift: (alongRows ? toColumn : toRow) / Math.abs(major),
    fallMeters: (grid.cellMeters(rows >> 1) / Math.abs(major)) * Math.tan(elevationDegrees * DEGREES),
  }
}

/**
 * Adds the sunshine of one position of the sun. Each cell takes the shadow of the ground from the cells towards the sun,
 * already done, lowered by the sun's slope: one pass over the grid, however far the shadows reach.
 *
 * @hot
 */
const addSunshine = ({ grid, shadows, hours, stepHours }: ShadowPass, sweep: ShadowSweep): void => {
  const { heights } = grid
  const { lines, cells, cellStride, lineStride, firstLine, drift, fallMeters } = sweep

  for (let step = 0; step < lines; step++) {
    const line = firstLine + step * lineStride

    for (let cell = 0; cell < cells; cell++) {
      const index = line + cell * cellStride
      const height = heights[index]!
      const from = cell + drift
      let shadow = -Infinity

      // Beyond the grid nothing is known to cast a shadow.
      if (step > 0 && from >= 0 && from <= cells - 1) {
        const low = Math.min(Math.floor(from), cells - 2)
        const first = shadows[line - lineStride + low * cellStride]!
        const second = shadows[line - lineStride + (low + 1) * cellStride]!

        shadow = first + (second - first) * (from - low) - fallMeters
      }

      if (height >= shadow) hours[index]! += stepHours

      // An unknown height casts none, and lets the others' pass.
      shadows[index] = height > shadow ? height : Math.max(shadow, -1e5)
    }
  }
}

/**
 * The part of `computeSunHours` that takes long, one position of the sun at a time.
 *
 * @internal
 */
// oxlint-disable-next-line func-style -- a generator has no arrow form
export function* sunHoursSteps(grid: ElevationGrid, { date, stepMinutes = 15 }: SunHoursOptions): Generator<number, SunHoursResult> {
  if (!(stepMinutes > 0 && stepMinutes <= 240)) throw new Error(`computeSunHours: stepMinutes must be between 0 and 240, got ${stepMinutes}.`)

  const count = grid.columns * grid.rows
  const pass: ShadowPass = { grid, shadows: new Float32Array(count), hours: new Float32Array(count), stepHours: stepMinutes / 60 }
  const middle = [grid.longitudeAt((grid.columns - 1) / 2), grid.latitudeAt((grid.rows - 1) / 2)] as const
  const dayStart = solarDayStart(date, middle[0])
  const steps = Math.round(1440 / stepMinutes)
  let daylightHours = 0

  for (let step = 0; step < steps; step++) {
    const sun = getSunPosition(middle, new Date(dayStart + (step + 0.5) * stepMinutes * 60_000))

    if (sun.elevationDegrees > 0) {
      daylightHours += pass.stepHours
      addSunshine(pass, createShadowSweep(grid, sun))
    }

    yield step / steps
  }

  let total = 0
  let known = 0

  for (let index = 0; index < count; index++) {
    if (Number.isNaN(grid.heights[index]!)) pass.hours[index] = Number.NaN
    else {
      total += pass.hours[index]!
      known++
    }
  }

  return { hours: pass.hours, daylightHours, meanHours: known === 0 ? 0 : total / known }
}

/**
 * The hours of direct sunshine each point of a grid gets in a day, in the shadows the terrain casts. Mountains outside the
 * grid cast none, so take it wider than the area looked at. Clouds are not counted.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { boundsAround, computeSunHours, createTerrainHeightQuery, ElevationGrid } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const grid = new ElevationGrid({ bounds: boundsAround([6.86, 45.92], 10_000), columns: 256, rows: 256 })
 * grid.sample(createTerrainHeightQuery(earth))
 * const { hours, daylightHours } = computeSunHours(grid, { date: new Date('2026-12-21T12:00:00Z') })
 * console.log(hours[0], 'of', daylightHours)
 * ```
 */
export const computeSunHours = (grid: ElevationGrid, options: SunHoursOptions): SunHoursResult => finish(sunHoursSteps(grid, options))
