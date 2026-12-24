// The flat-map attributes of a terrain mesh, computed on the CPU in double precision when it loads (`FlatMapPlugin`).
import { InterleavedBuffer, InterleavedBufferAttribute, Matrix3, Mesh, type BufferAttribute, type BufferGeometry, type Matrix4, type Object3D } from 'three'

import { earthCenteredToSurface, type GeodeticSurfacePosition } from '../core/geodesy.js'
import {
  latitudeToMercatorY,
  longitudeToMercatorX,
  mercatorScaleFactor,
  unwrapLongitude,
  WEB_MERCATOR_MAX_LATITUDE_RADIANS,
  WEB_MERCATOR_RADIUS_METERS,
} from '../view/webMercator.js'
import { TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SURFACE_ATTRIBUTE } from './terrainSurface.js'

/** Name of the vertex attribute holding each vertex's flat-map position, relative to the mesh's flat centre. */
export const FLAT_POSITION_ATTRIBUTE = 'positionFlat'
/**
 * Name of the vertex attribute holding each vertex's height as a vector in the mesh's frame: from the ellipsoid
 * straight up to the vertex (the ellipsoid normal times the height). Exaggeration adds it again, scaled.
 */
export const HEIGHT_OFFSET_ATTRIBUTE = 'heightOffset'

/** Floats per vertex in the buffer the three attributes share: WebGPU draws with 8 vertex buffers at most. */
const STRIDE = 9
const HEIGHT_OFFSET = 3
const SURFACE_OFFSET = 6
/** Under it the map's latitude limit does not apply. */
const MAXIMUM_LATITUDE_SINE = Math.sin(WEB_MERCATOR_MAX_LATITUDE_RADIANS)

/**
 * Writes `positionFlat`: each vertex in Web Mercator metres (height scaled by the local scale factor),
 * relative to the centre of the mesh's flat bounding box, and `heightOffset`: each vertex's height along the
 * ellipsoid normal, in the mesh's frame, and `terrainSurface` (see `TERRAIN_SURFACE_ATTRIBUTE`): each vertex's
 * elevation and its normal in east-north-up. The three share one interleaved buffer. Returns the flat centre.
 *
 * @internal
 */
export const computeFlatPositions = (geometry: BufferGeometry, meshToEarth: Matrix4, referenceLongitude: number | null): [number, number, number] => {
  const position = geometry.getAttribute('position')
  const count = position.count

  if (flatScratch.length < count * 3) flatScratch = new Float64Array(count * 3)

  const flat: FlatPositions = {
    position,
    normal: geometry.getAttribute('normal'),
    trueElevation: geometry.getAttribute(TERRAIN_ELEVATION_ATTRIBUTE),
    meshToEarth: meshToEarth.elements,
    // Directions from the tile set's frame back into the mesh's (the inverse of its linear part).
    earthToMesh: new Matrix3().setFromMatrix4(meshToEarth).invert().elements,
    reference: referenceLongitude,
    flat: flatScratch,
    vertices: new Float32Array(count * STRIDE),
    minimum: [Infinity, Infinity, Infinity],
    maximum: [-Infinity, -Infinity, -Infinity],
  }

  for (let index = 0; index < count; index++) writeFlatVertex(flat, index)

  const { minimum, maximum, vertices } = flat
  const center: [number, number, number] =
    count === 0 ? [0, 0, 0] : [(minimum[0] + maximum[0]) / 2, (minimum[1] + maximum[1]) / 2, (minimum[2] + maximum[2]) / 2]

  for (let index = 0; index < count; index++) {
    vertices[index * STRIDE] = flat.flat[index * 3]! - center[0]
    vertices[index * STRIDE + 1] = flat.flat[index * 3 + 1]! - center[1]
    vertices[index * STRIDE + 2] = flat.flat[index * 3 + 2]! - center[2]
  }

  writeInterleaved(geometry, vertices)

  return center
}

/** Writes into the buffer that is there when the size matches (terrain edits recompute it), so its GPU buffer stays. */
const writeInterleaved = (geometry: BufferGeometry, vertices: Float32Array): void => {
  const existing = geometry.getAttribute(FLAT_POSITION_ATTRIBUTE) as BufferAttribute | InterleavedBufferAttribute | undefined

  if (existing instanceof InterleavedBufferAttribute && existing.data.array.length === vertices.length) {
    existing.data.array.set(vertices)
    existing.data.needsUpdate = true

    return
  }

  const buffer = new InterleavedBuffer(vertices, STRIDE)

  geometry.setAttribute(FLAT_POSITION_ATTRIBUTE, new InterleavedBufferAttribute(buffer, 3, 0))
  geometry.setAttribute(HEIGHT_OFFSET_ATTRIBUTE, new InterleavedBufferAttribute(buffer, 3, HEIGHT_OFFSET))
  geometry.setAttribute(TERRAIN_SURFACE_ATTRIBUTE, new InterleavedBufferAttribute(buffer, 3, SURFACE_OFFSET))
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
  /** Web Mercator metres, double precision, three per vertex. */
  flat: Float64Array
  /** The attributes' interleaved buffer, `STRIDE` floats per vertex. */
  vertices: Float32Array
  /** The flat positions' box. */
  minimum: [number, number, number]
  maximum: [number, number, number]
}

/** Reused from tile to tile, grown to the largest. */
let flatScratch = new Float64Array(0)

/** The vertex being written: its earth-centred position, and that on the ellipsoid. */
const vertexEarth = { x: 0, y: 0, z: 0 }
const surface: GeodeticSurfacePosition = {
  longitude: 0,
  latitude: 0,
  heightMeters: 0,
  sinLongitude: 0,
  cosLongitude: 1,
  sinLatitude: 0,
  cosLatitude: 1,
}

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

  vertexEarth.x = elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!
  vertexEarth.y = elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!
  vertexEarth.z = elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!
  earthCenteredToSurface(vertexEarth, surface)
  writeHeightOffset(flat, index)
  writeFlatSurface(flat, index)
  flat.reference ??= surface.longitude
  flat.flat[index * 3] = longitudeToMercatorX(unwrapLongitude(surface.longitude, flat.reference))

  if (Math.abs(surface.sinLatitude) < MAXIMUM_LATITUDE_SINE) {
    // `latitudeToMercatorY` and `mercatorScaleFactor`, from the sine and cosine at hand.
    flat.flat[index * 3 + 1] = WEB_MERCATOR_RADIUS_METERS * Math.atanh(surface.sinLatitude)
    flat.flat[index * 3 + 2] = surface.heightMeters / surface.cosLatitude
  } else {
    flat.flat[index * 3 + 1] = latitudeToMercatorY(surface.latitude)
    flat.flat[index * 3 + 2] = surface.heightMeters * mercatorScaleFactor(surface.latitude)
  }

  growBox(flat, index)
}

/**
 * The vertex's height along the ellipsoid normal (`surface`), in the mesh's frame.
 *
 * @hot
 */
const writeHeightOffset = ({ earthToMesh, vertices }: FlatPositions, index: number): void => {
  const { sinLongitude, cosLongitude, sinLatitude, cosLatitude, heightMeters } = surface
  const upX = cosLatitude * cosLongitude * heightMeters
  const upY = cosLatitude * sinLongitude * heightMeters
  const upZ = sinLatitude * heightMeters
  const at = index * STRIDE + HEIGHT_OFFSET

  vertices[at] = earthToMesh[0]! * upX + earthToMesh[3]! * upY + earthToMesh[6]! * upZ
  vertices[at + 1] = earthToMesh[1]! * upX + earthToMesh[4]! * upY + earthToMesh[7]! * upZ
  vertices[at + 2] = earthToMesh[2]! * upX + earthToMesh[5]! * upY + earthToMesh[8]! * upZ
}

/**
 * The vertex's `terrainSurface`: its true elevation, and its normal on the east and north axes there (0 for flat ground
 * or without normals). The normal goes into the tile set's frame by the transpose of `earthToMesh` (the normal matrix).
 *
 * @hot
 */
const writeFlatSurface = ({ normal, trueElevation, earthToMesh, vertices }: FlatPositions, index: number): void => {
  const at = index * STRIDE + SURFACE_OFFSET

  vertices[at] = trueElevation === undefined ? surface.heightMeters : trueElevation.getX(index)
  if (normal === undefined) return

  const meshX = normal.getX(index)
  const meshY = normal.getY(index)
  const meshZ = normal.getZ(index)
  const normalX = earthToMesh[0]! * meshX + earthToMesh[1]! * meshY + earthToMesh[2]! * meshZ
  const normalY = earthToMesh[3]! * meshX + earthToMesh[4]! * meshY + earthToMesh[5]! * meshZ
  const normalZ = earthToMesh[6]! * meshX + earthToMesh[7]! * meshY + earthToMesh[8]! * meshZ
  const length = Math.sqrt(normalX * normalX + normalY * normalY + normalZ * normalZ)

  if (length === 0) return

  const { sinLongitude, cosLongitude, sinLatitude, cosLatitude } = surface

  // East (-sin λ, cos λ, 0), north (-sin φ cos λ, -sin φ sin λ, cos φ).
  vertices[at + 1] = (cosLongitude * normalY - sinLongitude * normalX) / length
  vertices[at + 2] = (cosLatitude * normalZ - sinLatitude * (cosLongitude * normalX + sinLongitude * normalY)) / length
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

const FLAT_ATTRIBUTES = [FLAT_POSITION_ATTRIBUTE, HEIGHT_OFFSET_ATTRIBUTE, TERRAIN_SURFACE_ATTRIBUTE]

/**
 * Takes the attributes `computeFlatPositions` wrote off a tile's meshes while the tile is split: its pieces get their own as
 * they load, and cutting these up too would double the work. Returns what puts them back.
 *
 * @internal
 */
export const setFlatAttributesAside = (scene: Object3D): (() => void) => {
  const aside: { geometry: BufferGeometry; name: string; attribute: ReturnType<BufferGeometry['getAttribute']> }[] = []

  scene.traverse(object => {
    if (!(object instanceof Mesh)) return

    const geometry = object.geometry as BufferGeometry

    for (const name of FLAT_ATTRIBUTES) {
      if (!geometry.hasAttribute(name)) continue

      aside.push({ geometry, name, attribute: geometry.getAttribute(name) })
      geometry.deleteAttribute(name)
    }
  })

  return () => {
    for (const { geometry, name, attribute } of aside) geometry.setAttribute(name, attribute)
  }
}
