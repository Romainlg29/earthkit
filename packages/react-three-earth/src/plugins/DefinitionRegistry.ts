import { readRevision } from '../atmosphere/DrawnValues.js'
import { addListener, notifyListeners } from './listeners.js'

/** What a registry's errors call its definitions. */
export interface DefinitionRegistryNames {
  /** The registry's class, for the console: `SkyLayerRegistry`. */
  registry: string
  /** The plugin context's method that registers: `registerSkyLayer`. */
  method: string
  /** One definition, in words: `sky layer`. */
  definition: string
}

/**
 * The definitions plugins installed on one `Earth`, by their unique name: what its registries of terrain shadings, symbol
 * effects, sky layers and sun shadows share. Not exported from the package: use the registries.
 *
 * @internal
 */
export class DefinitionRegistry<Definition extends { name: string }> {
  protected readonly definitions = new Map<string, Definition>()
  protected readonly listeners = new Set<() => void>()
  protected versionValue = 0

  constructor(
    protected readonly names: DefinitionRegistryNames,
    /** Throws an error that states the fix for a definition that cannot work. */
    protected readonly validate: (definition: Definition) => void,
  ) {}

  /** Counts the changes: whatever was built from the definitions is stale when it differs. */
  get version(): number {
    return this.versionValue
  }

  /** Adds a definition. Returns a function that removes it. Throws when the name is taken, stating the fix. */
  register(definition: Definition): () => void {
    this.validate(definition)
    if (this.definitions.has(definition.name)) {
      throw new Error(
        `${this.names.method}: the ${this.names.definition} "${definition.name}" is already registered by another plugin; remove that plugin first.`,
      )
    }

    this.definitions.set(definition.name, definition)
    this.notify()

    return () => {
      if (this.definitions.get(definition.name) !== definition) return

      this.definitions.delete(definition.name)
      this.notify()
    }
  }

  get(name: string): Definition | undefined {
    return this.definitions.get(name)
  }

  has(name: string): boolean {
    return this.definitions.has(name)
  }

  get size(): number {
    return this.definitions.size
  }

  /** The definitions in the order they were registered. */
  ordered(): Definition[] {
    return [...this.definitions.values()]
  }

  /** Calls `listener` after each change. Returns a function that removes it. */
  subscribe(listener: () => void): () => void {
    return addListener(this.listeners, listener)
  }

  protected notify(): void {
    this.versionValue++
    notifyListeners(this.listeners, this.names.registry)
  }
}

/**
 * A registry whose definitions are drawn into a map that rests while nothing changed (`SkyLayerMap`, `SunShadowMap`).
 *
 * @internal
 */
export class DrawnDefinitionRegistry<Definition extends { name: string; revision?: number | (() => number) }> extends DefinitionRegistry<Definition> {
  /**
   * One number that changes when any definition's `revision` does; NaN when one has none (it is then redrawn every frame).
   *
   * @hot
   */
  revision(): number {
    let combined = 0

    // Weighted by the order: two that change by opposite amounts do not cancel out.
    for (const { revision } of this.definitions.values()) combined = combined * 31 + readRevision(revision)

    return combined
  }
}
