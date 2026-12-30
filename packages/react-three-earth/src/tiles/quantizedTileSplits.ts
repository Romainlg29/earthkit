// Makes QuantizedMeshPlugin's split children (`quantized_tile_split`) with `QuantizedTileClipper`.
import type { Ellipsoid } from '3d-tiles-renderer/three'
import type { Mesh } from 'three'

import type { QuantizedMeshPluginLike } from './terrainEditSplits.js'
import { QuantizedTileClipper } from './QuantizedTileClipper.js'

/** The parts of 3DTilesRenderer's `QuantizedMeshPlugin` (0.5.4) its split branch reads. */
interface SplittingPlugin extends QuantizedMeshPluginLike {
  skirtLength: number | null
  solid: boolean
  smoothSkirtNormals: boolean
  tiles: { ellipsoid: Ellipsoid }
  expandChildren(tile: SplitTile): void
}

/** A tile as the split branch reads and writes it. */
interface SplitTile {
  geometricError: number
  boundingVolume: { region: number[] }
  engineData: { scene?: Mesh | null; boundingVolume: { setRegionData(ellipsoid: Ellipsoid, ...region: number[]): void } }
  parent: SplitTile
}

/** The description of the symbol `QuantizedMeshPlugin` keeps each tile's parsed mesh under. */
const SOURCE_SCENE_DESCRIPTION = 'TILE_SPLIT_SOURCE_SCENE'

const wrappedPlugins = new WeakSet<object>()
let sourceSceneKey: symbol | null = null

/**
 * Has `plugin` cut its split children with `QuantizedTileClipper`, the same meshes several times sooner: a port of the
 * `quantized_tile_split` branch of 3d-tiles-renderer 0.5.4's `QuantizedMeshPlugin.parseToMesh`, re-check on upgrade.
 * A tile whose parent does not hold the plugin's source-scene symbol goes to the plugin's own branch.
 *
 * @internal
 */
export const clipTileSplitsQuickly = (plugin: QuantizedMeshPluginLike): void => {
  if (wrappedPlugins.has(plugin)) return

  wrappedPlugins.add(plugin)
  const splitting = plugin as SplittingPlugin
  const parseToMesh = plugin.parseToMesh.bind(plugin)

  plugin.parseToMesh = (...parameters) => {
    const [, tile, extension, url] = parameters
    const key = extension === 'quantized_tile_split' ? sourceSceneKeyOf((tile as SplitTile).parent) : null

    return key === null ? parseToMesh(...parameters) : splitTile(splitting, tile as SplitTile, url, key)
  }
}

/** The plugin's `TILE_SPLIT_SOURCE_SCENE` symbol, found on a parsed tile: the plugin keeps it private. */
const sourceSceneKeyOf = (parent: SplitTile | null | undefined): symbol | null => {
  if (parent == null) return null

  if (sourceSceneKey !== null && sourceSceneKey in parent) return sourceSceneKey

  for (const symbol of Object.getOwnPropertySymbols(parent)) {
    if (symbol.description === SOURCE_SCENE_DESCRIPTION) {
      sourceSceneKey = symbol

      return symbol
    }
  }

  return null
}

/** Upstream's `quantized_tile_split` branch and the tail of `parseToMesh` a split result reaches (it has no metadata). */
const splitTile = (plugin: SplittingPlugin, tile: SplitTile, url: string, key: symbol): Mesh => {
  const { skirtLength, solid, smoothSkirtNormals, tiles } = plugin
  const { ellipsoid } = tiles
  const searchParameters = new URL(url).searchParams
  const left = searchParameters.get('left') === 'true'
  const bottom = searchParameters.get('bottom') === 'true'
  const clipper = new QuantizedTileClipper()

  clipper.ellipsoid.copy(ellipsoid)
  clipper.solid = solid
  clipper.smoothSkirtNormals = smoothSkirtNormals
  clipper.skirtLength = skirtLength ?? tile.geometricError

  const [west, south, east, north] = tile.parent.boundingVolume.region as [number, number, number, number]

  clipper.minLat = south
  clipper.maxLat = north
  clipper.minLon = west
  clipper.maxLon = east

  const parent = tile.parent as SplitTile & Partial<Record<symbol, Mesh>>
  const scene = (parent.engineData.scene || parent[key])!
  const result = clipper.clipToQuadrant(scene, left, bottom)
  const { minHeight, maxHeight } = result.userData as { minHeight: number; maxHeight: number }
  const { region } = tile.boundingVolume

  region[4] = minHeight
  region[5] = maxHeight
  tile.engineData.boundingVolume.setRegionData(ellipsoid, ...region)
  ;(tile as SplitTile & Record<symbol, Mesh>)[key] = result
  plugin.expandChildren(tile)

  return result
}
