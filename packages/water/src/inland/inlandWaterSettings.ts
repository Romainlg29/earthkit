import type { WaterOpticsOptions } from '../optics.js'
import { FLOW_MAXIMUM_SPEED } from './flowField.js'

/**
 * How rivers and lakes look and move. Every setting changes live, and none rebuilds a shader.
 */
export interface InlandWaterSettings extends WaterOpticsOptions {
  /** Colour of the river's bed and banks under the water, a CSS colour. Default: `'#6b5d45'`, wet gravel. */
  bedColor: string
  /** Silt the water carries, 0 (clear) to 1 (a river in flood, the colour of `siltColor`). Default: 0.05. */
  silt: number
  /** Colour of the silt, a CSS colour. Default: `'#7f7550'`. */
  siltColor: string
  /** How fast the bed falls away from the bank, metres down per metre out. Default: 0.25. */
  bankSlope: number
  /** The deepest the bed is taken to be, metres. Default: 4. */
  maximumDepthMeters: number
  /** How fast rivers flow, times each line's own speed (`speedMetersPerSecond` of the features). Default: 1. */
  flowSpeedFactor: number
  /** Ripples' steepness on flowing water, 0 for a mirror. Default: 1. */
  rippleStrength: number
  /** The wind raising ripples on still water, metres per second at 10 m. Default: 3. */
  windSpeedMetersPerSecond: number
  /** The direction the wind blows towards, degrees clockwise from north. Default: 90, a west wind. */
  windDirectionDegrees: number
  /** White water where the bed drops along the flow, 0 for none. Default: 1. */
  rapids: number
  /** How opaque the water is over the imagery, 0 to 1. Default: 1. */
  opacity: number
}

/**
 * Every setting's default: a clear lowland river in a light west wind.
 *
 * @example
 * ```ts
 * import { DEFAULT_INLAND_WATER_SETTINGS, InlandWater } from '@earthkit/water'
 *
 * const river = new InlandWater({ silt: DEFAULT_INLAND_WATER_SETTINGS.silt * 2 })
 * ```
 */
export const DEFAULT_INLAND_WATER_SETTINGS: Readonly<InlandWaterSettings> = {
  chlorophyllMilligramsPerCubicMeter: 4,
  salinityPartsPerThousand: 0,
  bedColor: '#6b5d45',
  silt: 0.05,
  siltColor: '#7f7550',
  bankSlope: 0.25,
  maximumDepthMeters: 4,
  flowSpeedFactor: 1,
  rippleStrength: 1,
  windSpeedMetersPerSecond: 3,
  windDirectionDegrees: 90,
  rapids: 1,
  opacity: 1,
}

/** Each number's range, where it is not merely 0 or more. */
const RANGES = new Map<keyof InlandWaterSettings, readonly [number, number]>([
  ['silt', [0, 1]],
  ['opacity', [0, 1]],
  ['windDirectionDegrees', [-360, 360]],
  ['flowSpeedFactor', [0, FLOW_MAXIMUM_SPEED]],
])

/**
 * The settings with their defaults, checked: errors state the fix. A setting given as undefined takes its default.
 *
 * @internal
 */
export const resolveInlandWaterSettings = (settings: Partial<InlandWaterSettings>): InlandWaterSettings => {
  const given = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<InlandWaterSettings>
  const resolved: InlandWaterSettings = { ...DEFAULT_INLAND_WATER_SETTINGS, ...given }

  for (const [name, value] of Object.entries(resolved)) {
    if (typeof value !== 'number') continue

    const [least, most] = RANGES.get(name as keyof InlandWaterSettings) ?? [0, Infinity]

    if (!(value >= least && value <= most)) {
      const range = most === Infinity ? `${least} or more` : `from ${least} to ${most}`

      throw new Error(`InlandWater: ${name} must be ${range}, got ${String(value)}.`)
    }
  }

  return resolved
}
