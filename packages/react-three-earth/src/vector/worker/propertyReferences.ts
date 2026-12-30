/**
 * Which feature properties some expressions, filters or token strings can read, so a table builds only those. It errs
 * towards more: every string counts as a name. Worker-safe.
 */

/** The `{name}` of MapLibre's token strings (`text-field`, `icon-image`). */
const TOKEN = /\{([^{}]+)\}/g

/** Adds the names a value may read; false when it reads a name known only per feature. */
const collect = (value: unknown, names: Set<string>): boolean => {
  if (typeof value === 'string') {
    names.add(value)

    for (const match of value.matchAll(TOKEN)) names.add(match[1]!)

    return true
  }

  if (Array.isArray(value)) {
    const [operator, key] = value as unknown[]

    if (operator === 'properties' && value.length === 1) return false

    if ((operator === 'get' || operator === 'has') && typeof key !== 'string') return false

    return value.every(child => collect(child, names))
  }

  return typeof value !== 'object' || value === null || Object.values(value).every(child => collect(child, names))
}

/** The property names these style values can read, or null when they can read any. */
export const propertyReferences = (values: readonly unknown[]): ReadonlySet<string> | null => {
  const names = new Set<string>()

  return values.every(value => collect(value, names)) ? names : null
}
