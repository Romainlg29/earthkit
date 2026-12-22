import type { Tile } from '3d-tiles-renderer'
import { Scene, type Material, type Object3D } from 'three'

import { keepTileSplitsOnSourceHeights, type QuantizedMeshPluginLike } from '../tiles/terrainEditSplits.js'
import type { TerrainEditTiles } from '../tiles/TerrainEditTiles.js'
import { recomposeTerrainMaterial } from '../tiles/terrainMaterialSlots.js'

/** The layer every terrain tile mesh is on (besides layer 0): `Terrain.renderTiles` draws it alone. */
export const TERRAIN_LAYER = 29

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

/**
 * Splits quantized-mesh tiles from their source heights rather than the edited ones, and brings each tile model up to the
 * shadings and edits that changed while its plugins were still processing it (it was not listed as loaded then).
 *
 * @internal
 */
export const prepareLoadedModels = (tiles: object, { terrainEdits, requestRender }: { terrainEdits: TerrainEditTiles; requestRender: () => void }): void => {
  const renderer = tiles as {
    addEventListener(type: 'load-model', listener: (event: { scene: Object3D; tile: Tile }) => void): void
    getPluginByName(name: string): QuantizedMeshPluginLike | null | undefined
  }
  const quantizedMesh = renderer.getPluginByName('QUANTIZED_MESH_PLUGIN')

  if (quantizedMesh != null) keepTileSplitsOnSourceHeights(quantizedMesh)

  renderer.addEventListener('load-model', ({ scene, tile }) => {
    if (terrainEdits.catchUp(scene, tile) > 0) requestRender()

    recomposeScene(scene)
    scene.traverse(object => object.layers.enable(TERRAIN_LAYER))
  })
}
