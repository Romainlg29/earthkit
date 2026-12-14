import type { Earth } from '../Earth.js'
import type { Imagery } from '../Imagery.js'
import type { Terrain } from '../Terrain.js'

/**
 * Takes a terrain off an earth: its view, the plugins' registries and the imagery, and its objects from the scene.
 *
 * @internal
 */
export const disconnectTerrain = (earth: Earth, terrain: Terrain, imagery: Iterable<Imagery>): void => {
  terrain.setView(null)
  terrain.setStyleLayerTypes(null)
  terrain.setSymbolEffects(null)
  terrain.setTerrainShadings(null)
  terrain.setDrapedLayers(null)
  for (const layer of imagery) terrain.removeImagery(layer)

  earth.remove(terrain.object)
  earth.remove(terrain.symbols)
  earth.remove(terrain.extrusions)
}

/**
 * Puts a terrain on an earth: the earth's view and the plugins' registries, its objects in the scene, then the imagery
 * (a layer that does not fit is logged) and the draped layers.
 *
 * @internal
 */
export const connectTerrain = (earth: Earth, terrain: Terrain, imagery: Iterable<Imagery>): void => {
  terrain.setView(earth.view)
  terrain.setStyleLayerTypes(earth.styleLayerTypes)
  terrain.setSymbolEffects(earth.symbolEffects)
  terrain.setTerrainShadings(earth.terrainShadings)
  earth.add(terrain.object)
  earth.add(terrain.symbols)
  earth.add(terrain.extrusions)
  // Imagery first: draped layers take the layer slots left after it (one that does not fit is logged).
  for (const layer of imagery) {
    try {
      terrain.addImagery(layer)
    } catch (error) {
      console.error(error)
    }
  }

  terrain.setDrapedLayers(earth.drapedLayers)
}
