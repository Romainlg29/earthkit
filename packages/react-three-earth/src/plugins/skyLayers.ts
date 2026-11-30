import { vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** Where a sky layer is read: from a point, along a direction (a sea's reflected ray, a probe's texel). */
export interface SkyLayerInputs {
  /** The point the sky is seen from, ECEF, kilometres. */
  positionKilometers: Node<'vec3'>
  /** Towards the sky, unit, in ECEF axes. */
  direction: Node<'vec3'>
}

/**
 * Something of a plugin's that stands in the sky between a point and the atmosphere beyond: a cloud layer. Materials that
 * show the sky indirectly (a sea's reflection) compose it over the atmosphere's sky radiance, as
 * `sky * radiance.a + radiance.rgb`; the drawn sky already shows it through the plugin's own render pass.
 *
 * `radiance` runs once per shader, not per frame. Animate through your own `uniform`, updated in `context.onUpdate`.
 * Registering or removing a sky layer rebuilds the renderer's shaders once, so materials built earlier pick it up.
 */
export interface SkyLayerDefinition {
  /** Unique on an earth, npm-style: `'@earthkit/clouds'`. */
  name: string
  /**
   * The layer's light along the ray, premultiplied by its coverage (rgb, the same units as the atmosphere's sky
   * radiance), and the share of the sky behind it that it lets through (a, 1 where the ray misses it).
   */
  radiance(inputs: SkyLayerInputs): Node<'vec4'>
}

/** Checks a definition, throwing an error that states the fix. */
export function validateSkyLayer(definition: SkyLayerDefinition): void {
  const { name } = definition
  if (typeof name !== 'string' || name.length === 0) throw new Error('registerSkyLayer: give the sky layer a non-empty `name`.')
  if (typeof definition.radiance !== 'function') {
    throw new Error(`registerSkyLayer("${name}"): \`radiance\` must be a function returning a vec4 node (premultiplied light, transmittance).`)
  }
}

/** Listener of a registry: called after a sky layer was registered or removed. */
export type SkyLayerListener = () => void

/**
 * The sky layers installed on one `Earth` (`earth.skyLayers`). Plugins register through `context.registerSkyLayer`;
 * materials that reflect the sky read `radiance`.
 */
export class SkyLayerRegistry {
  protected readonly definitions = new Map<string, SkyLayerDefinition>()
  protected readonly listeners = new Set<SkyLayerListener>()

  /** Adds a sky layer. Returns a function that removes it. Throws when the name is taken, stating the fix. */
  register(definition: SkyLayerDefinition): () => void {
    validateSkyLayer(definition)
    if (this.definitions.has(definition.name)) {
      throw new Error(`registerSkyLayer: the sky layer "${definition.name}" is already registered by another plugin; remove that plugin first.`)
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

  /** The sky layers in the order they were registered. */
  ordered(): SkyLayerDefinition[] {
    return [...this.definitions.values()]
  }

  /**
   * Every sky layer along the ray, composed in the order they were registered (the first in front): premultiplied light
   * and transmittance, to compose as `sky * a + rgb`. Null when none is registered (skip it).
   */
  radiance(inputs: SkyLayerInputs): Node<'vec4'> | null {
    let composed: Node<'vec4'> | null = null
    for (const definition of this.definitions.values()) {
      let layer: Node<'vec4'>
      try {
        layer = definition.radiance(inputs)
      } catch (error) {
        // One plugin's broken layer must not break every material that reflects the sky: it is left out.
        console.error(`registerSkyLayer("${definition.name}"): \`radiance\` threw, so the layer is left out; fix it or remove its plugin.`, error)
        continue
      }
      composed = composed === null ? layer : composeBehind(composed, layer)
    }
    return composed
  }

  /** Calls `listener` after each change. Returns a function that removes it. */
  subscribe(listener: SkyLayerListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  protected notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('SkyLayerRegistry: a listener threw.', error)
      }
    }
  }
}

/** `behind` seen through `front`: both premultiplied light and transmittance. */
function composeBehind(front: Node<'vec4'>, behind: Node<'vec4'>): Node<'vec4'> {
  return vec4(front.xyz.add(behind.xyz.mul(front.w)), front.w.mul(behind.w)) as unknown as Node<'vec4'>
}
