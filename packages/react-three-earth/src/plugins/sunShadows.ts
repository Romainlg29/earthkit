import type { Node } from 'three/webgpu'
import { readRevision } from '../atmosphere/DrawnValues.js'
import { addListener, notifyListeners } from './listeners.js'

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
 * Something of a plugin's that stands between the sun and the ground: a cloud layer, smoke, an eclipse. The atmosphere's
 * light (`AtmosphereLight`) dims its direct sunlight by it on every material it shades, and the light shafts in the air;
 * the sky's diffuse light stays. Several shadows multiply. `transmittance` is drawn into the sun shadow map
 * (`SunShadowMap`) once per texel, never per pixel; registering or removing a shadow rebuilds only that map's pass, in
 * the background. Animate through your own `uniform`, updated in `context.onUpdate`, and count its changes in `revision`.
 */
export interface SunShadowDefinition {
  /** Unique on an earth, npm-style: `'@earthkit/clouds'`. */
  name: string
  /**
   * The share of the direct light that reaches `positionKilometers` from the sun, 0 (shadowed) to 1 (in the sun). The
   * point is under every caster on its sun ray (under the ground): give what the whole ray lets through.
   */
  transmittance(inputs: SunShadowInputs): Node<'float'>
  /**
   * The highest a point can be and still be shadowed, metres over the ground (a cloud layer's altitude): above it the
   * sun shines. A function is read every frame. Default: no limit.
   */
  topAltitudeMeters?: number | (() => number)
  /**
   * A number that changes whenever `transmittance` would give another shadow (a counter you raise when a uniform moves; 0
   * for one that never changes): the map then rests while it, the sun and the camera's surroundings stay. A function is
   * read every frame. Default: none, and the map is drawn every frame.
   */
  revision?: number | (() => number)
}

/** Checks a definition, throwing an error that states the fix. */
const validateSunShadow = (definition: SunShadowDefinition): void => {
  const { name } = definition

  if (typeof name !== 'string' || name.length === 0) throw new Error('registerSunShadow: give the shadow a non-empty `name`.')

  const top = definition.topAltitudeMeters

  if (top !== undefined && typeof top !== 'function' && !(typeof top === 'number' && Number.isFinite(top))) {
    throw new Error(`registerSunShadow("${name}"): \`topAltitudeMeters\` must be a finite number of metres or a function returning one.`)
  }

  if (typeof definition.transmittance !== 'function') {
    throw new Error(`registerSunShadow("${name}"): \`transmittance\` must be a function returning a float node (0 shadowed, 1 in the sun).`)
  }
}

/**
 * Listener of a registry: called after a shadow was registered or removed.
 * @internal
 */
export type SunShadowListener = () => void

/**
 * The sun shadows installed on one `Earth` (`earth.sunShadows`). Plugins register through `context.registerSunShadow`;
 * the earth's atmosphere light applies them.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { float } from 'three/tsl'
 *
 * declare const earth: Earth
 *
 * const remove = earth.sunShadows.register({
 *   name: 'eclipse',
 *   transmittance: () => float(0.4),
 *   topAltitudeMeters: 10000,
 * })
 * remove()
 * ```
 */
export class SunShadowRegistry {
  protected readonly definitions = new Map<string, SunShadowDefinition>()
  protected readonly listeners = new Set<SunShadowListener>()
  protected versionValue = 0

  /** Counts the changes: a shadow registered or removed. */
  get version(): number {
    return this.versionValue
  }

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

  /** The highest `topAltitudeMeters` of the shadows, in kilometres, or null when any has no limit (or none is registered). */
  topAltitudeKilometers(): number | null {
    let highest = -Infinity

    for (const { topAltitudeMeters } of this.definitions.values()) {
      if (topAltitudeMeters === undefined) return null

      const meters = typeof topAltitudeMeters === 'function' ? topAltitudeMeters() : topAltitudeMeters

      if (!Number.isFinite(meters)) return null

      highest = Math.max(highest, meters)
    }

    return highest === -Infinity ? null : highest / 1000
  }

  /**
   * One number that changes when any shadow's `revision` does; NaN when one has none (it is then redrawn every frame).
   *
   * @hot
   */
  revision(): number {
    let combined = 0

    // Weighted by the order: two that change by opposite amounts do not cancel out.
    for (const { revision } of this.definitions.values()) combined = combined * 31 + readRevision(revision)

    return combined
  }

  /** Calls `listener` after each change. Returns a function that removes it. */
  subscribe(listener: SunShadowListener): () => void {
    return addListener(this.listeners, listener)
  }

  protected notify(): void {
    this.versionValue++
    notifyListeners(this.listeners, 'SunShadowRegistry')
  }
}
