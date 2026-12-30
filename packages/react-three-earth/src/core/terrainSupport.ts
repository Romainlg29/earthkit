import type { LRUCache, PriorityQueue, Tile } from '3d-tiles-renderer'
import { Scene, type Material, type Object3D } from 'three'

import type { EarthTilesRenderer } from '../tiles/EarthTilesRenderer.js'
import { FrameBudgetQueue } from '../tiles/FrameBudgetQueue.js'
import { clipTileSplitsQuickly } from '../tiles/quantizedTileSplits.js'
import { keepTileSplitsOnSourceHeights, type QuantizedMeshPluginLike } from '../tiles/terrainEditSplits.js'
import type { TerrainEditTiles } from '../tiles/TerrainEditTiles.js'
import { recomposeTerrainMaterial } from '../tiles/terrainMaterialSlots.js'
import type { TilesFadePlugin } from '../tiles/TilesFadePlugin.js'
import type { Extrusions } from '../vector/extrusions/Extrusions.js'
import type { ScreenSymbols } from '../vector/symbols/ScreenSymbols.js'

/** The layer every terrain tile mesh is on (besides layer 0): `Terrain.renderTiles` draws it alone. */
export const TERRAIN_LAYER = 29

/**
 * Rebuilds the terrain materials of a tile's meshes for the terrain's current shadings (cached: cheap when unchanged).
 */
const recomposeScene = (scene: Object3D): void => {
  scene.traverse(object => {
    const { material } = object as { material?: Material | Material[] }

    if (material !== undefined && !Array.isArray(material)) recomposeTerrainMaterial(material)
  })
}

/** Rebuilds every loaded tile's materials for the terrain's current shadings, and has their fade compiled again. @internal */
export const recomposeLoadedTiles = (tiles: EarthTilesRenderer): void => {
  tiles.forEachLoadedModel((scene: Object3D) => recomposeScene(scene))
  ;(tiles.getPluginByName('FADE_TILES_PLUGIN') as TilesFadePlugin | null | undefined)?.renewShaders()
}

/** The scene `Terrain.renderTiles` lends the tiles' group to. @internal */
export const createTilesScene = (): Scene => {
  const scene = new Scene()

  scene.matrixAutoUpdate = false
  scene.matrixWorldAutoUpdate = false

  return scene
}

/**
 * Gives a terrain's tiles their memory, and a parse queue of their own that starts no more tiles in a frame once a few
 * milliseconds have passed (`FrameBudgetQueue`), fewer once the first view has loaded: `overlays` splits them over the frames then.
 *
 * @internal
 */
export const budgetTiles = (tiles: object, overlays: { deferSplits(): void }, memoryBudgetBytes: number): void => {
  const renderer = tiles as {
    stats: { queued: number; downloading: number; parsing: number }
    lruCache: LRUCache
    parseQueue: PriorityQueue
    addEventListener(type: 'tiles-load-end' | 'update-after', listener: () => void): void
  }
  const queue = new FrameBudgetQueue()

  renderer.lruCache.maxBytesSize = memoryBudgetBytes
  renderer.lruCache.minBytesSize = memoryBudgetBytes * 0.75

  queue.maxJobs = renderer.parseQueue.maxJobs
  queue.priorityCallback = renderer.parseQueue.priorityCallback
  renderer.parseQueue = queue
  let ended = false
  const startMovingOnceLoaded = (): void => {
    const { queued, downloading, parsing } = renderer.stats

    if (!ended || queued + downloading + parsing > 0) return

    ended = false
    queue.startMoving()
    overlays.deferSplits()
  }

  // The end is also announced, and then not again, while every tile left is between its download's headers and its parsing.
  renderer.addEventListener('tiles-load-end', () => {
    ended = true
    startMovingOnceLoaded()
  })
  renderer.addEventListener('update-after', startMovingOnceLoaded)
}

/**
 * Splits quantized-mesh tiles quickly and from their source heights rather than the edited ones, and brings each tile model up to the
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

  if (quantizedMesh != null) {
    // First, so the source heights `keepTileSplitsOnSourceHeights` swaps in surround the faster clip.
    clipTileSplitsQuickly(quantizedMesh)
    keepTileSplitsOnSourceHeights(quantizedMesh)
  }

  renderer.addEventListener('load-model', ({ scene, tile }) => {
    if (terrainEdits.catchUp(scene, tile) > 0) requestRender()

    recomposeScene(scene)
    scene.traverse(object => object.layers.enable(TERRAIN_LAYER))
  })
}

/** The events of a tiles renderer that ask for another `update` or render: 3DTilesRenderer leaves them untyped. @internal */
export interface FrameRequestDispatcher {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
  dispatchEvent(event: { type: string }): void
}

/** The buildings a map style overlay draws, if any. @internal */
export const extrusionsOf = (overlay: unknown): Extrusions | null => {
  return (overlay as { extrusions?: Extrusions | null }).extrusions ?? null
}

/** The labels a map style overlay draws, if any. @internal */
export const screenSymbolsOf = (overlay: unknown): ScreenSymbols | null => {
  return (overlay as { screenSymbols?: ScreenSymbols | null }).screenSymbols ?? null
}
