// The flat-map attributes of a terrain mesh, computed on the CPU in double precision when it loads (`FlatMapPlugin`).
import { BufferAttribute, Matrix3, type BufferGeometry, type InterleavedBufferAttribute, type Matrix4 } from 'three'

import { earthCenteredToGeodetic, type GeodeticRadians } from '../core/geodesy.js'
import { latitudeToMercatorY, longitudeToMercatorX, mercatorScaleFactor, unwrapLongitude } from '../view/webMercator.js'
import { TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SURFACE_ATTRIBUTE, writeTerrainSurface, type TerrainSurfaceVertex } from './terrainSurface.js'

/** Name of the vertex attribute holding each vertex's flat-map position, relative to the mesh's flat centre. */
export const FLAT_POSITION_ATTRIBUTE = 'positionFlat'
/**
 * Name of the vertex attribute holding each vertex's height as a vector in the mesh's frame: from the ellipsoid
 * straight up to the vertex (the ellipsoid normal times the height). Exaggeration adds it again, scaled.
 */
export const HEIGHT_OFFSET_ATTRIBUTE = 'heightOffset'

const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * Writes `positionFlat`: each vertex in Web Mercator metres (height scaled by the local scale factor),
 * relative to the centre of the mesh's flat bounding box, and `heightOffset`: each vertex's height along the
 * ellipsoid normal, in the mesh's frame, and `terrainSurface` (see `TERRAIN_SURFACE_ATTRIBUTE`): each vertex's
 * elevation and its normal in east-north-up. Returns the flat centre.
 *
 * @internal
 */
export const computeFlatPositions = (geometry: BufferGeometry, meshToEarth: Matrix4, referenceLongitude: number | null): [number, number, number] => {
  const position = geometry.getAttribute('position')
  const count = position.count
  const flat: FlatPositions = {
    position,
    normal: geometry.getAttribute('normal'),
    trueElevation: geometry.getAttribute(TERRAIN_ELEVATION_ATTRIBUTE),
    meshToEarth: meshToEarth.elements,
    // Directions from the tile set's frame back into the mesh's (the inverse of its linear part).
    earthToMesh: new Matrix3().setFromMatrix4(meshToEarth).invert().elements,
    reference: referenceLongitude,
    flat: new Float64Array(count * 3),
    heightOffsets: new Float32Array(count * 3),
    surface: new Float32Array(count * 3),
    minimum: [Infinity, Infinity, Infinity],
    maximum: [-Infinity, -Infinity, -Infinity],
  }

  for (let index = 0; index < count; index++) writeFlatVertex(flat, index)

  const { minimum, maximum } = flat
  const center: [number, number, number] =
    count === 0 ? [0, 0, 0] : [(minimum[0] + maximum[0]) / 2, (minimum[1] + maximum[1]) / 2, (minimum[2] + maximum[2]) / 2]
  const relative = new Float32Array(count * 3)

  for (let index = 0; index < count * 3; index++) relative[index] = flat.flat[index]! - center[index % 3]!

  writeAttribute(geometry, FLAT_POSITION_ATTRIBUTE, relative)
  writeAttribute(geometry, HEIGHT_OFFSET_ATTRIBUTE, flat.heightOffsets)
  writeAttribute(geometry, TERRAIN_SURFACE_ATTRIBUTE, flat.surface)

  return center
}

/** Writes into the attribute that is there when the size matches (terrain edits recompute them), so its GPU buffer stays. */
const writeAttribute = (geometry: BufferGeometry, name: string, values: Float32Array): void => {
  const existing = geometry.getAttribute(name) as BufferAttribute | undefined

  if (existing?.itemSize === 3 && existing.array.length === values.length && existing.array instanceof Float32Array) {
    existing.array.set(values)
    existing.needsUpdate = true

    return
  }

  geometry.setAttribute(name, new BufferAttribute(values, 3))
}

type VertexAttribute = BufferAttribute | InterleavedBufferAttribute

/** What `computeFlatPositions` reads and writes for each vertex of a mesh. */
interface FlatPositions {
  position: VertexAttribute
  normal: VertexAttribute | undefined
  trueElevation: VertexAttribute | undefined
  /** The mesh's matrix into the tile set's frame (ECEF), column-major. */
  meshToEarth: number[]
  earthToMesh: number[]
  /** The longitude the flat positions unwrap around: the first vertex's when none is given. */
  reference: number | null
  /** Web Mercator metres, double precision. */
  flat: Float64Array
  heightOffsets: Float32Array
  surface: Float32Array
  /** The flat positions' box. */
  minimum: [number, number, number]
  maximum: [number, number, number]
}

/** One vertex of `writeTerrainSurface`: scratch. */
const surfaceVertex: TerrainSurfaceVertex = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0, normalX: 0, normalY: 0, normalZ: 0 }

/**
 * A vertex's geodetic position from its mesh position, then its height offset, its `terrainSurface` and its flat
 * position (growing the box).
 *
 * @hot
 */
const writeFlatVertex = (flat: FlatPositions, index: number): void => {
  const { position, meshToEarth: elements } = flat
  const x = position.getX(index)
  const y = position.getY(index)
  const z = position.getZ(index)

  earthCenteredToGeodetic(
    elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!,
    elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!,
    elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!,
    geodetic,
  )
  writeHeightOffset(flat, index)
  writeFlatSurface(flat, index)
  flat.reference ??= geodetic.longitude
  const longitude = unwrapLongitude(geodetic.longitude, flat.reference)
  const flatX = longitudeToMercatorX(longitude)
  const flatY = latitudeToMercatorY(geodetic.latitude)
  const flatZ = geodetic.heightMeters * mercatorScaleFactor(geodetic.latitude)

  flat.flat[index * 3] = flatX
  flat.flat[index * 3 + 1] = flatY
  flat.flat[index * 3 + 2] = flatZ
  growBox(flat, index)
}

/**
 * The vertex's height along the ellipsoid normal (`geodetic`), in the mesh's frame.
 *
 * @hot
 */
const writeHeightOffset = ({ earthToMesh, heightOffsets }: FlatPositions, index: number): void => {
  const cosLatitude = Math.cos(geodetic.latitude)
  const upX = cosLatitude * Math.cos(geodetic.longitude) * geodetic.heightMeters
  const upY = cosLatitude * Math.sin(geodetic.longitude) * geodetic.heightMeters
  const upZ = Math.sin(geodetic.latitude) * geodetic.heightMeters

  heightOffsets[index * 3] = earthToMesh[0]! * upX + earthToMesh[3]! * upY + earthToMesh[6]! * upZ
  heightOffsets[index * 3 + 1] = earthToMesh[1]! * upX + earthToMesh[4]! * upY + earthToMesh[7]! * upZ
  heightOffsets[index * 3 + 2] = earthToMesh[2]! * upX + earthToMesh[5]! * upY + earthToMesh[8]! * upZ
}

/**
 * The vertex's `terrainSurface`: its true elevation and its normal, into the tile set's frame by the transpose of
 * `earthToMesh` (the normal matrix).
 *
 * @hot
 */
const writeFlatSurface = ({ normal, trueElevation, earthToMesh, surface }: FlatPositions, index: number): void => {
  const normalX = normal === undefined ? 0 : normal.getX(index)
  const normalY = normal === undefined ? 0 : normal.getY(index)
  const normalZ = normal === undefined ? 0 : normal.getZ(index)

  surfaceVertex.longitudeRadians = geodetic.longitude
  surfaceVertex.latitudeRadians = geodetic.latitude
  surfaceVertex.heightMeters = trueElevation === undefined ? geodetic.heightMeters : trueElevation.getX(index)
  surfaceVertex.normalX = earthToMesh[0]! * normalX + earthToMesh[1]! * normalY + earthToMesh[2]! * normalZ
  surfaceVertex.normalY = earthToMesh[3]! * normalX + earthToMesh[4]! * normalY + earthToMesh[5]! * normalZ
  surfaceVertex.normalZ = earthToMesh[6]! * normalX + earthToMesh[7]! * normalY + earthToMesh[8]! * normalZ
  writeTerrainSurface(surface, index, surfaceVertex)
}

/**
 * Grows `minimum` and `maximum` to hold the vertex's flat position, read back from `flat` (a float in a typed array, not
 * a boxed argument).
 *
 * @hot
 */
const growBox = ({ flat, minimum, maximum }: FlatPositions, index: number): void => {
  const flatX = flat[index * 3]!
  const flatY = flat[index * 3 + 1]!
  const flatZ = flat[index * 3 + 2]!

  if (flatX < minimum[0]) minimum[0] = flatX

  if (flatX > maximum[0]) maximum[0] = flatX

  if (flatY < minimum[1]) minimum[1] = flatY

  if (flatY > maximum[1]) maximum[1] = flatY

  if (flatZ < minimum[2]) minimum[2] = flatZ

  if (flatZ > maximum[2]) maximum[2] = flatZ
}
