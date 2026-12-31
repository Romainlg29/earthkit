import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Box3, Group, Matrix4, Sphere, Vector3, type BufferAttribute, type Mesh } from 'three'
import type { Renderer } from 'three/webgpu'

import { setShadowCasterBounds, type ShadowCasterBounds } from '../../atmosphere/shadowCasters.js'
import { releaseRenderObjects } from '../../core/releaseRenderObjects.js'
import { enableFlatMorph, type FlatMorphHost } from '../../tiles/FlatMapPlugin.js'

import { tileRowToLatitude, type PyramidTile } from '../CameraTilePyramid.js'
import { createLeasedTile, type LeasedTile } from '../leasedTiles.js'
import type { Lease } from '../RefCountedCache.js'
import { TILE_EXTENT, type ExtrusionMesh, type MapStyleSourceSummary, type MapStyleSummary, type TileBucket, type TileRequest } from '../worker/types.js'
import {
  createExtrusionAttributes,
  createExtrusionGeometry,
  createExtrusionMesh,
  type ExtrusionAttributes,
  type ExtrusionMaterials,
  type ExtrusionMeshUserData,
} from './extrusionMaterial.js'
import { releaseUploadedArrays } from './uploadedArrays.js'

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const origin = new Vector3()
const frameMatrix = new Matrix4()

/** What `Extrusions.inspect` tells. */
export interface ExtrusionsInspection {
  /** Building tiles the camera asks for, and those drawn (ready ones, plus older ones standing in for tiles still loading). */
  tilesRequested: number
  tilesDrawn: number
  /** Buildings in drawn tiles. */
  buildings: number
  /** Terrain height reads still to do: for buildings not yet shown, and for buildings re-reading the ground since the terrain changed (finer tiles, exaggeration). */
  elevationsPending: number
  /** Main-thread time of the last frame's update (choosing tiles, reading terrain, heights), in milliseconds. */
  updateMilliseconds: number
}

/**
 * The meshes of one processed building tile. Made once and kept as long as its bucket, across releases and reuses: the
 * page lets go of the vertices once they are uploaded, so they cannot be made again from it.
 */
export interface TileBuildings {
  /** Where the buildings stand, for their shadows and to draw only the tiles in view (`updateShadowBounds`). */
  shadowBounds: ShadowCasterBounds
  /** The buildings before the terrain lifts them, as low and as high as they reach between zooms. */
  footprint: Box3
  /** How far the buildings have grown towards the next zoom (`extrusionZoomFactor`) in their shadows; null when none grow. */
  shadowZoomFactor: number | null
  /** Holds the layers' meshes, placed in the tile centre's east-north-up frame. */
  group: Group
  attributes: ExtrusionAttributes
  /** Per style layer: its colour mesh, the depth mesh drawn before it when translucent, and its opacities. */
  layers: Array<{ color: Mesh; depth: Mesh; opacity: number; nextZoomOpacity: number }>
}

/** One building tile: its meshes and the terrain under it. */
export interface ExtrusionTile extends LeasedTile {
  loaded: boolean
  extrusions: ExtrusionMesh | null
  /** The meshes of `extrusions`. */
  buildings: TileBuildings | null
  /** Terrain heights on a grid over the tile, row by row from the north-west, NaN until read; `gridCells` + 1 per side. */
  grid: Float64Array
  gridCells: number
  /** Next grid point to read, and when the grid was last read through. */
  gridCursor: number
  gridReadAt: number
  /** When the last full pass (not a retry of unknown points) finished: finer terrain is read again from it. */
  gridRefreshedAt: number
  /** The terrain's version when the last full pass started, and when the one under way started. */
  gridTerrainVersion: number
  gridPassTerrainVersion: number
  /** The pass under way reads only the points still unknown (a retry), not the whole grid (a refresh). */
  gridRetry: boolean
  /** Grid points still unknown after the last pass. */
  gridUnknown: number
  /** True once every building stands on terrain read at least once. */
  ready: boolean
  drawn: boolean
}

/** How far up leans from the tile centre's at a building tile's edge at most, radians (a zoom 12 tile is 10 km wide). */
const MAXIMUM_TILE_LEAN = 2e-3

/** Between two choices of tiles while the camera moves. */
export const PYRAMID_INTERVAL_MILLISECONDS = 100
/** The terrain under buildings is read again at most this often, once its drawn tiles have changed (finer terrain). */
export const ELEVATION_REFRESH_MILLISECONDS = 1000
/** Points where no terrain was loaded are read again this soon, once the drawn tiles have changed. */
export const ELEVATION_RETRY_MILLISECONDS = 500
/** As labels: coarse terrain tiles sag below the ellipsoid between their vertices. */
export const MINIMUM_ELEVATION_METERS = -500
/** An elevation change smaller than this is not uploaded again. */
const ELEVATION_TOLERANCE_METERS = 0.05
/** Grid spacing on the ground the terrain under buildings is read at, and the limits on the cells per side. */
const GRID_SPACING_METERS = 40
const MINIMUM_GRID_CELLS = 4
const MAXIMUM_GRID_CELLS = 32
const EARTH_CIRCUMFERENCE_METERS = 2 * Math.PI * 6_378_137

export const isReady = (tile: ExtrusionTile): boolean => {
  return tile.loaded && (tile.extrusions === null || tile.ready)
}

export const extrusionTileKey = ({ sourceId, x, y, z, zoom }: TileRequest): string => {
  return `e:${zoom}/${z}/${x}/${y}/${sourceId}`
}

/**
 * The grid with its unknown points (NaN) set to their nearest known point, row by row from the north-west, or null
 * when none is known. A copy: the grid keeps NaN where the terrain is still to be read.
 */
export const fillUnknownGridPoints = (grid: Float64Array, cells: number): Float64Array | null => {
  let hasUnknown = false

  for (let index = 0; index < grid.length && !hasUnknown; index++) hasUnknown = Number.isNaN(grid[index]!)

  // The usual case, with no list to make.
  if (!hasUnknown) return grid

  const side = cells + 1
  const known: number[] = []

  for (let index = 0; index < grid.length; index++) if (!Number.isNaN(grid[index]!)) known.push(index)

  if (known.length === 0) return null

  const filled = new Float64Array(grid)

  for (let index = 0; index < grid.length; index++) {
    if (!Number.isNaN(grid[index]!)) continue

    let best = known[0]!
    let bestDistance = Infinity

    for (const other of known) {
      const distance = ((other % side) - (index % side)) ** 2 + (Math.floor(other / side) - Math.floor(index / side)) ** 2

      if (distance < bestDistance) {
        bestDistance = distance
        best = other
      }
    }

    filled[index] = grid[best]!
  }

  return filled
}

/**
 * Each building's elevation: the lowest ground under its footprint, read bilinearly from the grid at the corners and
 * centre of its bounds (tile units). The lowest, so a building on a slope sinks into it on the uphill side rather
 * than float on the downhill side, as in MapLibre.
 */
export const buildingElevations = (grid: Float64Array, cells: number, bounds: Float32Array): Float32Array => {
  const side = cells + 1
  const at = (x: number, y: number): number => {
    const gridX = Math.min(cells, Math.max(0, (x / TILE_EXTENT) * cells))
    const gridY = Math.min(cells, Math.max(0, (y / TILE_EXTENT) * cells))
    const column = Math.min(cells - 1, Math.floor(gridX))
    const row = Math.min(cells - 1, Math.floor(gridY))
    const fractionX = gridX - column
    const fractionY = gridY - row
    const index = row * side + column
    const top = grid[index]! + (grid[index + 1]! - grid[index]!) * fractionX
    const bottom = grid[index + side]! + (grid[index + side + 1]! - grid[index + side]!) * fractionX

    return top + (bottom - top) * fractionY
  }
  const count = bounds.length / 4
  const elevations = new Float32Array(count)

  for (let building = 0; building < count; building++) {
    const minimumX = bounds[building * 4]!
    const minimumY = bounds[building * 4 + 1]!
    const maximumX = bounds[building * 4 + 2]!
    const maximumY = bounds[building * 4 + 3]!

    elevations[building] = Math.min(
      at(minimumX, minimumY),
      at(maximumX, minimumY),
      at(minimumX, maximumY),
      at(maximumX, maximumY),
      at((minimumX + maximumX) / 2, (minimumY + maximumY) / 2),
    )
  }

  return elevations
}

/**
 * The zoom vector tiles have single buildings with their heights from (OpenMapTiles, OpenFreeMap, MapTiler). One zoom
 * above it they merge each block into one shape without a height, which would stand as a low slab.
 */
const DETAILED_BUILDINGS_ZOOM = 14

/** The zoom a pyramid tile's buildings are read at: its own within what the source has, one deeper where that is where single buildings start. */
const buildingDataZoom = (zoom: number, sourceMaximumZoom: number): number => {
  return Math.min(zoom === DETAILED_BUILDINGS_ZOOM - 1 ? DETAILED_BUILDINGS_ZOOM : zoom, sourceMaximumZoom)
}

/**
 * The data tiles one source's building layers need for the pyramid, each at the deepest zoom of the pyramid tiles
 * sharing it. A tile one zoom short of single buildings takes its four children, still styled at its own zoom.
 */
export const collectDataTiles = (
  pyramid: readonly PyramidTile[],
  source: MapStyleSourceSummary,
  sourceLayers: NonNullable<MapStyleSummary['extrusionLayers']>,
): Map<string, TileRequest> => {
  const dataTiles = new Map<string, TileRequest>()

  for (const tile of pyramid) {
    if (tile.z < source.minimumZoom) continue

    const z = buildingDataZoom(tile.z, source.maximumZoom)
    // A tile left whole though the view asks for deeper ones is near: its buildings are styled, and keep their walls, as such.
    const zoom = tile.unsplit === true ? Math.max(tile.z, z) : tile.z

    // No layer draws at this zoom (MapLibre: minzoom inclusive, maxzoom exclusive).
    if (!sourceLayers.some(layer => zoom >= layer.minimumZoom && zoom < layer.maximumZoom)) continue

    const scale = 2 ** (z - tile.z)
    const perSide = Math.max(1, scale)

    for (let child = 0; child < perSide * perSide; child++) {
      const x = Math.floor(tile.x * scale) + (child % perSide)
      const y = Math.floor(tile.y * scale) + Math.floor(child / perSide)
      const dataKey = `${z}/${x}/${y}`
      const known = dataTiles.get(dataKey)

      if (known === undefined || known.zoom < zoom) dataTiles.set(dataKey, { sourceId: source.id, x, y, z, zoom, extrusions: true })
    }
  }

  return dataTiles
}

/** A new building tile, its buildings still to load. */
export const createExtrusionTile = (key: string, request: TileRequest, lease: Lease<{ bucket: TileBucket }>): ExtrusionTile => {
  return {
    ...createLeasedTile(key, request, lease),
    loaded: false,
    extrusions: null,
    buildings: null,
    grid: new Float64Array(0),
    gridCells: 0,
    gridCursor: 0,
    gridReadAt: -Infinity,
    gridRefreshedAt: -Infinity,
    gridTerrainVersion: -1,
    gridPassTerrainVersion: -1,
    gridRetry: false,
    gridUnknown: 0,
    ready: false,
    drawn: false,
  }
}

/**
 * The meshes of a tile's buildings, in a group placed in its centre's east-north-up frame, hidden until the tile is
 * drawn. Takes the vertices out of `extrusions`: the attributes hold them until they are uploaded.
 */
export const createTileBuildings = (
  request: TileRequest,
  extrusions: ExtrusionMesh,
  materials: ExtrusionMaterials,
  morphHost: FlatMorphHost,
): TileBuildings => {
  const group = new Group()
  const tileName = `${request.z}/${request.x}/${request.y}`

  group.name = `MapStyleExtrusionTile ${tileName}`
  group.matrixAutoUpdate = false
  WGS84_ELLIPSOID.getCartographicToPosition(extrusions.originLatitudeRadians, extrusions.originLongitudeRadians, 0, origin)
  WGS84_ELLIPSOID.getEastNorthUpAxes(extrusions.originLatitudeRadians, extrusions.originLongitudeRadians, east, north, up)
  group.matrix.copy(frameMatrix.makeBasis(east, north, up).setPosition(origin))
  group.visible = false
  const { footprint, grows } = measureFootprint(extrusions)
  const buildings: TileBuildings = {
    // Until the ground is read, and for good where it is at 0.
    shadowBounds: { box: footprint.clone(), revision: 0 },
    footprint,
    shadowZoomFactor: grows ? 0 : null,
    group,
    attributes: createExtrusionAttributes(extrusions),
    layers: [],
  }

  for (const layer of extrusions.layers) addLayerMeshes(buildings, layer, { extrusions, tileName, materials, morphHost })

  extrusions.positions = extrusions.flatPositions = extrusions.heightDeltas = NO_FLOATS
  extrusions.normals = new Int8Array(0)
  extrusions.colors = new Uint8Array(0)
  extrusions.indices = new Uint16Array(0)

  return buildings
}

const NO_FLOATS = new Float32Array(0)

/** What the meshes of a tile's layers have in common. */
interface LayerMeshesContext {
  extrusions: ExtrusionMesh
  tileName: string
  materials: ExtrusionMaterials
  morphHost: FlatMorphHost
}

/** Adds one style layer's depth and colour meshes to a tile's buildings. */
const addLayerMeshes = (buildings: TileBuildings, layer: ExtrusionMesh['layers'][number], context: LayerMeshesContext): void => {
  const { extrusions, tileName, materials, morphHost } = context
  const { attributes, shadowBounds } = buildings
  // A copy: a view would keep every layer's triangles until the last layer is drawn.
  const geometry = createExtrusionGeometry(attributes, extrusions.indices.slice(layer.start, layer.start + layer.count))

  // Three sorts by it, and would measure it from the vertices at the first draw: they may be gone from the page by then.
  geometry.boundingSphere = buildings.footprint.getBoundingSphere(new Sphere())
  const uploadedOnce = [...attributes.uploadedOnce, geometry.index!]
  const depth = createExtrusionMesh(geometry, materials.depth, shadowBounds.box)
  const color = createExtrusionMesh(geometry, materials.opaque, shadowBounds.box)

  depth.name = `MapStyleExtrusionDepth ${layer.layerId} ${tileName}`
  color.name = `MapStyleExtrusion ${layer.layerId} ${tileName}`
  for (const mesh of [depth, color]) {
    ;(mesh.userData as ExtrusionMeshUserData).extrusionCenterMercatorYMeters = extrusions.originMercatorYMeters
    enableFlatMorph(mesh, [extrusions.originMercatorXMeters, extrusions.originMercatorYMeters, 0], morphHost)
    buildings.group.add(mesh)
  }

  releaseArraysOnceDrawn(color, uploadedOnce)
  // The atmosphere draws their shadows once `objectShadows` is on.
  setShadowCasterBounds(color, shadowBounds)
  // Style order among translucent layers: each one's depth pass, then its colour.
  depth.renderOrder = layer.layerIndex * 2
  color.renderOrder = layer.layerIndex * 2 + 1
  buildings.layers.push({ color, depth, opacity: layer.opacity, nextZoomOpacity: layer.nextZoomOpacity })
}

/** Has a mesh let go of its vertices on the page after its draws, until the GPU holds them all (its colour draw uses every one). */
const releaseArraysOnceDrawn = (mesh: Mesh, attributes: readonly BufferAttribute[]): void => {
  const afterRender = mesh.onAfterRender

  // oxlint-disable-next-line max-params -- three's onAfterRender hook passes these six, all forwarded
  mesh.onAfterRender = (renderer, scene, camera, geometry, material, group) => {
    afterRender.call(mesh, renderer, scene, camera, geometry, material, group)
    if (releaseUploadedArrays(renderer as unknown as Renderer, attributes)) mesh.onAfterRender = afterRender
  }
}

/** Frees a tile's meshes and their GPU buffers. */
const disposeTileBuildings = ({ group, layers }: TileBuildings): void => {
  group.removeFromParent()
  // Each mesh draws its own instanced copy of the layer's geometry (world copies on the flat map).
  for (const { color, depth } of layers) {
    color.geometry.dispose()
    depth.geometry.dispose()
    releaseRenderObjects(color)
    releaseRenderObjects(depth)
  }
}

/** The meshes of the processed tiles that have been placed, until `dispose`. */
export class BuiltTiles {
  protected readonly buildings = new WeakMap<ExtrusionMesh, TileBuildings>()

  /** The meshes of `extrusions`, made the first time. */
  take(request: TileRequest, extrusions: ExtrusionMesh, materials: ExtrusionMaterials, morphHost: FlatMorphHost): TileBuildings {
    let buildings = this.buildings.get(extrusions)

    if (buildings === undefined) {
      buildings = createTileBuildings(request, extrusions, materials, morphHost)
      this.buildings.set(extrusions, buildings)
    }

    return buildings
  }

  /** Frees the meshes of `extrusions`, if any were made. */
  dispose(extrusions: ExtrusionMesh): void {
    const buildings = this.buildings.get(extrusions)

    if (buildings === undefined) return

    this.buildings.delete(extrusions)
    disposeTileBuildings(buildings)
  }
}

/** The box a tile's buildings fill on flat ground, and whether any grows between zooms. */
const measureFootprint = (extrusions: ExtrusionMesh): { footprint: Box3; grows: boolean } => {
  let tallestGrowth = 0
  let deepestFall = 0
  let grows = false

  for (const delta of extrusions.heightDeltas) {
    grows ||= delta !== 0
    tallestGrowth = Math.max(tallestGrowth, delta)
    deepestFall = Math.min(deepestFall, delta)
  }

  const footprint = new Box3().setFromArray(extrusions.positions)

  footprint.min.z += deepestFall
  footprint.max.z += tallestGrowth

  return { footprint, grows }
}

/**
 * Moves a tile's shadow bounds to the ground its buildings were just lifted to: as if each stood on both the lowest and
 * the highest of the tile's grounds, which is wide enough without a pass over every vertex.
 */
const updateShadowBounds = ({ shadowBounds, footprint }: TileBuildings, elevations: ArrayLike<number>): void => {
  let lowest = Infinity
  let highest = -Infinity

  for (let building = 0; building < elevations.length; building++) {
    lowest = Math.min(lowest, elevations[building]!)
    highest = Math.max(highest, elevations[building]!)
  }

  shadowBounds.revision++
  if (elevations.length === 0) return

  const { box } = shadowBounds
  // The lift follows the Earth's curvature: it leans outwards away from the tile's centre.
  const lean = Math.max(Math.abs(lowest), Math.abs(highest)) * MAXIMUM_TILE_LEAN

  box.copy(footprint)
  box.min.x -= lean
  box.min.y -= lean
  box.min.z += lowest
  box.max.x += lean
  box.max.y += lean
  box.max.z += highest
}

/**
 * Writes the elevation each building stands at, `force` even when none changed. Returns whether any was written.
 */
export const liftBuildings = (tile: ExtrusionTile, elevations: ArrayLike<number>, force: boolean): boolean => {
  const { extrusions, buildings } = tile

  if (extrusions === null || buildings === null) return false

  const { attributes } = buildings
  const array = attributes.elevation.array as Float32Array
  const starts = extrusions.buildingVertexStarts
  let changed = force

  for (let building = 0; building < elevations.length; building++) {
    const elevation = elevations[building]!
    const first = starts[building]!

    if (!changed && Math.abs(array[first]! - elevation) < ELEVATION_TOLERANCE_METERS) continue

    changed = true
    array.fill(elevation, first, starts[building + 1]!)
  }

  if (!changed) return false

  attributes.elevation.needsUpdate = true
  updateShadowBounds(buildings, elevations)

  return true
}

/** Has a tile's shadows drawn again when its buildings grew towards the next zoom. @hot */
export const growShadow = (buildings: TileBuildings, zoomFactor: number): void => {
  if (buildings.shadowZoomFactor === null || buildings.shadowZoomFactor === zoomFactor) return

  buildings.shadowZoomFactor = zoomFactor
  buildings.shadowBounds.revision++
}

/** Sizes a tile's terrain grid to about `GRID_SPACING_METERS` per cell, every point unknown. */
export const initializeGrid = (tile: ExtrusionTile): void => {
  const latitude = tileRowToLatitude(tile.request.y + 0.5, tile.request.z)
  const sizeMeters = (EARTH_CIRCUMFERENCE_METERS * Math.cos(latitude)) / 2 ** tile.request.z

  tile.gridCells = Math.min(MAXIMUM_GRID_CELLS, Math.max(MINIMUM_GRID_CELLS, Math.ceil(sizeMeters / GRID_SPACING_METERS)))
  tile.grid = new Float64Array((tile.gridCells + 1) ** 2).fill(Number.NaN)
}
