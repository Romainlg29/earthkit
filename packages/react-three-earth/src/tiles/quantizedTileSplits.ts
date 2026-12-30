// Makes QuantizedMeshPlugin's split children (`quantized_tile_split`) with `QuantizedTileClipper`.
import { WGS84_ELLIPSOID, type Ellipsoid } from '3d-tiles-renderer/three'
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, type Material } from 'three'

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
// Upstream parses the address with `new URL`, so it must be absolute; nothing is fetched.
const PROBE_URL = 'probe:tile.quantized_tile_split?bottom=false&left=true'

const wrappedPlugins = new WeakSet<object>()

/**
 * Has `plugin` cut its split children with `QuantizedTileClipper`, the same meshes several times sooner: a port of the
 * `quantized_tile_split` branch of 3d-tiles-renderer 0.5.4's `QuantizedMeshPlugin.parseToMesh`. Left as it is unless its
 * own branch, run once on a probe tile, behaves as 0.5.4's does and makes the same mesh as the port (another version).
 *
 * @internal
 */
export const clipTileSplitsQuickly = (plugin: QuantizedMeshPluginLike): void => {
  if (wrappedPlugins.has(plugin)) return

  wrappedPlugins.add(plugin)
  const splitting = plugin as SplittingPlugin
  const key = probeSourceSceneKey(splitting)

  if (key === null) return

  const parseToMesh = plugin.parseToMesh.bind(plugin)

  plugin.parseToMesh = (...parameters) => {
    const [, tile, extension, url] = parameters

    return extension === 'quantized_tile_split' ? splitTile(splitting, tile as SplitTile, url, key) : parseToMesh(...parameters)
  }
}

/** A quadrant-sized cap of two triangles (no skirt), as the plugin parses one. */
const probeMesh = (): Mesh => {
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  geometry.addGroup(0, 6, 0)

  const mesh = new Mesh(geometry, new MeshBasicMaterial())

  mesh.userData.minHeight = 0
  mesh.userData.maxHeight = 10

  return mesh
}

/** A child of `parent` recording what the split writes to it. */
const probeTile = (parent: SplitTile): SplitTile & { regionData: unknown[][] } => {
  const regionData: unknown[][] = []

  return {
    geometricError: 50,
    boundingVolume: { region: [0, 0.005, 0.005, 0.01, 0, 0] },
    engineData: { scene: null, boundingVolume: { setRegionData: (...data: unknown[]) => regionData.push(data) } },
    parent,
    regionData,
  }
}

const sameArrays = (first: ArrayLike<number>, second: ArrayLike<number>): boolean => {
  if (first.constructor !== second.constructor || first.length !== second.length) return false

  for (let index = 0; index < first.length; index++) if (!Object.is(first[index], second[index])) return false

  return true
}

const sameMeshes = (first: Mesh, second: Mesh): boolean => {
  const { attributes, index, groups } = first.geometry
  const other = second.geometry
  const names = Object.keys(attributes)

  return (
    index !== null &&
    other.index !== null &&
    sameArrays(index.array, other.index.array) &&
    names.join() === Object.keys(other.attributes).join() &&
    names.every(name => sameArrays(attributes[name]!.array, other.attributes[name]!.array)) &&
    JSON.stringify(groups) === JSON.stringify(other.groups)
  )
}

/**
 * Runs the plugin's own split once on a probe tile and the port on another: the plugin's private source-scene symbol when
 * its branch is 0.5.4's (it writes that symbol alone on the tile, sets its region and expands it) and both meshes match.
 */
const probeSourceSceneKey = (plugin: SplittingPlugin): symbol | null => {
  const expanded: unknown[] = []
  const probe = Object.create(plugin, {
    tiles: { value: { ellipsoid: WGS84_ELLIPSOID } },
    skirtLength: { value: null },
    solid: { value: true },
    smoothSkirtNormals: { value: false },
    expandChildren: { value: (tile: unknown) => expanded.push(tile) },
  }) as SplittingPlugin
  const source = probeMesh()
  const parent = { boundingVolume: { region: [0, 0, 0.01, 0.01, 0, 10] }, engineData: { scene: source } } as unknown as SplitTile
  const upstreamTile = probeTile(parent)
  const portTile = probeTile(parent)
  const meshes: Mesh[] = [source]

  try {
    const upstream = plugin.parseToMesh.call(probe, new ArrayBuffer(0), upstreamTile, 'quantized_tile_split', PROBE_URL)

    if (!(upstream instanceof Mesh)) return null

    const upstreamMesh = upstream as Mesh

    meshes.push(upstreamMesh)

    const symbols = Object.getOwnPropertySymbols(upstreamTile)
    const key = symbols[0]

    if (symbols.length !== 1 || key?.description !== SOURCE_SCENE_DESCRIPTION || (upstreamTile as unknown as Record<symbol, unknown>)[key] !== upstream) {
      return null
    }

    const port = splitTile(probe, portTile, PROBE_URL, key)

    meshes.push(port)

    const sameTiles =
      expanded.length === 2 &&
      expanded[0] === upstreamTile &&
      expanded[1] === portTile &&
      JSON.stringify(upstreamTile.boundingVolume) === JSON.stringify(portTile.boundingVolume) &&
      upstreamTile.regionData.length === 1 &&
      JSON.stringify(upstreamTile.regionData) === JSON.stringify(portTile.regionData)

    return sameTiles && sameMeshes(upstreamMesh, port) ? key : null
  } catch {
    return null
  } finally {
    for (const mesh of meshes) {
      mesh.geometry.dispose()
      ;(mesh.material as Material).dispose()
    }
  }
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
