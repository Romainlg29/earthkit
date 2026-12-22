import { Color } from 'three'

/** What decides where grass grows and how it looks. Every one changes live (`Grass.setSettings`), with no shader rebuild. */
export interface GrassSettings {
  /**
   * The distance between two blades near the camera, metres: what the grass costs most by. Blades thin out with distance,
   * and those left widen to cover as much. Default: 0.1, a hundred blades a square metre.
   */
  spacingMeters: number
  /** Out to this distance from the camera blades are drawn, metres, shrinking into the ground over the last quarter. Default: 140. */
  distanceMeters: number
  /**
   * Out to this distance the ground is shaded as the meadow seen from afar, metres: the blades' colours, the same patches
   * and the same gusts crossing them, fading over the outer half. 0 leaves the ground as it is. Default: 4000.
   */
  meadowDistanceMeters: number
  /** How much the meadow covers the ground's own colour (its imagery), 0 to 1. Default: 0.85. */
  meadowOpacity: number
  /** The blades' height, metres. Default: 0.45. */
  bladeHeightMeters: number
  /** How much shorter a blade may be than `bladeHeightMeters`, 0 (all alike) to 1. Default: 0.5. */
  heightVariation: number
  /** The width of a blade at its root near the camera, metres. Default: 0.03. */
  bladeWidthMeters: number
  /** The blades' colour at the root, a CSS colour. Default: `'#23391a'`. */
  rootColor: string
  /** The blades' colour at the tip, a CSS colour. Default: `'#64802f'`. */
  tipColor: string
  /** The colour of the dry patches' tips, a CSS colour. Default: `'#9a8850'`. */
  dryColor: string
  /** How much of the meadow turns to `dryColor`, in patches, 0 (none) to 1 (all). Default: 0.3. */
  dryness: number
  /** The slopes grass grows on, degrees from `minimum` to `maximum`. Default: `[0, 38]`. */
  slopeDegrees: readonly [number, number]
  /** The elevations grass grows at, metres above the ellipsoid. Default: `[1, 2400]`. */
  elevationMeters: readonly [number, number]
  /** The wind, metres per second: how far the blades lean and how fast the gusts roll. 0 holds them still. Default: 5. */
  windSpeedMetersPerSecond: number
  /** The compass direction the wind blows towards, degrees (0 north, 90 east), as the scatter's wind sway. Default: 90. */
  windDirectionDegrees: number
}

/** Every setting's default. */
export const DEFAULT_GRASS_SETTINGS: Readonly<GrassSettings> = {
  spacingMeters: 0.1,
  distanceMeters: 140,
  meadowDistanceMeters: 4000,
  meadowOpacity: 0.85,
  bladeHeightMeters: 0.45,
  heightVariation: 0.5,
  bladeWidthMeters: 0.03,
  rootColor: '#23391a',
  tipColor: '#64802f',
  dryColor: '#9a8850',
  dryness: 0.3,
  slopeDegrees: [0, 38],
  elevationMeters: [1, 2400],
  windSpeedMetersPerSecond: 5,
  windDirectionDegrees: 90,
}

/** The least and most each numeric setting takes. */
const NUMBER_RANGES: readonly (readonly [keyof GrassSettings, number, number])[] = [
  ['spacingMeters', 0.05, 5],
  ['distanceMeters', 5, 1000],
  ['meadowDistanceMeters', 0, 100_000],
  ['meadowOpacity', 0, 1],
  ['bladeHeightMeters', 0.02, 10],
  ['heightVariation', 0, 1],
  ['bladeWidthMeters', 0.001, 1],
  ['dryness', 0, 1],
  ['windSpeedMetersPerSecond', 0, 60],
  ['windDirectionDegrees', -Infinity, Infinity],
]
const COLOR_SETTINGS = ['rootColor', 'tipColor', 'dryColor'] as const
const RANGE_SETTINGS = ['slopeDegrees', 'elevationMeters'] as const

const checkColor = (name: string, value: unknown): void => {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`Grass: ${name} must be a CSS colour string such as '#64802f', got ${String(value)}.`)
}

const checkRange = (name: string, value: unknown): void => {
  const range = value as readonly unknown[]

  if (!Array.isArray(value) || value.length !== 2 || typeof range[0] !== 'number' || typeof range[1] !== 'number' || !(range[0] <= range[1])) {
    throw new Error(`Grass: ${name} must be [minimum, maximum], the minimum first, got ${JSON.stringify(value)}.`)
  }
}

/**
 * The settings with their defaults, checked: errors state the fix. Settings left out (or undefined) take their default.
 * @example
 * import { resolveGrassSettings } from '@earthkit/scatter/grass'
 *
 * resolveGrassSettings({ bladeHeightMeters: 0.8 }).spacingMeters // 0.1
 */
export const resolveGrassSettings = (settings: Partial<GrassSettings>): GrassSettings => {
  const given = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<GrassSettings>
  const resolved: GrassSettings = { ...DEFAULT_GRASS_SETTINGS, ...given }

  for (const [name, minimum, maximum] of NUMBER_RANGES) {
    const value = resolved[name]

    if (typeof value !== 'number' || Number.isNaN(value) || value < minimum || value > maximum) {
      throw new Error(`Grass: ${name} must be a number from ${minimum} to ${maximum}, got ${String(value)}.`)
    }
  }

  for (const name of COLOR_SETTINGS) checkColor(name, resolved[name])

  for (const name of RANGE_SETTINGS) checkRange(name, resolved[name])

  return resolved
}

const scratchColor = new Color()

/**
 * A CSS colour as linear RGB, into `target`.
 *
 * @internal
 */
export const linearColor = (color: string, target: { value: Color }): void => void target.value.copy(scratchColor.set(color))
