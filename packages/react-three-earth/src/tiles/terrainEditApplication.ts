import { BufferAttribute, Matrix4, type BufferGeometry, type Object3D } from 'three'

import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from '../core/geodesy.js'
import { type GeographicBoundsRadians, type LocalPointMeters, type TerrainEditSet } from '../core/terrainEdits.js'
import { TERRAIN_ELEVATION_ATTRIBUTE } from './terrainSurface.js'

/**
 * Name of the vertex attribute keeping each vertex's position as the terrain source gave it, on meshes that terrain
 * edits moved. Only the CPU reads it (no shader does, so it is never uploaded); a tile split by the imagery overlays
 * interpolates it with the other attributes, so its pieces know their source heights too.
 */
export const TERRAIN_SOURCE_POSITION_ATTRIBUTE = 'terrainSourcePosition'
/** Name of the vertex attribute keeping each vertex's normal as the source gave it, beside `TERRAIN_SOURCE_POSITION_ATTRIBUTE`. */
export const TERRAIN_SOURCE_NORMAL_ATTRIBUTE = 'terrainSourceNormal'
/** Name of the attribute keeping `TERRAIN_ELEVATION_ATTRIBUTE` (the true height under floored seafloor) as the source gave it. */
export const TERRAIN_SOURCE_ELEVATION_ATTRIBUTE = 'terrainSourceElevation'

/** Lowest and highest heights, in metres above the ellipsoid. */
export interface HeightRangeMeters {
  minimumMeters: number
  maximumMeters: number
}

const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
const local: LocalPointMeters = { eastMeters: 0, northMeters: 0 }
const earthCentered = new Float64Array(3)
const earthToMesh = new Matrix4()
/** uv coordinates are quantized to this many steps per unit to match a skirt vertex with the surface vertex above it. */
const UV_KEY_STEPS = 2 ** 20

/**
 * Moves a terrain mesh's vertices to the edited ground: each vertex's height becomes what `editSets` make of the source
 * height there (`TerrainEditSet.editedHeightMeters`), along the ellipsoid normal. `meshToEarth` places the mesh's
 * positions in earth-centred metres. Returns true when the positions changed (edited, or put back to the source).
 *
 * - The source positions and normals are kept (`TERRAIN_SOURCE_POSITION_ATTRIBUTE`), so edits can change again and the
 *   result never stacks on an earlier one.
 * - A skirt vertex (the same uv as a surface vertex, lower) moves with the surface vertex above it, so skirts keep their
 *   length and still hide the cracks between tiles.
 * - Normals of the moved vertices and their neighbours are rebuilt from the surface triangles around them (the first
 *   geometry group, without the triangles that reach a skirt vertex).
 * - The drawn ground is edited from the drawn height. Where the source drew the ground above its true height
 *   (`TERRAIN_ELEVATION_ATTRIBUTE`: seafloor floored at sea level), the true height is edited too, from the true height,
 *   so a flatten reaches its level there and blend bands stay continuous.
 */
export function applyTerrainEdits(
  geometry: BufferGeometry,
  meshToEarth: Matrix4,
  editSets: readonly TerrainEditSet[],
  region: GeographicBoundsRadians | null,
  heightRange: HeightRangeMeters | null = null,
): boolean {
  const relevant = region === null ? editSets : editSets.filter(editSet => overlaps(editSet.geographicBounds, region))
  const position = geometry.getAttribute('position') as BufferAttribute | undefined
  if (position === undefined) return false
  const normal = geometry.getAttribute('normal') as BufferAttribute | undefined
  let sourcePosition = geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE) as BufferAttribute | undefined
  let sourceNormal = geometry.getAttribute(TERRAIN_SOURCE_NORMAL_ATTRIBUTE) as BufferAttribute | undefined

  if (relevant.length === 0) return restoreSource(geometry)

  const count = position.count
  const longitudes = new Float64Array(count)
  const latitudes = new Float64Array(count)
  const heights = new Float64Array(count)
  const e = meshToEarth.elements
  const source = (sourcePosition ?? position).array as Float32Array
  const elevation = geometry.getAttribute(TERRAIN_ELEVATION_ATTRIBUTE) as BufferAttribute | undefined
  let sourceElevation = geometry.getAttribute(TERRAIN_SOURCE_ELEVATION_ATTRIBUTE) as BufferAttribute | undefined
  const trueSource = elevation === undefined ? null : ((sourceElevation ?? elevation).array as Float32Array)
  for (let index = 0; index < count; index++) {
    const x = source[index * 3]!
    const y = source[index * 3 + 1]!
    const z = source[index * 3 + 2]!
    earthCenteredToGeodetic(
      e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
      e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
      e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
      geodetic,
    )
    longitudes[index] = geodetic.longitude
    latitudes[index] = geodetic.latitude
    heights[index] = geodetic.heightMeters
  }

  // Every vertex's own change first: a tile whose region overlaps an edit set but whose vertices all miss it stops here.
  const deltas = new Float64Array(count)
  // The edited true height of floored vertices (true height below the drawn one); NaN elsewhere.
  const editedTrueHeights = trueSource === null ? null : new Float64Array(count).fill(NaN)
  let anyMoved = false
  for (let index = 0; index < count; index++) {
    const drawnHeight = heights[index]!
    const trueHeight = trueSource === null ? drawnHeight : trueSource[index]!
    const floored = trueHeight < drawnHeight
    let height = drawnHeight
    let editedTrue = trueHeight
    const longitude = longitudes[index]!
    const latitude = latitudes[index]!
    for (const editSet of relevant) {
      if (!editSet.covers(longitude, latitude)) continue
      editSet.toLocal(longitude, latitude, local)
      height = editSet.editedHeightMeters(height, local.eastMeters, local.northMeters)
      if (floored) editedTrue = editSet.editedHeightMeters(editedTrue, local.eastMeters, local.northMeters)
    }
    const delta = height - drawnHeight
    deltas[index] = delta
    if (delta !== 0) anyMoved = true
    if (floored && editedTrueHeights !== null) {
      editedTrueHeights[index] = editedTrue
      if (editedTrue !== trueHeight) anyMoved = true
    }
  }
  if (!anyMoved) return restoreSource(geometry)

  if (sourcePosition === undefined) {
    sourcePosition = new BufferAttribute(Float32Array.from(source), 3)
    geometry.setAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE, sourcePosition)
  }
  if (normal !== undefined && sourceNormal === undefined) {
    sourceNormal = new BufferAttribute(Float32Array.from(normal.array as Float32Array), 3)
    geometry.setAttribute(TERRAIN_SOURCE_NORMAL_ATTRIBUTE, sourceNormal)
  }
  if (elevation !== undefined && sourceElevation === undefined) {
    sourceElevation = new BufferAttribute(Float32Array.from(elevation.array as Float32Array), 1)
    geometry.setAttribute(TERRAIN_SOURCE_ELEVATION_ATTRIBUTE, sourceElevation)
  }

  // A skirt vertex (the same uv as a higher vertex) takes the change of the surface vertex above it.
  const surfaceOf = surfaceVertices(geometry, heights)

  earthToMesh.copy(meshToEarth).invert()
  const m = earthToMesh.elements
  const target = position.array as Float32Array
  const moved = new Uint8Array(count)
  const elevations = elevation === undefined ? null : (elevation.array as Float32Array)
  const sourceElevations = sourceElevation === undefined ? null : (sourceElevation.array as Float32Array)
  for (let index = 0; index < count; index++) {
    const delta = surfaceOf === null ? deltas[index]! : deltas[surfaceOf[index]!]!
    if (elevations !== null && sourceElevations !== null && editedTrueHeights !== null) {
      // Floored seafloor takes its own edited depth; elsewhere the true height is the drawn one and moves with it.
      const editedTrue = editedTrueHeights[index]!
      elevations[index] = Number.isNaN(editedTrue) ? sourceElevations[index]! + delta : editedTrue
    }
    if (delta === 0) {
      target[index * 3] = source[index * 3]!
      target[index * 3 + 1] = source[index * 3 + 1]!
      target[index * 3 + 2] = source[index * 3 + 2]!
      continue
    }
    moved[index] = 1
    const editedHeight = heights[index]! + delta
    if (heightRange !== null) {
      heightRange.minimumMeters = Math.min(heightRange.minimumMeters, editedHeight)
      heightRange.maximumMeters = Math.max(heightRange.maximumMeters, editedHeight)
    }
    geodeticToEarthCentered(longitudes[index]!, latitudes[index]!, editedHeight, earthCentered)
    const x = earthCentered[0]!
    const y = earthCentered[1]!
    const z = earthCentered[2]!
    target[index * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
    target[index * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
    target[index * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
  }
  position.needsUpdate = true
  if (elevation !== undefined) elevation.needsUpdate = true
  if (normal !== undefined && sourceNormal !== undefined) rebuildNormals(geometry, normal, sourceNormal, moved, surfaceOf)
  updateBounds(geometry)
  return true
}

/** Puts back the source positions, normals and true heights and drops their copies. Returns true when anything changed. */
function restoreSource(geometry: BufferGeometry): boolean {
  let changed = false
  for (const [name, sourceName] of [
    ['position', TERRAIN_SOURCE_POSITION_ATTRIBUTE],
    ['normal', TERRAIN_SOURCE_NORMAL_ATTRIBUTE],
    [TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SOURCE_ELEVATION_ATTRIBUTE],
  ] as const) {
    const source = geometry.getAttribute(sourceName) as BufferAttribute | undefined
    if (source === undefined) continue
    const attribute = geometry.getAttribute(name) as BufferAttribute | undefined
    if (attribute !== undefined) {
      ;(attribute.array as Float32Array).set(source.array as Float32Array)
      attribute.needsUpdate = true
    }
    geometry.deleteAttribute(sourceName)
    changed = true
  }
  if (changed) updateBounds(geometry)
  return changed
}

function overlaps(a: GeographicBoundsRadians, b: GeographicBoundsRadians): boolean {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

/** For each vertex, the index of the vertex its height follows: the highest vertex with the same uv. Null without uvs. */
function surfaceVertices(geometry: BufferGeometry, heights: Float64Array): Int32Array | null {
  const uv = geometry.getAttribute('uv')
  if (uv === undefined) return null
  const count = heights.length
  const highest = new Map<number, number>()
  const keys = new Float64Array(count)
  for (let index = 0; index < count; index++) {
    const key = Math.round(uv.getX(index) * UV_KEY_STEPS) * (UV_KEY_STEPS * 2 + 1) + Math.round(uv.getY(index) * UV_KEY_STEPS)
    keys[index] = key
    const best = highest.get(key)
    if (best === undefined || heights[index]! > heights[best]!) highest.set(key, index)
  }
  const surfaceOf = new Int32Array(count)
  for (let index = 0; index < count; index++) surfaceOf[index] = highest.get(keys[index]!)!
  return surfaceOf
}

/**
 * Starts from the source normals and rebuilds those of moved vertices and their neighbours from the area-weighted normals of the surface
 * triangles (the first group, or all triangles without groups) around them. A triangle that reaches a skirt vertex
 * (`surfaceOf[vertex] !== vertex`) is a skirt wall: it is left out, so skirt walls keep their source normals and the
 * steep walls do not tilt the normals along the tile's edge.
 */
function rebuildNormals(geometry: BufferGeometry, normal: BufferAttribute, sourceNormal: BufferAttribute, moved: Uint8Array, surfaceOf: Int32Array | null): void {
  const normals = normal.array as Float32Array
  normals.set(sourceNormal.array as Float32Array)
  const index = geometry.index
  const positions = geometry.getAttribute('position').array as Float32Array
  const group = geometry.groups[0]
  const start = group?.start ?? 0
  const end = index === null ? 0 : group === undefined ? index.count : Math.min(index.count, group.start + group.count)
  // Terrain meshes are always indexed (quantized mesh, raster-dem): without an index, normals stay the source's.
  if (index === null) return
  // The vertices whose normals change: the moved ones and their neighbours, each over its whole fan of triangles.
  const touched = new Uint8Array(moved.length)
  for (let corner = start; corner + 2 < end; corner += 3) {
    const a = index.getX(corner)
    const b = index.getX(corner + 1)
    const c = index.getX(corner + 2)
    if (surfaceOf !== null && (surfaceOf[a] !== a || surfaceOf[b] !== b || surfaceOf[c] !== c)) continue
    if (moved[a] === 1 || moved[b] === 1 || moved[c] === 1) touched[a] = touched[b] = touched[c] = 1
  }
  const sums = new Float64Array(moved.length * 3)
  for (let corner = start; corner + 2 < end; corner += 3) {
    const a = index.getX(corner)
    const b = index.getX(corner + 1)
    const c = index.getX(corner + 2)
    if (touched[a] === 0 && touched[b] === 0 && touched[c] === 0) continue
    if (surfaceOf !== null && (surfaceOf[a] !== a || surfaceOf[b] !== b || surfaceOf[c] !== c)) continue
    const abX = positions[b * 3]! - positions[a * 3]!
    const abY = positions[b * 3 + 1]! - positions[a * 3 + 1]!
    const abZ = positions[b * 3 + 2]! - positions[a * 3 + 2]!
    const acX = positions[c * 3]! - positions[a * 3]!
    const acY = positions[c * 3 + 1]! - positions[a * 3 + 1]!
    const acZ = positions[c * 3 + 2]! - positions[a * 3 + 2]!
    // Twice the triangle's area times its normal: larger triangles weigh more.
    const faceX = abY * acZ - abZ * acY
    const faceY = abZ * acX - abX * acZ
    const faceZ = abX * acY - abY * acX
    addFaceNormal(sums, a, faceX, faceY, faceZ)
    addFaceNormal(sums, b, faceX, faceY, faceZ)
    addFaceNormal(sums, c, faceX, faceY, faceZ)
  }
  for (let vertex = 0; vertex < moved.length; vertex++) {
    if (touched[vertex] === 0) continue
    const x = sums[vertex * 3]!
    const y = sums[vertex * 3 + 1]!
    const z = sums[vertex * 3 + 2]!
    const length = Math.hypot(x, y, z)
    if (length === 0) continue
    // Keep the source normal's side: the index winding is the source's, so a face normal could point either way.
    const sourceSide = normals[vertex * 3]! * x + normals[vertex * 3 + 1]! * y + normals[vertex * 3 + 2]! * z >= 0 ? 1 : -1
    normals[vertex * 3] = (sourceSide * x) / length
    normals[vertex * 3 + 1] = (sourceSide * y) / length
    normals[vertex * 3 + 2] = (sourceSide * z) / length
  }
  normal.needsUpdate = true
}

function addFaceNormal(sums: Float64Array, vertex: number, x: number, y: number, z: number): void {
  sums[vertex * 3] = sums[vertex * 3]! + x
  sums[vertex * 3 + 1] = sums[vertex * 3 + 1]! + y
  sums[vertex * 3 + 2] = sums[vertex * 3 + 2]! + z
}

function updateBounds(geometry: BufferGeometry): void {
  if (geometry.boundingSphere !== null) geometry.computeBoundingSphere()
  if (geometry.boundingBox !== null) geometry.computeBoundingBox()
}

/** What `keepTileSplitsOnSourceHeights` wraps: 3DTilesRenderer's `QuantizedMeshPlugin` (0.5.4). */
interface QuantizedMeshPluginLike {
  parseToMesh(buffer: ArrayBuffer, tile: unknown, extension: string, url: string, ...rest: unknown[]): unknown
}

const SPLIT_KEEPER = Symbol('terrainEditSplitKeeper')
/** The scene each tile's model was last prepared from (`rememberTileScene`), by tile. */
const tileScenes = new WeakMap<object, Object3D>()

/**
 * Records the scene a tile's model was prepared (and edited) from. `QuantizedMeshPlugin` splits a tile from that scene
 * before 3DTilesRenderer stores it in `tile.engineData.scene` (other plugins may still be processing it), so
 * `keepTileSplitsOnSourceHeights` looks here first.
 */
export function rememberTileScene(tile: object, scene: Object3D): void {
  tileScenes.set(tile, scene)
}

/** Drops what `rememberTileScene` kept for a tile, when its content is disposed (tiles outlive their content). */
export function forgetTileScene(tile: object): void {
  tileScenes.delete(tile)
}

/**
 * `QuantizedMeshPlugin` makes the children of its deepest tiles by clipping the parent's mesh as it stands
 * (`quantized_tile_split`), copying only its positions, normals and uvs. While it clips, this puts the parent's source
 * positions and normals in place of the edited ones, so the children start from the source like any loaded tile and
 * take the edits themselves, never twice. Overrides a private step of 3d-tiles-renderer 0.5.4: re-check on upgrade.
 */
export function keepTileSplitsOnSourceHeights(plugin: QuantizedMeshPluginLike): void {
  const marked = plugin as QuantizedMeshPluginLike & { [SPLIT_KEEPER]?: true }
  if (marked[SPLIT_KEEPER] === true) return
  marked[SPLIT_KEEPER] = true
  const parseToMesh = plugin.parseToMesh.bind(plugin)
  plugin.parseToMesh = (buffer, tile, extension, url, ...rest) => {
    if (extension !== 'quantized_tile_split') return parseToMesh(buffer, tile, extension, url, ...rest)
    const parent = (tile as { parent?: { engineData?: { scene?: Object3D | null } } | null }).parent ?? null
    const parentScene = parent === null ? null : (tileScenes.get(parent) ?? parent.engineData?.scene ?? null)
    const restore = parentScene === null ? null : swapInSourceAttributes(parentScene)
    try {
      // The clip runs before the method's first await, so the swap covers it and nothing renders in between.
      return parseToMesh(buffer, tile, extension, url, ...rest)
    } finally {
      restore?.()
    }
  }
}

/** Puts the source positions and normals in every edited mesh of `scene`; returns the function that puts the edited ones back. */
function swapInSourceAttributes(scene: Object3D): () => void {
  const swaps: Array<{ attribute: BufferAttribute; edited: Float32Array }> = []
  scene.traverse(object => {
    const geometry = (object as unknown as { geometry?: BufferGeometry }).geometry
    if (geometry === undefined) return
    for (const [name, sourceName] of [
      ['position', TERRAIN_SOURCE_POSITION_ATTRIBUTE],
      ['normal', TERRAIN_SOURCE_NORMAL_ATTRIBUTE],
      [TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SOURCE_ELEVATION_ATTRIBUTE],
    ] as const) {
      const attribute = geometry.getAttribute(name) as BufferAttribute | undefined
      const source = geometry.getAttribute(sourceName) as BufferAttribute | undefined
      if (attribute === undefined || source === undefined) continue
      swaps.push({ attribute, edited: attribute.array as Float32Array })
      attribute.array = source.array
    }
  })
  return () => {
    for (const { attribute, edited } of swaps) attribute.array = edited
  }
}
