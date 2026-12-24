import { vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { DrawnDefinitionRegistry } from './DefinitionRegistry.js'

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
 * The earth draws the layers into the atmosphere's sky layer map (`SkyLayerMap`), which the materials read: `radiance`
 * runs once, when that map's pass is built. Animate through your own `uniform`, updated in `context.onUpdate`, and count
 * its changes in `revision`. Registering or removing a layer rebuilds only that pass, in the background: no other shader.
 */
export interface SkyLayerDefinition {
  /** Unique on an earth, npm-style: `'@earthkit/clouds'`. */
  name: string
  /**
   * The layer's light along the ray, premultiplied by its coverage (rgb, the same units as the atmosphere's sky
   * radiance), and the share of the sky behind it that it lets through (a, 1 where the ray misses it).
   */
  radiance(inputs: SkyLayerInputs): Node<'vec4'>
  /**
   * The layer's height over the ellipsoid, metres (a number, or a function read every frame): reflections far from the
   * camera then read the layer where their ray meets that height, not along their direction from the camera. Without it,
   * the layer counts as infinitely far (a sky beyond the clouds).
   */
  altitudeMeters?: number | (() => number)
  /**
   * A number that changes whenever `radiance` would give another sky (a counter you raise when a uniform moves; 0 for one
   * that never changes): the map then rests while it, the sun, the air and the camera's ground stay. A function is read
   * every frame. Default: none, and the map is drawn every frame.
   */
  revision?: number | (() => number)
}

/** Checks a definition, throwing an error that states the fix. */
const validateSkyLayer = (definition: SkyLayerDefinition): void => {
  const { name } = definition

  if (typeof name !== 'string' || name.length === 0) throw new Error('registerSkyLayer: give the sky layer a non-empty `name`.')

  if (typeof definition.radiance !== 'function') {
    throw new Error(`registerSkyLayer("${name}"): \`radiance\` must be a function returning a vec4 node (premultiplied light, transmittance).`)
  }

  const { altitudeMeters } = definition

  if (altitudeMeters !== undefined && typeof altitudeMeters !== 'function' && !Number.isFinite(altitudeMeters)) {
    throw new Error(`registerSkyLayer("${name}"): \`altitudeMeters\` must be a finite number of metres or a function returning one.`)
  }
}

/**
 * The sky layers installed on one `Earth` (`earth.skyLayers`). Plugins register through `context.registerSkyLayer`;
 * materials that reflect the sky read `radiance`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { vec4 } from 'three/tsl'
 *
 * declare const earth: Earth
 *
 * const remove = earth.skyLayers.register({
 *   name: 'haze-layer',
 *   // Light added along the ray (rgb) and the share of the sky behind it that shows through (a)
 *   radiance: () => vec4(0.01, 0.01, 0.015, 0.9),
 *   altitudeMeters: 8000,
 * })
 * remove()
 * ```
 */
export class SkyLayerRegistry extends DrawnDefinitionRegistry<SkyLayerDefinition> {
  constructor() {
    super({ registry: 'SkyLayerRegistry', method: 'registerSkyLayer', definition: 'sky layer' }, validateSkyLayer)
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

  /** The lowest layer's height (`altitudeMeters`), kilometres: null when no layer gives one. */
  altitudeKilometers(): number | null {
    let lowest: number | null = null

    for (const { altitudeMeters } of this.definitions.values()) {
      if (altitudeMeters === undefined) continue

      const meters = typeof altitudeMeters === 'function' ? altitudeMeters() : altitudeMeters

      if (Number.isFinite(meters) && (lowest === null || meters < lowest)) lowest = meters
    }

    return lowest === null ? null : lowest / 1000
  }
}

/** `behind` seen through `front`: both premultiplied light and transmittance. */
const composeBehind = (front: Node<'vec4'>, behind: Node<'vec4'>): Node<'vec4'> => {
  return vec4(front.xyz.add(behind.xyz.mul(front.w)), front.w.mul(behind.w)) as unknown as Node<'vec4'>
}
