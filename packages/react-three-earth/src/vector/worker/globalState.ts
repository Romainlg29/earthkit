import type { StyleDocument } from './styleDocument.js'

/**
 * The live `global-state` values compiled expressions read, from the style's `state` defaults and the values set at
 * runtime over them.
 */
export class GlobalState {
  /**
   * The values, mutated in place, never replaced: the compiled expressions hold this object, and MapLibre's `global-state`
   * expression reads it with `Object.keys` and `getOwn`, so it is a plain object, not a `Map`.
   */
  readonly values: Record<string, unknown> = {}
  /** Values set at runtime with `setGlobalStateProperty`, over the style's `state` defaults. */
  readonly overrides = new Map<string, unknown>()

  /** Sets a value at runtime; `undefined` returns it to the style's default (applied by `refresh`). */
  setOverride(name: string, value: unknown): void {
    if (value === undefined) this.overrides.delete(name)
    else this.overrides.set(name, value)
  }

  /** Recomputes the values in place from the style's defaults and the overrides; returns the names whose value changed. */
  refresh(defaults: NonNullable<StyleDocument['state']>): Set<string> {
    const names = new Set([...Object.keys(this.values), ...Object.keys(defaults), ...this.overrides.keys()])
    const changed = new Set<string>()

    for (const name of names) {
      const value = this.overrides.has(name) ? this.overrides.get(name) : defaults[name]?.default

      if (JSON.stringify(value) === JSON.stringify(this.values[name])) continue

      changed.add(name)
      if (value === undefined) Reflect.deleteProperty(this.values, name)
      else Reflect.set(this.values, name, value)
    }

    return changed
  }
}
