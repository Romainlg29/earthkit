import { withoutUndefined } from './precipitation.js'

/** What the `LensDroplets` effect (`@earthkit/weather/effects`) takes. */
export interface LensDropletsSettings {
  /** How wet the lens is, 0 to 1: the share of the places a drop can sit that hold one. 0 draws none (the pass stands by). Default: 0.4. */
  amount?: number
  /** A large drop's radius, as a share of the screen's height. Default: 0.025. */
  radius?: number
  /**
   * The clouds' base above the ellipsoid, metres: the lens dries above it, as no rain falls there. Never above
   * `PRECIPITATION_MAXIMUM_HEIGHT_METERS` (10 km). Default: Infinity (that limit).
   */
  ceilingMeters?: number
}

/** The settings a `LensDroplets` effect starts from. */
export const LENS_DROPLETS_DEFAULTS: Readonly<Required<LensDropletsSettings>> = { amount: 0.4, radius: 0.025, ceilingMeters: Infinity }

/**
 * Resolves settings against the defaults, throwing an error that states the fix on a value out of range.
 *
 * @example
 * import { resolveLensDropletsSettings } from '@earthkit/weather'
 *
 * const settings = resolveLensDropletsSettings({ amount: 0.6, radius: 0.03 })
 */
export const resolveLensDropletsSettings = (settings: LensDropletsSettings = {}): Required<LensDropletsSettings> => {
  const resolved = { ...LENS_DROPLETS_DEFAULTS, ...withoutUndefined(settings) }

  if (!(Number.isFinite(resolved.amount) && resolved.amount >= 0 && resolved.amount <= 1)) {
    throw new Error(`LensDroplets: amount must be between 0 (dry) and 1, got ${String(resolved.amount)}.`)
  }

  if (!(Number.isFinite(resolved.radius) && resolved.radius > 0 && resolved.radius <= 0.2)) {
    throw new Error(`LensDroplets: radius must be over 0 and at most 0.2 of the screen's height, got ${String(resolved.radius)}.`)
  }

  if (Number.isNaN(resolved.ceilingMeters)) throw new Error('LensDroplets: ceilingMeters must be a number (Infinity for the 10 km limit), got NaN.')

  return resolved
}
