import type { Node } from 'three/webgpu'

/**
 * Where a sun shadow is read: per fragment of every material the atmosphere's sunlight shades, and, with the atmosphere's
 * `lightShafts`, at points in the air along each pixel's ray (above, below or inside whatever casts the shadow).
 */
export interface SunShadowInputs {
  /** The fragment's ECEF position, kilometres. */
  positionKilometers: Node<'vec3'>
  /** Towards the light, unit, in ECEF axes. */
  lightDirection: Node<'vec3'>
  /**
   * The fragment's size on the screen at its distance, or the spacing of the light shafts' samples, kilometres: skip
   * detail finer than it (a shadow's noise octaves).
   */
  pixelSizeKilometers: Node<'float'>
}

/**
 * Something of a plugin's that stands between the sun and the ground: a cloud layer, smoke, an eclipse. The
 * atmosphere's light (`AtmosphereLight`) dims its direct sunlight by `transmittance` on every material it shades
 * (terrain, sea, buildings, models); the sky's diffuse light stays. Several shadows multiply.
 *
 * `transmittance` runs once per shader, not per frame. Animate through your own `uniform`, updated in
 * `context.onUpdate`. Registering or removing a shadow rebuilds the lit materials' shaders once.
 */
export interface SunShadowDefinition {
  /** Unique on an earth, npm-style: `'@earthkit/clouds'`. */
  name: string
  /** The share of the direct light that reaches the fragment, 0 (shadowed) to 1 (in the sun). */
  transmittance(inputs: SunShadowInputs): Node<'float'>
}

/** Checks a definition, throwing an error that states the fix. */
export function validateSunShadow(definition: SunShadowDefinition): void {
  const { name } = definition
  if (typeof name !== 'string' || name.length === 0) throw new Error('registerSunShadow: give the shadow a non-empty `name`.')
  if (typeof definition.transmittance !== 'function') {
    throw new Error(`registerSunShadow("${name}"): \`transmittance\` must be a function returning a float node (0 shadowed, 1 in the sun).`)
  }
}

/** Listener of a registry: called after a shadow was registered or removed. */
export type SunShadowListener = () => void

/**
 * The sun shadows installed on one `Earth` (`earth.sunShadows`). Plugins register through `context.registerSunShadow`;
 * the earth's atmosphere light applies them.
 */
export class SunShadowRegistry {
  protected readonly definitions = new Map<string, SunShadowDefinition>()
  protected readonly listeners = new Set<SunShadowListener>()

  /** Adds a shadow. Returns a function that removes it. Throws when the name is taken, stating the fix. */
  register(definition: SunShadowDefinition): () => void {
    validateSunShadow(definition)
    if (this.definitions.has(definition.name)) {
      throw new Error(`registerSunShadow: the sun shadow "${definition.name}" is already registered by another plugin; remove that plugin first.`)
    }
    this.definitions.set(definition.name, definition)
    this.notify()
    return () => {
      if (this.definitions.get(definition.name) !== definition) return
      this.definitions.delete(definition.name)
      this.notify()
    }
  }

  has(name: string): boolean {
    return this.definitions.has(name)
  }

  get size(): number {
    return this.definitions.size
  }

  /** The shadows in the order they were registered. */
  ordered(): SunShadowDefinition[] {
    return [...this.definitions.values()]
  }

  /** The product of every shadow's transmittance at `inputs`, or null when none is registered (the light skips it). */
  transmittance(inputs: SunShadowInputs): Node<'float'> | null {
    let product: Node<'float'> | null = null
    for (const definition of this.definitions.values()) {
      let transmittance: Node<'float'>
      try {
        transmittance = definition.transmittance(inputs)
      } catch (error) {
        // One plugin's broken shadow must not break every lit material: it is left out.
        console.error(`registerSunShadow("${definition.name}"): \`transmittance\` threw, so the shadow is left out; fix it or remove its plugin.`, error)
        continue
      }
      product = product === null ? transmittance : (product.mul(transmittance) as unknown as Node<'float'>)
    }
    return product
  }

  /** Calls `listener` after each change. Returns a function that removes it. */
  subscribe(listener: SunShadowListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  protected notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('SunShadowRegistry: a listener threw.', error)
      }
    }
  }
}
