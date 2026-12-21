import { Scene, type Material, type Object3D } from 'three'

import { recomposeTerrainMaterial } from '../tiles/terrainMaterialSlots.js'

/**
 * Rebuilds the terrain materials of a tile's meshes for the terrain's current shadings (cached: cheap when unchanged).
 *
 * @internal
 */
export const recomposeScene = (scene: Object3D): void => {
  scene.traverse(object => {
    const { material } = object as { material?: Material | Material[] }

    if (material !== undefined && !Array.isArray(material)) recomposeTerrainMaterial(material)
  })
}

/** The scene `Terrain.renderTiles` lends the tiles' group to. @internal */
export const createTilesScene = (): Scene => {
  const scene = new Scene()

  scene.matrixAutoUpdate = false
  scene.matrixWorldAutoUpdate = false

  return scene
}
