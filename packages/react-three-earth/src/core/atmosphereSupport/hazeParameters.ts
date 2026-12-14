import { HAZE_PARAMETERS } from '../../atmosphere/AtmosphereModel.js'
import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'

/** A deep copy of a field of `AtmosphereParameters`: vectors cloned, plain objects (`textureSizesTexels`) copied. */
const copyField = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object') return value

  if ('clone' in value && typeof value.clone === 'function') return (value.clone as () => unknown).call(value)

  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, copyField(field)]))
}

/**
 * A copy of the parameters, of the same class, that the atmosphere owns: `setParameters` changes it, never the app's.
 *
 * @internal
 */
export const copyParameters = <Parameters extends AtmosphereParameters>(parameters: Parameters): Parameters => {
  const copy = Object.create(Object.getPrototypeOf(parameters) as object) as Record<string, unknown>

  for (const [key, value] of Object.entries(parameters)) copy[key] = copyField(value)

  return copy as unknown as Parameters
}

/**
 * The haze's fields of some parameters (`HAZE_PARAMETERS`).
 *
 * @internal
 */
export type Haze = Pick<AtmosphereParameters, (typeof HAZE_PARAMETERS)[number]>

/**
 * Copies the haze's fields from some parameters into others.
 *
 * @internal
 */
export const copyHaze = (from: Haze, to: Haze): void => {
  to.mieScatteringPerMeter = from.mieScatteringPerMeter.clone()
  to.mieExtinctionPerMeter = from.mieExtinctionPerMeter.clone()
  to.mieScaleHeightMeters = from.mieScaleHeightMeters
  to.miePhaseAsymmetry = from.miePhaseAsymmetry
}

/**
 * Whether two parameters have the same haze.
 *
 * @internal
 */
export const sameHaze = (left: Haze, right: Haze): boolean => {
  return HAZE_PARAMETERS.every(key => JSON.stringify(left[key]) === JSON.stringify(right[key]))
}

/**
 * The fields of `parameters` that differ from `current` and the haze cannot carry (`HAZE_PARAMETERS`).
 *
 * @internal
 */
export const fieldsBeyondHaze = (current: AtmosphereParameters, parameters: AtmosphereParameters): string[] => {
  const haze: readonly string[] = HAZE_PARAMETERS
  const keys = new Set([...Object.keys(current), ...Object.keys(parameters)])
  const fields: string[] = []

  for (const key of keys) {
    if (haze.includes(key)) continue

    const currentValue: unknown = (current as unknown as Record<string, unknown>)[key]
    const nextValue: unknown = (parameters as unknown as Record<string, unknown>)[key]

    if (currentValue !== nextValue && JSON.stringify(currentValue) !== JSON.stringify(nextValue)) fields.push(key)
  }

  return fields
}
