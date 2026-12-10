import { compileScatterExpression, type CompiledScatterExpression, type ScatterExpression } from './expression.js'

/** The settings placing reads (a subset of `ScatterSettings`). */
export interface PlacementSettings {
  spacingMeters: number
  density: ScatterExpression
  patchCoverage: number
  patchSizeMeters: number
  slopeDegrees: readonly [number, number]
  elevationMeters: readonly [number, number]
  scale: ScatterExpression
  rotationDegrees: ScatterExpression
  alignToSurface: ScatterExpression
  tiltDegrees: ScatterExpression
  tiltDirectionDegrees: ScatterExpression
  heightOffsetMeters: ScatterExpression
  /** Which variant (geometry) each object is, from 0; null picks one at random, each as likely. */
  variant: ScatterExpression | null
  /** Numbers per object for the material, by name (at most `MAXIMUM_SCATTER_ATTRIBUTES`). */
  attributes?: Readonly<Record<string, ScatterExpression>>
  seed: number
}

/** The settings given per object, each an expression, with the salt its `['random']` and ranges read. */
export const OBJECT_SETTINGS = {
  scale: 7,
  rotationDegrees: 6,
  alignToSurface: 9,
  tiltDegrees: 10,
  tiltDirectionDegrees: 11,
  heightOffsetMeters: 12,
} as const satisfies Record<string, number>
/**
 * The names of the per-object settings: each an expression with its own random salt (`OBJECT_SETTINGS`).
 */
export type ObjectSettingName = keyof typeof OBJECT_SETTINGS
/** The salt `variant`'s `['random']` and ranges read, and the random pick without one. */
export const VARIANT_RANDOM_KEY = 14

/**
 * Internal: compiles `variant` (null: none, a random pick), throwing an error that names the fix.
 * @example
 * // no-check
 * const pick = compileVariant(['step', ['random'], 0, 0.7, 1])
 */
export const compileVariant = (variant: ScatterExpression | null): CompiledScatterExpression | null => {
  return variant === null ? null : compileScatterExpression(variant, 'variant', VARIANT_RANDOM_KEY)
}

/** The most numbers per object a scatter gives its material (`attributes`): each is one more vertex buffer. */
export const MAXIMUM_SCATTER_ATTRIBUTES = 4
/** The salt of the first attribute's `['random']` and ranges; the next ones count up from it. */
const ATTRIBUTE_RANDOM_KEY = 100

/** Throws an error that names the fix when an attribute's name cannot be a vertex buffer of its own. */
const validateAttributeName = (name: string): void => {
  // Lower case first, so each name has its own attribute (`hue` is `scatterHue`, which `Hue` would be too).
  if (!/^[a-z][A-Za-z0-9]*$/.test(name)) {
    throw new Error(`Scatter: the attribute name "${name}" must be letters and digits, starting with a lower-case letter (such as "hue").`)
  }

  if (name === 'instance') {
    throw new Error('Scatter: the attribute name "instance" is the scatter\'s own (`scatterInstance`); pick another, such as "variation".')
  }
}

/**
 * Internal: compiles the per-object attributes in their order, throwing an error that names the attribute and the fix.
 * @example
 * // no-check
 * const compiled = compileAttributes({ hue: ['random'] })
 */
export const compileAttributes = (attributes: Readonly<Record<string, ScatterExpression>> | undefined): CompiledScatterExpression[] => {
  const entries = Object.entries(attributes ?? {})

  if (entries.length > MAXIMUM_SCATTER_ATTRIBUTES) {
    throw new Error(
      `Scatter: attributes holds ${entries.length} numbers, at most ${MAXIMUM_SCATTER_ATTRIBUTES}: each is a vertex buffer of its own. Combine some in one expression, or drop those the material does not read.`,
    )
  }

  return entries.map(([name, expression], index) => {
    validateAttributeName(name)

    return compileScatterExpression(expression, `attributes.${name}`, ATTRIBUTE_RANDOM_KEY + index)
  })
}

/** The salt `density`'s `['random']` and ranges read (not 4, which decides whether a cell holds an object against it). */
const DENSITY_RANDOM_KEY = 13

/**
 * Internal: compiles `density`, which a number or an expression gives, throwing an error that names the fix.
 * @example
 * // no-check
 * const density = compileDensity(0.75)
 */
export const compileDensity = (density: ScatterExpression): CompiledScatterExpression => {
  if (typeof density === 'number' && !(density >= 0 && density <= 1)) {
    throw new Error(`Scatter: density must be between 0 and 1, or an expression, got ${density}.`)
  }

  return compileScatterExpression(density, 'density', DENSITY_RANDOM_KEY)
}

/**
 * Internal: compiles the per-object settings, throwing an error that names the setting and the fix.
 * @example
 * // no-check
 * const compiled = compileObjectSettings({ scale: [0.8, 1.2], rotationDegrees: [0, 360], alignToSurface: 0, tiltDegrees: 0, tiltDirectionDegrees: 0, heightOffsetMeters: 0 })
 */
export const compileObjectSettings = (settings: Pick<PlacementSettings, ObjectSettingName>): Record<ObjectSettingName, CompiledScatterExpression> => {
  return Object.fromEntries(
    Object.entries(OBJECT_SETTINGS).map(([name, salt]) => [name, compileScatterExpression(settings[name as ObjectSettingName], name, salt)]),
  ) as Record<ObjectSettingName, CompiledScatterExpression>
}
