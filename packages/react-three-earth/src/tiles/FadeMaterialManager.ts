// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda),
// storybook-webgpu at b012ad06, itself ported to TSL from 3DTilesRendererJS (Apache-2.0).

import type { Material } from 'three'
import { NodeMaterial } from 'three/webgpu'

import { wrapFadeNodeMaterial } from './wrapFadeNodeMaterial.js'

export interface FadeParams {
  fadeIn: { value: number }
  fadeOut: { value: number }
  fadeTexture: { value: unknown }
}

/** The parts of 3DTilesRenderer's private `FadeMaterialManager` (0.5.4) that the node-material fade overrides. */
export interface FadeMaterialManager {
  _fadeParams: WeakMap<Material, FadeParams>
  prepareMaterial(material: Material): void
}

const unfadedMaterials = new WeakSet<Material>()

/** Leaves a material out of the fade: what it draws appears and disappears at once. Call it before the fade plugin sees the tile. */
export const excludeFromFade = (material: Material): void => {
  unfadedMaterials.add(material)
}

/**
 * Makes a `FadeMaterialManager` wrap node materials with the TSL fade (`wrapFadeNodeMaterial`). Replaces its
 * `prepareMaterial` on the instance, as the class is private to 3DTilesRenderer; other materials keep the upstream wrapper.
 */
export const prepareNodeMaterialFades = (manager: FadeMaterialManager): void => {
  const prepareOtherMaterial = manager.prepareMaterial.bind(manager)

  manager.prepareMaterial = (material: Material): void => {
    if (unfadedMaterials.has(material)) return

    if (!(material instanceof NodeMaterial)) {
      prepareOtherMaterial(material)

      return
    }

    const fadeParams = manager._fadeParams

    if (fadeParams.has(material)) {
      return
    }

    fadeParams.set(material, wrapFadeNodeMaterial(material))
  }
}
