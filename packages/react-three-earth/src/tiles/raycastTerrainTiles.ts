import type { Tile } from '3d-tiles-renderer'
import {
  BackSide,
  FrontSide,
  Matrix4,
  Mesh,
  Ray,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Intersection,
  type Material,
  type Object3D,
  type Raycaster,
} from 'three'

import type { EarthTilesRenderer } from './EarthTilesRenderer.js'
import type { FlatMapPlugin } from './FlatMapPlugin.js'

/** What 3DTilesRenderer keeps on a tile that a raycast reads. */
interface RaycastTile {
  engineData?: { scene?: Object3D | null; boundingVolume?: { intersectsRay(ray: Ray): boolean } | null }
  traversal?: { used?: boolean }
}

/** The raycast under way and the nearest hit so far: scratch, so a raycast allocates nothing. */
const cast = {
  raycaster: null as unknown as Raycaster,
  flatMap: null as unknown as FlatMapPlugin,
  tile: null as unknown as Tile,
  distance: Infinity,
  point: new Vector3(),
}
/** The mesh's ray, its axes permuted and sheared so that it runs along z (Woop, Benthin and Wald, 2013). */
const shear = { kx: 0, ky: 1, kz: 2, x: 0, y: 0, z: 1, originX: 0, originY: 0, originZ: 0 }

/** The ray in the tile group's frame, where tiles keep their bounding volumes. */
const groupRay = new Ray()
const localRay = new Ray()
const directionAxes = new Float64Array(3)
const originAxes = new Float64Array(3)
const inverseMatrix = new Matrix4()
const worldSphere = new Sphere()
const point = new Vector3()
const toCenter = new Vector3()
const stockHits: Intersection[] = []

/**
 * The nearest hit of a raycast on the active terrain tiles, as drawn on the globe: its distance, the point written to
 * `target`; Infinity where it meets none. Finds what `raycaster.intersectObject(tiles.group)` finds first, without its
 * objects: three makes one or more per vertex and per hit, which moving cameras paid for on every frame.
 *
 * @hot
 */
export const raycastTerrainTiles = (tiles: EarthTilesRenderer, flatMap: FlatMapPlugin, raycaster: Raycaster, target: Vector3): number => {
  cast.raycaster = raycaster
  cast.flatMap = flatMap
  cast.distance = Infinity
  try {
    if (hasTileRaycast(tiles, flatMap)) raycastGroup(tiles.group)
    else {
      if (flatMap.exaggeration !== 1) groupRay.copy(raycaster.ray).applyMatrix4(inverseMatrix.copy(tiles.group.matrixWorld).invert())

      for (const tile of tiles.activeTiles as Set<Tile>) raycastTile(tile)
    }
  } finally {
    // Scratch that outlives the terrain would keep its whole tile tree.
    cast.raycaster = null as unknown as Raycaster
    cast.flatMap = null as unknown as FlatMapPlugin
    cast.tile = null as unknown as Tile
    stockHits.length = 0
  }

  if (cast.distance !== Infinity) target.copy(cast.point)

  return cast.distance
}

/** Whether a source's plugin meets rays its own way (3DTilesRenderer's `raycastTile` hook). @hot */
const hasTileRaycast = (tiles: EarthTilesRenderer, flatMap: FlatMapPlugin): boolean => {
  const { plugins } = tiles as unknown as { plugins: { raycastTile?: unknown }[] }

  for (let index = 0; index < plugins.length; index++) if (plugins[index] !== flatMap && plugins[index]!.raycastTile !== undefined) return true

  return false
}

/** @hot */
const raycastTile = (tile: Tile): void => {
  const { engineData, traversal } = tile as unknown as RaycastTile

  if (traversal?.used !== true || engineData?.scene == null) return

  // An exaggerated mesh is copied to be tested: only for the tiles the ray crosses. Others have their bounding sphere,
  // tested without the numbers three's own test allocates.
  if (cast.flatMap.exaggeration !== 1 && engineData.boundingVolume?.intersectsRay(groupRay) === false) return

  cast.tile = tile
  raycastObject(engineData.scene)
}

/** @hot */
const raycastObject = (object: Object3D): void => {
  if (object.layers.test(cast.raycaster.layers)) {
    if ((object as Mesh).isMesh) raycastMesh(object as Mesh)
    else raycastStock(object)
  }

  for (let index = 0; index < object.children.length; index++) raycastObject(object.children[index]!)
}

/** @hot */
const raycastMesh = (mesh: Mesh): void => {
  const geometry = cast.flatMap.raycastGeometry(mesh.geometry)
  const { index } = geometry
  const position = geometry.getAttribute('position')

  if (
    mesh.raycast !== Mesh.prototype.raycast ||
    Array.isArray(mesh.material) ||
    index === null ||
    position === undefined ||
    'isInterleavedBufferAttribute' in position ||
    !(position.array instanceof Float32Array) ||
    position.itemSize !== 3
  ) {
    raycastStock(mesh)

    return
  }

  if (!mayHoldNearerHit(geometry, mesh.matrixWorld)) return

  localRay.copy(cast.raycaster.ray).applyMatrix4(inverseMatrix.copy(mesh.matrixWorld).invert())
  shearRay()
  const first = Math.max(0, geometry.drawRange.start)
  const end = Math.min(index.count, geometry.drawRange.start + geometry.drawRange.count)

  intersectTriangles(position.array, index.array, first, end, mesh.material, mesh.matrixWorld)
}

/**
 * An object the triangle test does not read (points, a mesh of several materials or with a raycast of its own): the stock
 * raycast, against the heights as drawn when they are exaggerated.
 */
const raycastStock = (object: Object3D): void => {
  // `raycastTile` goes through the whole subtree, which `raycastObject` visits already: only a mesh needs its heights.
  if (!(object as Mesh).isMesh || !cast.flatMap.raycastTile(cast.tile, object, cast.raycaster, stockHits)) {
    object.raycast(cast.raycaster, stockHits)
  }

  keepStockHits()
}

const raycastGroup = (group: Object3D): void => {
  cast.raycaster.intersectObject(group, true, stockHits)
  keepStockHits()
}

const keepStockHits = (): void => {
  for (let index = 0; index < stockHits.length; index++) {
    const hit = stockHits[index]!

    if (hit.distance >= cast.distance) continue

    cast.distance = hit.distance
    cast.point.copy(hit.point)
  }

  stockHits.length = 0
}

/**
 * Whether the ray meets the mesh's bounding sphere, within its range and before the nearest hit so far.
 *
 * @hot
 */
const mayHoldNearerHit = (geometry: BufferGeometry, matrixWorld: Matrix4): boolean => {
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  worldSphere.copy(geometry.boundingSphere!).applyMatrix4(matrixWorld)
  const { ray, near, far } = cast.raycaster
  const { radius } = worldSphere

  toCenter.subVectors(worldSphere.center, ray.origin)
  const along = toCenter.dot(ray.direction)

  if (along + radius < near || along - radius > Math.min(far, cast.distance)) return false

  return toCenter.lengthSq() - along * along <= radius * radius
}

/** Fills `shear` from `localRay`. @hot */
const shearRay = (): void => {
  const { origin, direction } = localRay

  directionAxes[0] = direction.x
  directionAxes[1] = direction.y
  directionAxes[2] = direction.z
  originAxes[0] = origin.x
  originAxes[1] = origin.y
  originAxes[2] = origin.z
  const absoluteX = Math.abs(direction.x)
  const absoluteY = Math.abs(direction.y)
  const absoluteZ = Math.abs(direction.z)
  const kz = absoluteX >= absoluteY && absoluteX >= absoluteZ ? 0 : absoluteY >= absoluteZ ? 1 : 2
  const along = directionAxes[kz]!
  // Swapped for a ray that runs down its axis, so triangles keep their winding.
  const kx = (kz + (along >= 0 ? 1 : 2)) % 3
  const ky = (kz + (along >= 0 ? 2 : 1)) % 3

  shear.kx = kx
  shear.ky = ky
  shear.kz = kz
  shear.x = directionAxes[kx]! / along
  shear.y = directionAxes[ky]! / along
  shear.z = 1 / along
  shear.originX = originAxes[kx]!
  shear.originY = originAxes[ky]!
  shear.originZ = originAxes[kz]!
}

/**
 * Tests every triangle as three's `Ray.intersectTriangle` does (watertight: a ray never slips between two that share an
 * edge), and keeps a hit nearer than the one so far.
 *
 * @hot
 */
// oxlint-disable-next-line max-params -- an options object would be allocated for every mesh a ray crosses
const intersectTriangles = (
  positions: Float32Array,
  indices: ArrayLike<number>,
  first: number,
  end: number,
  material: Material,
  matrixWorld: Matrix4,
): void => {
  const { kx, ky, kz, x: shearX, y: shearY, z: shearZ, originX, originY, originZ } = shear
  const keepsFront = material.side !== BackSide
  const keepsBack = material.side !== FrontSide

  for (let triangle = first; triangle + 2 < end; triangle += 3) {
    const offsetA = indices[triangle]! * 3
    const offsetB = indices[triangle + 1]! * 3
    const offsetC = indices[triangle + 2]! * 3
    const az = positions[offsetA + kz]! - originZ
    const bz = positions[offsetB + kz]! - originZ
    const cz = positions[offsetC + kz]! - originZ
    const ax = positions[offsetA + kx]! - originX - shearX * az
    const ay = positions[offsetA + ky]! - originY - shearY * az
    const bx = positions[offsetB + kx]! - originX - shearX * bz
    const by = positions[offsetB + ky]! - originY - shearY * bz
    const cx = positions[offsetC + kx]! - originX - shearX * cz
    const cy = positions[offsetC + ky]! - originY - shearY * cz
    const weightA = cx * by - cy * bx
    const weightB = ax * cy - ay * cx
    const weightC = bx * ay - by * ax
    const isFront = keepsFront && weightA >= 0 && weightB >= 0 && weightC >= 0
    const isBack = keepsBack && weightA <= 0 && weightB <= 0 && weightC <= 0

    if (!isFront && !isBack) continue

    const determinant = weightA + weightB + weightC

    if (determinant === 0) continue

    const distance = (shearZ * (weightA * az + weightB * bz + weightC * cz)) / determinant

    if (distance >= 0) keepHit(distance, matrixWorld)
  }
}

/** Keeps the point this far along `localRay` when it lies in the raycaster's range, before the nearest hit so far. @hot */
const keepHit = (localDistance: number, matrixWorld: Matrix4): void => {
  localRay.at(localDistance, point).applyMatrix4(matrixWorld)
  const { ray, near, far } = cast.raycaster
  const distance = ray.origin.distanceTo(point)

  if (distance < near || distance > far || distance >= cast.distance) return

  cast.distance = distance
  cast.point.copy(point)
}
