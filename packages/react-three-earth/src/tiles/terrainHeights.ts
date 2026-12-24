import { Vector3, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Matrix4, type Mesh, type Object3D } from 'three'

import { earthCenteredToGeodetic, type GeodeticRadians } from '../core/geodesy.js'

/** What the sampler reads from a terrain tile (3DTilesRenderer's tile objects). */
interface TerrainTile {
  boundingVolume?: { region?: number[] }
  engineData?: { scene?: Object3D | null }
  geometricError?: number
  __depth?: number
}

/**
 * Triangles of a tile mesh bucketed in a grid over longitude and latitude, with each vertex's longitude and latitude,
 * built once per geometry. Skirt triangles (vertical walls) have no area there and are left out.
 */
interface TriangleGrid {
  longitudes: Float64Array
  latitudes: Float64Array
  /** Each vertex's height above the ellipsoid, in metres (what exaggeration scales). */
  heights: Float64Array
  west: number
  south: number
  cellWidth: number
  cellHeight: number
  /** Triangles with less area than this (twice their area, in radians squared) are skirt walls. */
  minimumDeterminant: number
  /** Triangle indices (first index of three in the index buffer) per cell, row by row. */
  cells: Int32Array[]
}

const GRID_SIZE = 16
/**
 * Twice a triangle's area over its longest edge squared, under which it is a wall seen edge-on (a skirt): 0.5 for a right
 * isosceles triangle, about 1e-6 for a float32 skirt.
 */
const MAXIMUM_WALL_SHAPE = 1e-3
/** How far outside a triangle (in barycentric weight) a point may lie and still read it, when no triangle holds it. */
const NEAREST_TRIANGLE_TOLERANCE = 1e-4
/** Neighbours' bounds may cross by a rounding error, a few micrometres on the ground, without one covering the other. */
const SHARED_EDGE_RADIANS = 1e-12
const grids = new WeakMap<BufferGeometry, TriangleGrid | null>()
const vertex = new Vector3()
const vertexA = new Vector3()
const vertexB = new Vector3()
const vertexC = new Vector3()
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

let latestTerrainVersion = 0

/**
 * A version no terrain has had before: what keeps heights with the version they were read at never takes those of a
 * terrain put in another's place.
 */
export const nextTerrainVersion = (): number => ++latestTerrainVersion

/**
 * The point being read, set by `TerrainHeights`, and the height found there: fields, since V8 allocates each fraction
 * handed to, or returned by, a function it does not inline, thousands of times a frame here.
 */
const query = { longitude: 0, latitude: 0, exaggeration: 1, heightMeters: 0 }

/** A triangle of a tile mesh (its vertex indices) and a point's barycentric weights in it. */
interface WeightedTriangle {
  index0: number
  index1: number
  index2: number
  weight0: number
  weight1: number
  weight2: number
}

/** The triangle under the point, and the nearest one when none holds it: scratch. */
const holding: WeightedTriangle = { index0: 0, index1: 0, index2: 0, weight0: 0, weight1: 0, weight2: 0 }
const nearest: WeightedTriangle = { index0: 0, index1: 0, index2: 0, weight0: 0, weight1: 0, weight2: 0 }

/** A tile on screen: its bounds in radians, and its mesh and triangle grid once a point in it was read. */
interface IndexedTile {
  tile: TerrainTile
  west: number
  south: number
  east: number
  north: number
  area: number
  mesh: Mesh | null | undefined
  grid: TriangleGrid | null
  /** Whether a smaller tile covers part of it (tiles fading in or out), so it is not always the one drawn on top. */
  covered: boolean | undefined
}

/**
 * Reads the heights of the terrain tiles on screen, thousands a frame: it lists them once each time they change, and tries
 * the tile of the last read first, since reads come in rows and clusters.
 *
 * @internal
 */
export class TerrainHeights {
  protected version = Number.NaN
  /** The smallest first: the first to hold a point is the deepest there (tiles fading out keep their parent visible). */
  protected tiles: IndexedTile[] = []
  protected last: IndexedTile | null = null

  /** Follows the tiles on screen: `version` goes up whenever they, or their ground, change. Call it before reading. @hot */
  follow(visibleTiles: Iterable<unknown>, version: number): this {
    if (version !== this.version) {
      this.version = version
      this.index(visibleTiles)
    }

    return this
  }

  /**
   * Height of the terrain as drawn at a position, in metres above the ellipsoid: the deepest visible tile there, its
   * triangle under the point, interpolated in ECEF (so the chord a coarse tile cuts below the curved Earth counts).
   * Null where no visible tile covers the point. Much cheaper than a raycast. With an `exaggeration` other than 1, each
   * vertex is lifted by (exaggeration − 1) times its own height, as the vertex shader does, so the chord stays unscaled.
   *
   * @hot
   */
  height(longitudeRadians: number, latitudeRadians: number, exaggeration = 1): number | null {
    query.longitude = longitudeRadians
    query.latitude = latitudeRadians
    query.exaggeration = exaggeration
    const found = this.tileAt(longitudeRadians, latitudeRadians)

    if (found === null) return null

    if (found.mesh === undefined) resolveMesh(found)

    if (found.mesh === null || found.grid === null) return null

    return sampleMesh(found.mesh!, found.grid) ? query.heightMeters : null
  }

  /**
   * How far the ground of the tile `height` reads may lie from the source's, in metres (its geometric error); null where
   * no visible tile covers the point.
   *
   * @hot
   */
  error(longitudeRadians: number, latitudeRadians: number, exaggeration = 1): number | null {
    const geometricError = this.tileAt(longitudeRadians, latitudeRadians)?.tile.geometricError

    return geometricError === undefined ? null : geometricError * Math.max(exaggeration, 1)
  }

  /** @hot */
  protected tileAt(longitude: number, latitude: number): IndexedTile | null {
    const { last, tiles } = this

    // On an edge two tiles share, the order of the list decides, not the read before: the same point reads the same height.
    if (last !== null && holdsInside(last, longitude, latitude) && !this.isCovered(last)) return last

    for (let index = 0; index < tiles.length; index++) {
      if (holds(tiles[index]!, longitude, latitude)) return (this.last = tiles[index]!)
    }

    return null
  }

  /** @hot */
  protected isCovered(indexed: IndexedTile): boolean {
    if (indexed.covered !== undefined) return indexed.covered

    indexed.covered = false
    for (let index = 0; index < this.tiles.length; index++) {
      const other = this.tiles[index]!

      if (other === indexed) break

      if (overlaps(other, indexed)) {
        indexed.covered = true
        break
      }
    }

    return indexed.covered
  }

  protected index(visibleTiles: Iterable<unknown>): void {
    this.last = null
    this.tiles = []

    for (const tile of visibleTiles as Iterable<TerrainTile>) {
      const region = tile.boundingVolume?.region

      if (region === undefined || tile.engineData?.scene == null) continue

      const [west = 0, south = 0, east = 0, north = 0] = region

      this.tiles.push({ tile, west, south, east, north, area: (east - west) * (north - south), mesh: undefined, grid: null, covered: undefined })
    }

    this.tiles.sort((first, second) => first.area - second.area)
  }
}

/** @hot */
const holds = (indexed: IndexedTile, longitude: number, latitude: number): boolean => {
  return longitude >= indexed.west && longitude <= indexed.east && latitude >= indexed.south && latitude <= indexed.north
}

/** @hot */
const holdsInside = (indexed: IndexedTile, longitude: number, latitude: number): boolean => {
  return longitude > indexed.west && longitude < indexed.east && latitude > indexed.south && latitude < indexed.north
}

/** @hot */
const overlaps = (first: IndexedTile, second: IndexedTile): boolean => {
  return (
    first.west < second.east - SHARED_EDGE_RADIANS &&
    first.east > second.west + SHARED_EDGE_RADIANS &&
    first.south < second.north - SHARED_EDGE_RADIANS &&
    first.north > second.south + SHARED_EDGE_RADIANS
  )
}

/** A tile's mesh and its triangle grid, for the first point read in it. */
const resolveMesh = (indexed: IndexedTile): void => {
  const mesh = findMesh(indexed.tile.engineData!.scene!)

  indexed.mesh = mesh
  if (mesh === null) return

  // A tile added this frame has not been through a render's matrix update yet.
  mesh.updateWorldMatrix(true, false)
  let grid = grids.get(mesh.geometry)

  if (grid === undefined) {
    grid = buildGrid(mesh.geometry, mesh.matrixWorld, indexed.west, indexed.east)
    grids.set(mesh.geometry, grid)
  }

  indexed.grid = grid
}

/** Drops the triangle grid built for `geometry`: its positions moved (terrain edits), so the next read rebuilds it. */
export const forgetTerrainHeightGrid = (geometry: BufferGeometry): void => {
  grids.delete(geometry)
}

const findMesh = (scene: Object3D): Mesh | null => {
  if ((scene as Mesh).isMesh) return scene as Mesh

  for (const child of scene.children) {
    const mesh = findMesh(child)

    if (mesh !== null) return mesh
  }

  return null
}

/**
 * Writes the height at `query` on a tile's mesh to it; false when no triangle holds the point.
 *
 * @hot
 */
const sampleMesh = (mesh: Mesh, grid: TriangleGrid): boolean => {
  const { geometry } = mesh
  const { longitude, latitude } = query
  const column = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((longitude - grid.west) / grid.cellWidth)))
  const row = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((latitude - grid.south) / grid.cellHeight)))
  const cell = grid.cells[row * GRID_SIZE + column]!
  // On a tile's edge, float32 vertices can leave the point a hair outside every triangle: take the nearest one then.
  let nearestWeight = -NEAREST_TRIANGLE_TOLERANCE
  let hasNearest = false

  for (let triangle = 0; triangle < cell.length; triangle++) {
    if (!weighTriangle(geometry.index!, grid, cell[triangle]!)) continue

    const smallestWeight = Math.min(holding.weight0, holding.weight1, holding.weight2)

    if (smallestWeight < -1e-9) {
      if (smallestWeight > nearestWeight) {
        nearestWeight = smallestWeight
        hasNearest = true
        copyTriangle(holding, nearest)
      }

      continue
    }

    interpolateHeight(mesh, grid, holding)

    return true
  }

  if (hasNearest) interpolateHeight(mesh, grid, nearest)

  return hasNearest
}

/**
 * Writes the triangle at `first` and the point's weights in it into `holding`; false for a skirt wall (no area).
 *
 * @hot
 */
const weighTriangle = (index: BufferAttribute, grid: TriangleGrid, first: number): boolean => {
  const { longitudes, latitudes } = grid
  const { longitude, latitude } = query
  const i0 = index.getX(first)
  const i1 = index.getX(first + 1)
  const i2 = index.getX(first + 2)
  const x0 = longitudes[i0]!
  const y0 = latitudes[i0]!
  const x1 = longitudes[i1]!
  const y1 = latitudes[i1]!
  const x2 = longitudes[i2]!
  const y2 = latitudes[i2]!
  const determinant = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)

  if (Math.abs(determinant) <= grid.minimumDeterminant) return false

  const w0 = ((y1 - y2) * (longitude - x2) + (x2 - x1) * (latitude - y2)) / determinant
  const w1 = ((y2 - y0) * (longitude - x2) + (x0 - x2) * (latitude - y2)) / determinant

  holding.index0 = i0
  holding.index1 = i1
  holding.index2 = i2
  holding.weight0 = w0
  holding.weight1 = w1
  holding.weight2 = 1 - w0 - w1

  return true
}

/** @hot */
const copyTriangle = (source: WeightedTriangle, target: WeightedTriangle): void => {
  target.index0 = source.index0
  target.index1 = source.index1
  target.index2 = source.index2
  target.weight0 = source.weight0
  target.weight1 = source.weight1
  target.weight2 = source.weight2
}

/**
 * Writes the height at the weighted triangle's point to `query`: interpolated in ECEF, then lifted by the exaggeration.
 *
 * @hot
 */
const interpolateHeight = (mesh: Mesh, grid: TriangleGrid, { index0, index1, index2, weight0, weight1, weight2 }: WeightedTriangle): void => {
  const positions = mesh.geometry.getAttribute('position')

  vertexA.fromBufferAttribute(positions, index0)
  vertexB.fromBufferAttribute(positions, index1)
  vertexC.fromBufferAttribute(positions, index2)
  vertex.x = vertexA.x * weight0 + vertexB.x * weight1 + vertexC.x * weight2
  vertex.y = vertexA.y * weight0 + vertexB.y * weight1 + vertexC.y * weight2
  vertex.z = vertexA.z * weight0 + vertexB.z * weight1 + vertexC.z * weight2
  vertex.applyMatrix4(mesh.matrixWorld)
  earthCenteredToGeodetic(vertex.x, vertex.y, vertex.z, geodetic)
  query.heightMeters = geodetic.heightMeters
  if (query.exaggeration === 1) return

  const { heights } = grid

  query.heightMeters += (query.exaggeration - 1) * (heights[index0]! * weight0 + heights[index1]! * weight1 + heights[index2]! * weight2)
}

const projectVertices = (positions: BufferAttribute | InterleavedBufferAttribute, matrixWorld: Matrix4, west: number, east: number) => {
  const count = positions.count
  const longitudes = new Float64Array(count)
  const latitudes = new Float64Array(count)
  const heights = new Float64Array(count)
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (let i = 0; i < count; i++) {
    vertex.fromBufferAttribute(positions, i).applyMatrix4(matrixWorld)
    earthCenteredToGeodetic(vertex.x, vertex.y, vertex.z, geodetic)
    let longitude = geodetic.longitude

    // A vertex on the antimeridian may come back on the other side of it.
    if (longitude < west - Math.PI) longitude += 2 * Math.PI
    else if (longitude > east + Math.PI) longitude -= 2 * Math.PI

    longitudes[i] = longitude
    latitudes[i] = geodetic.latitude
    heights[i] = geodetic.heightMeters
    minimumX = Math.min(minimumX, longitude)
    maximumX = Math.max(maximumX, longitude)
    minimumY = Math.min(minimumY, geodetic.latitude)
    maximumY = Math.max(maximumY, geodetic.latitude)
  }

  return { longitudes, latitudes, heights, minimumX, minimumY, maximumX, maximumY }
}

const buildGrid = (geometry: BufferGeometry, matrixWorld: Matrix4, west: number, east: number): TriangleGrid | null => {
  const index = geometry.index
  const positions = geometry.getAttribute('position')

  if (index === null || positions === undefined) return null

  const { longitudes, latitudes, heights, minimumX, minimumY, maximumX, maximumY } = projectVertices(positions, matrixWorld, west, east)
  const cellWidth = Math.max((maximumX - minimumX) / GRID_SIZE, 1e-12)
  const cellHeight = Math.max((maximumY - minimumY) / GRID_SIZE, 1e-12)
  const minimumDeterminant = cellWidth * cellHeight * 1e-9
  const lists: number[][] = Array.from({ length: GRID_SIZE * GRID_SIZE }, () => [])

  for (let first = 0; first + 2 < index.count; first += 3) {
    const i0 = index.getX(first)
    const i1 = index.getX(first + 1)
    const i2 = index.getX(first + 2)
    const x0 = longitudes[i0]!
    const x1 = longitudes[i1]!
    const x2 = longitudes[i2]!
    const y0 = latitudes[i0]!
    const y1 = latitudes[i1]!
    const y2 = latitudes[i2]!
    // A skirt wall: flat seen from above, though float32 positions leave its bottom a hair off the edge. Judged against
    // the triangle's own size, since a wall's sliver can outweigh a small absolute threshold.
    const determinant = Math.abs((y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2))
    const longestEdgeSquared = Math.max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2)

    if (determinant <= minimumDeterminant || determinant <= MAXIMUM_WALL_SHAPE * longestEdgeSquared) continue

    // On a mesh a whole turn wide (zoom 0 raster-dem terrain, polar caps), a vertex on the antimeridian can come back on
    // either side: a triangle spanning over half a turn is one of those, and would answer for points across the globe.
    if (Math.max(x0, x1, x2) - Math.min(x0, x1, x2) > Math.PI) continue

    const fromColumn = Math.max(0, Math.floor((Math.min(x0, x1, x2) - minimumX) / cellWidth))
    const toColumn = Math.min(GRID_SIZE - 1, Math.floor((Math.max(x0, x1, x2) - minimumX) / cellWidth))
    const fromRow = Math.max(0, Math.floor((Math.min(y0, y1, y2) - minimumY) / cellHeight))
    const toRow = Math.min(GRID_SIZE - 1, Math.floor((Math.max(y0, y1, y2) - minimumY) / cellHeight))

    for (let row = fromRow; row <= toRow; row++) for (let column = fromColumn; column <= toColumn; column++) lists[row * GRID_SIZE + column]!.push(first)
  }

  return {
    longitudes,
    latitudes,
    heights,
    west: minimumX,
    south: minimumY,
    cellWidth,
    cellHeight,
    minimumDeterminant,
    cells: lists.map(list => Int32Array.from(list)),
  }
}
