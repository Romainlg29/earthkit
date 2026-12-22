import { TERRAIN_SURFACE_ATTRIBUTE } from '@earthkit/globe/nodes'
import { Frustum, Matrix4, Sphere, Vector3, type BufferAttribute, type InstancedMesh, type InterleavedBufferAttribute, type Mesh, type Object3D } from 'three'

import { toGeodetic, type PlacementResult } from './placementTask.js'

// What a scatter measures of the meshes it places on (terrain tiles, a surface's meshes) and copies of them for a request.

/**
 * The visible meshes under a surface into `meshes`, leaving out instanced ones, the scatter's own (`own`) and terrain
 * tiles (which a surface holding the earth would reach: they are scattered on as terrain, without a surface).
 * @internal
 */
export const collectSurfaceMeshes = (surface: Object3D, own: Object3D, meshes: Mesh[]): void => {
  meshes.length = 0
  const walk = (object: Object3D): void => {
    if (!object.visible || object === own) return

    const mesh = object as Mesh
    const geometry = mesh.isMesh ? mesh.geometry : undefined

    if (
      geometry !== undefined &&
      (mesh as Partial<InstancedMesh>).isInstancedMesh !== true &&
      (geometry.getAttribute('position')?.count ?? 0) >= 3 &&
      !geometry.hasAttribute(TERRAIN_SURFACE_ATTRIBUTE)
    ) {
      meshes.push(mesh)
    }

    for (const child of object.children) walk(child)
  }

  walk(surface)
}

/**
 * Whether a matrix's 16 elements are those kept.
 * @internal
 */
export const sameElements = (first: readonly number[], second: ArrayLike<number>): boolean => {
  for (let index = 0; index < 16; index++) if (first[index] !== second[index]) return false

  return true
}

/**
 * A mesh's bounding sphere in the world, into `target`.
 * @internal
 */
export const surfaceSphere = (mesh: Mesh, target: Sphere): Sphere => {
  const geometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  return target.copy(geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld)
}

/**
 * Distance from a point to a sphere, in metres (0 inside it); keeps its farthest point in `measured`.
 * @internal
 */
export const distanceToSphere = (target: Sphere, point: Vector3): number => {
  const centre = target.center.distanceTo(point)

  measured.farthestMeters = centre + target.radius

  return Math.max(0, centre - target.radius)
}

/**
 * A mesh's region, radians (west, south, east, north, lowest, highest height): about its bounding sphere.
 * @internal
 */
export const surfaceRegion = (mesh: Mesh): number[] => {
  const geometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  mesh.updateWorldMatrix(true, false)
  const bounds = geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld)
  const [longitude, latitude] = toGeodetic(bounds.center.x, bounds.center.y, bounds.center.z, [0, 0])
  // Over the smallest radius of curvature (the meridian's at the equator), so the region never falls short.
  const angle = bounds.radius / MERIDIAN_RADIUS_METERS + 1e-9
  const south = Math.max(-Math.PI / 2, latitude! - angle)
  const north = Math.min(Math.PI / 2, latitude! + angle)
  const cosine = Math.cos(Math.max(Math.abs(south), Math.abs(north)))
  const halfWidth = cosine * Math.PI < angle ? Math.PI : angle / cosine

  return [longitude! - halfWidth, south, longitude! + halfWidth, north, 0, 0]
}

/**
 * The first mesh of a tile's scene, or null.
 * @internal
 */
export const findMesh = (scene: Object3D): Mesh | null => {
  if ((scene as Mesh).isMesh) return scene as Mesh

  for (const child of scene.children) {
    const mesh = findMesh(child)

    if (mesh !== null) return mesh
  }

  return null
}

/**
 * The version of a mesh's positions: it goes up when terrain edits move them in place.
 * @internal
 * @hot
 */
export const groundVersion = (mesh: Mesh): number => {
  const position = mesh.geometry.getAttribute('position') as BufferAttribute | InterleavedBufferAttribute

  return (position as InterleavedBufferAttribute).isInterleavedBufferAttribute
    ? (position as InterleavedBufferAttribute).data.version
    : (position as BufferAttribute).version
}

interface WorldSphere {
  readonly sphere: Sphere
  /** `groundVersion` of the mesh it bounds. */
  readonly version: number
}

const worldSpheres = new WeakMap<Mesh, WorldSphere>()

const worldSphereOf = (mesh: Mesh): WorldSphere => {
  const known = worldSpheres.get(mesh)
  const version = groundVersion(mesh)

  if (known?.version === version) return known

  const geometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  mesh.updateWorldMatrix(true, false)
  const measuredSphere = { sphere: geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld), version }

  worldSpheres.set(mesh, measuredSphere)

  return measuredSphere
}

/**
 * Distance from a point to a terrain mesh's bounding sphere, in metres; 0 inside it. The sphere bounds the mesh as
 * loaded; exaggeration lifts the ground by up to the tile's highest point (`maximumHeightMeters`) times its excess.
 * @internal
 */
export const distanceToMesh = (mesh: Mesh, point: Vector3, maximumHeightMeters: number, exaggeration: number): number => {
  const { sphere } = worldSphereOf(mesh)
  const lift = Math.abs(exaggeration - 1) * Math.max(0, maximumHeightMeters)
  const centre = sphere.center.distanceTo(point)

  measured.farthestMeters = centre + sphere.radius + lift

  return Math.max(0, centre - sphere.radius - lift)
}

/**
 * A copy of a vertex attribute's values as plain floats (unpacking normalised or interleaved ones), or null without it.
 * @internal
 */
export const copyAttribute = (values: BufferAttribute | InterleavedBufferAttribute | undefined): Float32Array | null => {
  if (values === undefined) return null

  if (!(values as InterleavedBufferAttribute).isInterleavedBufferAttribute && !values.normalized && values.array instanceof Float32Array) {
    return values.array.slice()
  }

  const copy = new Float32Array(values.count * values.itemSize)

  for (let index = 0; index < values.count; index++) {
    for (let component = 0; component < values.itemSize; component++) copy[index * values.itemSize + component] = values.getComponent(index, component)
  }

  return copy
}

/**
 * The indices 0 to `count` − 1, for a mesh without an index.
 * @internal
 */
export const sequence = (count: number): Uint32Array => {
  return Uint32Array.from({ length: count }, (_value, index) => index)
}

/**
 * Copies of a density map's numbers, which a request transfers (the tile is asked again if the worker fails).
 * @internal
 */
export const copyGrids = (grids: Record<string, Float32Array> | null): Record<string, Float32Array> | null => {
  return grids === null ? null : Object.fromEntries(Object.entries(grids).map(([name, grid]) => [name, grid.slice()]))
}

/**
 * A placement with no objects, for a mesh that holds none or a request that failed.
 * @internal
 */
export const emptyResult = (exaggeration: number): PlacementResult => {
  return {
    id: -1,
    matrices: new Float32Array(0),
    instances: new Float32Array(0),
    lifts: new Float32Array(0),
    ranks: new Float32Array(0),
    grounds: new Float32Array(0),
    groundOffsets: new Float32Array(0),
    candidates: 0,
    maximumScale: 1,
    maximumHeightOffsetMeters: 0,
    variantCounts: new Uint32Array(0),
    attributes: new Float32Array(0),
    exaggeration,
  }
}

/** The farthest point of the sphere last measured (`distanceToMesh`, `distanceToSphere`) from the camera, in metres. */
export const measured = { farthestMeters: 0 }

/** The ellipsoid's smallest radius of curvature, b² / a: the meridian's at the equator. */
const MERIDIAN_RADIUS_METERS = 6_335_439

/** Scratch for a frame: the camera's position. */
export const cameraPosition = new Vector3()
/** Scratch for a frame: the sphere last measured. */
export const sphere = new Sphere()
/** Scratch for a frame: the camera's frustum. */
export const frustum = new Frustum()
/** Scratch for a frame: the camera's view projection. */
export const projection = new Matrix4()
/** Scratch for a frame: the camera's inverse world matrix. */
export const cameraInverse = new Matrix4()
/** Scratch for a frame: the inverse of the scatter group's world matrix. */
export const groupInverse = new Matrix4()
/** Scratch for a frame: a tile's model-view matrix. */
export const modelView = new Matrix4()
