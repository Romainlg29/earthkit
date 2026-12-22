import { Color, type ColorRepresentation } from 'three'

import type { ElevationGrid } from './ElevationGrid.js'
import { GridAnalysis, type AnalysisArea } from './GridAnalysis.js'
import { sunHoursSteps, type SunHoursResult } from './computeSunHours.js'

/** The settings of `SunHours`, all of which can change while it runs. */
export interface SunHoursSettings {
  /** The middle of the square looked at: `[longitudeDegrees, latitudeDegrees]`. Null: nothing is shown. Default: null. */
  center?: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]] | null
  /** Default: 5000. */
  radiusMeters?: number
  /** Points along each side of the square. Default: 256. */
  resolution?: number
  /** The day, in local solar time there. Default: today. */
  date?: Date
  /** Minutes between two positions of the sun. Default: 15. */
  stepMinutes?: number
  /** Colours from no sunshine to all the daylight there is, evenly spread. Default: deep blue, purple, orange, pale yellow. */
  colors?: readonly ColorRepresentation[]
  /** Default: 0.6. */
  opacity?: number
}

/** @internal */
export const createSunHoursDefaults = (): Required<SunHoursSettings> => ({
  center: null,
  radiusMeters: 5000,
  resolution: 256,
  date: new Date(),
  stepMinutes: 15,
  colors: ['#1c2a6b', '#8a3f8f', '#f0803c', '#fff3b0'],
  opacity: 0.6,
})

const LOOK_SETTINGS = new Set(['colors', 'opacity'])

/** What tells two values of a setting apart: arrays and dates are new objects in every render. */
const settingKey = (value: unknown): unknown => (value instanceof Date ? value.getTime() : Array.isArray(value) ? value.join() : value)

/**
 * The hours of direct sunshine the ground gets in a day, painted on the terrain: where to build, plant, camp or put solar
 * panels. Its state holds the hours of every point. A plugin: install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { SunHours } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const sunHours = new SunHours({ center: [6.86, 45.92], radiusMeters: 8000, date: new Date('2026-12-21T12:00:00Z') })
 *
 * earth.addPlugin(sunHours)
 * sunHours.subscribe(({ result }) => console.log(result?.meanHours, 'of', result?.daylightHours))
 * ```
 */
export class SunHours extends GridAnalysis<SunHoursResult> {
  readonly settings: Required<SunHoursSettings> = createSunHoursDefaults()

  constructor({ name = 'sun-hours', ...settings }: SunHoursSettings & { name?: string } = {}) {
    super(name)
    this.setSettings(settings)
  }

  /** Changes some settings; the others stay. Colours and opacity alone work nothing out again. */
  setSettings(settings: SunHoursSettings): void {
    if (settings.colors?.length === 0) throw new Error('SunHours: colors needs one colour or more.')

    const changed = Object.entries(settings).filter(
      ([key, value]) => value !== undefined && settingKey(value) !== settingKey(this.settings[key as keyof SunHoursSettings]),
    )

    if (changed.length === 0) return

    Object.assign(this.settings, Object.fromEntries(changed))
    this.raster.opacity.value = this.settings.opacity
    if (changed.every(([key]) => LOOK_SETTINGS.has(key))) this.repaint()
    else this.restart()
  }

  /** The hours at a place in the last result, or null outside it. */
  hoursAt(longitudeDegrees: number, latitudeDegrees: number): number | null {
    const { grid, result } = this.state

    if (grid === null || result === null) return null

    const column = Math.round(grid.columnOf(longitudeDegrees))
    const row = Math.round(grid.rowOf(latitudeDegrees))
    const inside = column >= 0 && row >= 0 && column < grid.columns && row < grid.rows
    const hours = inside ? result.hours[row * grid.columns + column]! : Number.NaN

    return Number.isNaN(hours) ? null : hours
  }

  protected readArea(): AnalysisArea | null {
    const { center, radiusMeters, resolution } = this.settings

    return center === null ? null : { center, radiusMeters, resolution }
  }

  protected analyse(grid: ElevationGrid): Generator<number, SunHoursResult> | null {
    if (grid.missingShare === 1) return null

    return sunHoursSteps(grid, { date: this.settings.date, stepMinutes: this.settings.stepMinutes })
  }

  protected paint(_grid: ElevationGrid, { hours, daylightHours }: SunHoursResult, pixels: Uint8Array): void {
    const colors = this.settings.colors.map(value => new Color(value))
    const mixed = new Color()

    for (const [index, value] of hours.entries()) {
      if (Number.isNaN(value)) continue

      const place = daylightHours === 0 ? 0 : (value / daylightHours) * (colors.length - 1)
      const stop = Math.min(Math.floor(place), colors.length - 1)
      const hex = mixed.lerpColors(colors[stop]!, colors[Math.min(stop + 1, colors.length - 1)]!, place - stop).getHex()

      pixels[index * 4] = (hex >> 16) & 255
      pixels[index * 4 + 1] = (hex >> 8) & 255
      pixels[index * 4 + 2] = hex & 255
      pixels[index * 4 + 3] = 255
    }
  }
}
