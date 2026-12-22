// Moves a terrain mesh's vertices to the ground an app edited (`TerrainEditSet`), on the CPU.
import { Matrix4, type BufferGeometry } from 'three'

import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from '../core/geodesy.js'
import type { GeographicBoundsRadians, LocalPointMeters, TerrainEditSet } from '../core/terrainEdits.js'
import { rebuildNormals } from './terrainEditNormals.js'
import {
  attributeOf,
  keepSource,
  restoreSource,
  sourceArray,
  TERRAIN_SOURCE_ELEVATION_ATTRIBUTE,
  TERRAIN_SOURCE_NORMAL_ATTRIBUTE,
  TERRAIN_SOURCE_POSITION_ATTRIBUTE,
  updateBounds,
} from './terrainEditSource.js'
import { TERRAIN_ELEVATION_ATTRIBUTE } from './terrainSurface.js'

/** Lowest and highest heights, in metres above the ellipsoid. */
export interface HeightRangeMeters {
  minimumMeters: number
  maximumMeters: number
}

/** The edits to show on a tile's meshes. */
export interface TileEdits {
  readonly editSets: readonly TerrainEditSet[]
  /** The tile's bounds, to skip the sets that miss it; null checks every set. */
  readonly region: GeographicBoundsRadians | null
  /** Grows to hold the heights of the vertices moved. */
  readonly heightRange?: HeightRangeMeters
}

/** A mesh's vertices on their way to the edited ground. */
interface EditedVertices {
  readonly count: number
  /** The source's positions, in the mesh's frame. */
  readonly source: Float32Array
  readonly meshToEarth: number[]
  readonly longitudes: Float64Array
  readonly latitudes: Float64Array
  /** The source's drawn heights. */
  readonly heights: Float64Array
  /** What the edits add to each drawn height. */
  readonly deltas: Float64Array
  /** The source's true heights where it draws some floored (seafloor at sea level); null on other meshes. */
  readonly trueHeights: Float32Array | null
  /** The edited true height of floored vertices; NaN elsewhere. */
  readonly editedTrueHeights: Float64Array | null
}

const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
const local: LocalPointMeters = { eastMeters: 0, northMeters: 0 }
const earthCentered = new Float64Array(3)
const earthToMesh = new Matrix4()
/** Texture coordinates are quantized to this many steps per unit to match a skirt vertex with the surface vertex above it. */
const TEXTURE_COORDINATE_KEY_STEPS = 2 ** 20

/**
 * Moves a terrain mesh's vertices to the edited ground, along the ellipsoid normal, always from the source's own
 * positions (kept aside), so edits never stack. A skirt vertex moves with the surface vertex above it, so skirts still
 * hide the cracks between tiles. Where the source drew the ground above its true height (seafloor floored at sea level),
 * the true height is edited too. Returns true when the positions changed, edited or put back to the source.
 */
export const applyTerrainEdits = (geometry: BufferGeometry, meshToEarth: Matrix4, { editSets, region, heightRange }: TileEdits): boolean => {
  const relevant = editsOver(region, editSets)
  const position = attributeOf(geometry, 'position')

  if (position === undefined) return false

  if (relevant.length === 0) return restoreSource(geometry)

  // A tile whose region overlaps an edit set but whose vertices all miss it keeps no copies.
  if (!editHeights(readVertices(geometry, meshToEarth, position.count), relevant)) return restoreSource(geometry)

  keepSource(geometry)
  // Read again: the arrays read above are the ones about to be written.
  const vertices = readVertices(geometry, meshToEarth, position.count)

  editHeights(vertices, relevant)
  const surfaceOf = surfaceVertices(geometry, vertices.heights)
  const moved = moveVertices(vertices, surfaceOf, position.array as Float32Array, meshToEarth)

  if (heightRange !== undefined) growHeightRange(vertices, surfaceOf, moved, heightRange)

  position.needsUpdate = true
  writeTrueHeights(geometry, vertices, surfaceOf)
  const sourceNormals = sourceArray(geometry, 'normal', TERRAIN_SOURCE_NORMAL_ATTRIBUTE)

  if (sourceNormals !== null) rebuildNormals(geometry, sourceNormals, moved, surfaceOf)

  updateBounds(geometry)

  return true
}

/** The edit sets that may move a tile, by its region; all of them for a tile without one. */
export const editsOver = (region: GeographicBoundsRadians | null, editSets: readonly TerrainEditSet[]): readonly TerrainEditSet[] =>
  region === null ? editSets : editSets.filter(editSet => overlaps(editSet.geographicBounds, region))

const overlaps = (first: GeographicBoundsRadians, second: GeographicBoundsRadians): boolean =>
  first.west <= second.east && first.east >= second.west && first.south <= second.north && first.north >= second.south

const readVertices = (geometry: BufferGeometry, meshToEarth: Matrix4, count: number): EditedVertices => {
  const trueHeights = sourceArray(geometry, TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SOURCE_ELEVATION_ATTRIBUTE)
  const vertices: EditedVertices = {
    count,
    source: sourceArray(geometry, 'position', TERRAIN_SOURCE_POSITION_ATTRIBUTE)!,
    meshToEarth: meshToEarth.elements,
    longitudes: new Float64Array(count),
    latitudes: new Float64Array(count),
    heights: new Float64Array(count),
    deltas: new Float64Array(count),
    trueHeights,
    editedTrueHeights: trueHeights === null ? null : new Float64Array(count).fill(Number.NaN),
  }

  for (let index = 0; index < count; index++) readVertex(vertices, index)

  return vertices
}

/** @hot */
const readVertex = (vertices: EditedVertices, index: number): void => {
  const { source, meshToEarth: elements } = vertices
  const x = source[index * 3]!
  const y = source[index * 3 + 1]!
  const z = source[index * 3 + 2]!

  earthCenteredToGeodetic(
    elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!,
    elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!,
    elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!,
    geodetic,
  )
  vertices.longitudes[index] = geodetic.longitude
  vertices.latitudes[index] = geodetic.latitude
  vertices.heights[index] = geodetic.heightMeters
}

/** Writes each vertex's change of height; false when no vertex changes. */
const editHeights = (vertices: EditedVertices, editSets: readonly TerrainEditSet[]): boolean => {
  let changed = false

  for (let index = 0; index < vertices.count; index++) if (editVertex(vertices, index, editSets)) changed = true

  return changed
}

/** @hot */
const editVertex = (vertices: EditedVertices, index: number, editSets: readonly TerrainEditSet[]): boolean => {
  const longitude = vertices.longitudes[index]!
  const latitude = vertices.latitudes[index]!
  const drawnHeight = vertices.heights[index]!
  const trueHeight = vertices.trueHeights === null ? drawnHeight : vertices.trueHeights[index]!
  let height = drawnHeight
  let editedTrueHeight = trueHeight

  for (const editSet of editSets) {
    if (!editSet.covers(longitude, latitude)) continue

    editSet.toLocal(longitude, latitude, local)
    height = editSet.editedHeightMeters(height, local.eastMeters, local.northMeters)
    editedTrueHeight = editSet.editedHeightMeters(editedTrueHeight, local.eastMeters, local.northMeters)
  }

  vertices.deltas[index] = height - drawnHeight
  // Floored seafloor takes its own edited depth; elsewhere the true height moves with the drawn one.
  const floored = trueHeight < drawnHeight

  if (floored && vertices.editedTrueHeights !== null) vertices.editedTrueHeights[index] = editedTrueHeight

  return height !== drawnHeight || (floored && editedTrueHeight !== trueHeight)
}

/** The change of height a vertex takes: its own, or the surface vertex's above a skirt vertex. */
const deltaOf = ({ deltas }: EditedVertices, surfaceOf: Int32Array | null, index: number): number => deltas[surfaceOf === null ? index : surfaceOf[index]!]!

/** Writes the edited positions into `target`; returns 1 for each vertex that moved. */
const moveVertices = (vertices: EditedVertices, surfaceOf: Int32Array | null, target: Float32Array, meshToEarth: Matrix4): Uint8Array => {
  const moved = new Uint8Array(vertices.count)

  earthToMesh.copy(meshToEarth).invert()
  target.set(vertices.source)
  for (let index = 0; index < vertices.count; index++) {
    const delta = deltaOf(vertices, surfaceOf, index)

    if (delta === 0) continue

    moved[index] = 1
    geodeticToEarthCentered(vertices.longitudes[index]!, vertices.latitudes[index]!, vertices.heights[index]! + delta, earthCentered)
    writeMeshPosition(target, index)
  }

  return moved
}

/**
 * Writes `earthCentered`, taken into the mesh's frame by `earthToMesh`, as vertex `index` of `target`.
 *
 * @hot
 */
const writeMeshPosition = (target: Float32Array, index: number): void => {
  const elements = earthToMesh.elements
  const x = earthCentered[0]!
  const y = earthCentered[1]!
  const z = earthCentered[2]!

  target[index * 3] = elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!
  target[index * 3 + 1] = elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!
  target[index * 3 + 2] = elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!
}

const growHeightRange = (vertices: EditedVertices, surfaceOf: Int32Array | null, moved: Uint8Array, range: HeightRangeMeters): void => {
  for (let index = 0; index < vertices.count; index++) {
    if (moved[index] === 0) continue

    const height = vertices.heights[index]! + deltaOf(vertices, surfaceOf, index)

    range.minimumMeters = Math.min(range.minimumMeters, height)
    range.maximumMeters = Math.max(range.maximumMeters, height)
  }
}

const writeTrueHeights = (geometry: BufferGeometry, vertices: EditedVertices, surfaceOf: Int32Array | null): void => {
  const { trueHeights, editedTrueHeights } = vertices
  const elevation = attributeOf(geometry, TERRAIN_ELEVATION_ATTRIBUTE)

  if (elevation === undefined || trueHeights === null || editedTrueHeights === null) return

  for (let index = 0; index < vertices.count; index++) {
    const editedTrueHeight = editedTrueHeights[index]!

    elevation.array[index] = Number.isNaN(editedTrueHeight) ? trueHeights[index]! + deltaOf(vertices, surfaceOf, index) : editedTrueHeight
  }

  elevation.needsUpdate = true
}

/** For each vertex, the vertex its height follows: the highest one with the same texture coordinates. Null without any. */
const surfaceVertices = (geometry: BufferGeometry, heights: Float64Array): Int32Array | null => {
  const textureCoordinates = attributeOf(geometry, 'uv')

  if (textureCoordinates === undefined) return null

  const highest = new Map<number, number>()
  const keys = new Float64Array(heights.length)

  for (let index = 0; index < heights.length; index++) {
    const key =
      Math.round(textureCoordinates.getX(index) * TEXTURE_COORDINATE_KEY_STEPS) * (TEXTURE_COORDINATE_KEY_STEPS * 2 + 1) +
      Math.round(textureCoordinates.getY(index) * TEXTURE_COORDINATE_KEY_STEPS)
    const best = highest.get(key)

    keys[index] = key
    if (best === undefined || heights[index]! > heights[best]!) highest.set(key, index)
  }

  return Int32Array.from(keys, key => highest.get(key)!)
}
