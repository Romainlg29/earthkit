import type { WebGPURenderer } from 'three/webgpu'

import { backgroundCompilationsPending, retainedPipelineCount } from '../backgroundCompilation.js'
import type { Earth } from '../Earth.js'
import type { Terrain } from '../Terrain.js'
import type { Tileset } from '../Tileset.js'
import type { EarthInspection, TilesetInspection } from './earthState.js'

/** What `inspectEarth` reads that the earth keeps to itself. */
export interface EarthInspectionInternals {
  /** True when the earth built its terrain from a map style's root `terrain`. */
  terrainFromStyle: boolean
  imageryLayers: number
  /** The renderer that compiles in the background, once `update` has seen it initialised. */
  compilationRenderer: WebGPURenderer | null
}

/** Runtime fields 3DTilesRenderer's typings leave out. */
type InspectedTiles = Terrain['tiles'] & {
  rootURL: string
  stats: { loaded: number; downloading: number; parsing: number }
  lruCache: { cachedBytes: number; maxBytesSize: number }
}

/**
 * `Earth.inspect`: a JSON snapshot of what the earth is doing.
 *
 * @internal
 */
export const inspectEarth = (earth: Earth, { terrainFromStyle, imageryLayers, compilationRenderer }: EarthInspectionInternals): EarthInspection => {
  return {
    date: earth.date.toISOString(),
    updateMilliseconds: earth.lastUpdateMilliseconds,
    terrain: inspectTerrain(earth.terrain, terrainFromStyle),
    imageryLayers,
    tilesets: Array.from(earth.tilesets, inspectTileset),
    camera: earth.camera.ready ? earth.camera.getView() : null,
    loaded: earth.loaded,
    idle: earth.idle,
    shadersCompiling: backgroundCompilationsPending(),
    shadersKept: compilationRenderer === null ? 0 : retainedPipelineCount(compilationRenderer),
    view: earth.view.inspect(),
    atmosphere: inspectAtmosphere(earth),
    plugins: earth.plugins.inspect(),
    renderPasses: earth.renderPasses.inspect(),
    drapedLayers: earth.drapedLayers.inspect(),
    terrainShadings: earth.terrainShadings.ordered().map(definition => definition.name),
    sunShadows: earth.sunShadows.ordered().map(definition => definition.name),
    skyLayers: earth.skyLayers.ordered().map(definition => definition.name),
  }
}

const inspectTerrain = (terrain: Terrain | null, fromStyle: boolean): EarthInspection['terrain'] => {
  if (terrain === null) return null

  const tiles = terrain.tiles as InspectedTiles

  return {
    url: tiles.rootURL ?? '',
    fromStyle,
    tilesLoaded: tiles.stats.loaded,
    tilesVisible: tiles.visibleTiles.size,
    tilesDownloading: tiles.stats.downloading,
    // A tile that waits to be split is still to show its detail, as one being parsed is.
    tilesParsing: tiles.stats.parsing + terrain.overlays.splitsPending,
    memoryUsedBytes: tiles.lruCache.cachedBytes,
    memoryBudgetBytes: tiles.lruCache.maxBytesSize,
    ...inspectImagery(terrain),
  }
}

const inspectTileset = (tileset: Tileset): TilesetInspection => {
  const tiles = tileset.tiles as unknown as InspectedTiles & { stats: { failed: number } }

  return {
    url: (tiles.rootURL ?? '').split('?')[0]!,
    visible: tileset.visible,
    ready: tileset.ready,
    tilesLoaded: tiles.stats.loaded,
    tilesVisible: tiles.visibleTiles.size,
    tilesDownloading: tiles.stats.downloading,
    tilesParsing: tiles.stats.parsing,
    tilesFailed: tiles.stats.failed,
    memoryUsedBytes: tiles.lruCache.cachedBytes,
    memoryBudgetBytes: tiles.lruCache.maxBytesSize,
  }
}

const inspectAtmosphere = ({ atmosphere }: Earth): EarthInspection['atmosphere'] => {
  if (atmosphere === null) return null

  return {
    ready: atmosphere.context.texturesReady.value === 1,
    skylightOnCpu: atmosphere.illuminance.skyAvailable,
    generationTimeMilliseconds: atmosphere.generationTimeMilliseconds,
    generationFrames: atmosphere.generationFrames,
    loadedFromCache: atmosphere.loadedFromCache,
  }
}

const inspectImagery = (terrain: Terrain) => {
  const { lastFrame, total } = terrain.overlays.statistics

  return {
    imageryTilesComposited: lastFrame.tilesComposited,
    imageryMainThreadMilliseconds: lastFrame.mainThreadMilliseconds,
    imageryCompositionsPending: terrain.imageryCompositionsPending,
    imageryRecompositionsPending: terrain.imageryRecompositionsPending,
    imageryTilesCompositedTotal: total.tilesComposited,
    imageryMainThreadMillisecondsTotal: total.mainThreadMilliseconds,
    symbols: terrain.inspectSymbols(),
    extrusions: terrain.inspectExtrusions(),
  }
}
