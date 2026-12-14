import { Matrix4, Vector3, type Camera, type Object3D } from 'three'
import { cameraFar, cameraNear, Fn, uniform, viewZToLogarithmicDepth, viewZToPerspectiveDepth, viewZToReversedPerspectiveDepth } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import type { ViewMorph } from '../view/ViewMorph.js'

const inverseWorld = new Matrix4()
const cameraWorld = new Vector3()

const WGS84_EQUATORIAL_RADIUS_METERS = 6_378_137
const WGS84_POLAR_RADIUS_METERS = 6_356_752.314245

/**
 * Height of an ECEF position above the WGS84 ellipsoid, metres, on the CPU: along the radius, within a few metres of the
 * geodetic height near the ground and at flight altitudes. Cheap enough for every frame (a camera's height for an effect
 * that fades with it).
 *
 * @example
 * ```ts
 * import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
 * import type { PerspectiveCamera } from 'three'
 *
 * declare const camera: PerspectiveCamera
 *
 * // The camera's world position is ECEF metres in an earth's scene.
 * const heightMeters = getHeightAboveEllipsoidMeters(camera.position)
 * const rainOpacity = Math.min(Math.max(1 - heightMeters / 3000, 0), 1)
 * ```
 */
export const getHeightAboveEllipsoidMeters = (positionMeters: Vector3): number => {
  const radius = positionMeters.length()

  if (radius === 0) return -WGS84_POLAR_RADIUS_METERS

  const x = positionMeters.x / radius
  const y = positionMeters.y / radius
  const z = positionMeters.z / radius
  const equatorial = WGS84_EQUATORIAL_RADIUS_METERS
  const polar = WGS84_POLAR_RADIUS_METERS

  return radius - 1 / Math.sqrt((x * x + y * y) / (equatorial * equatorial) + (z * z) / (polar * polar))
}

/**
 * The east, north and up directions at an ECEF position, on the CPU: up along the WGS84 ellipsoid's normal, east around
 * the polar axis (any horizontal direction at a pole). For effects drawn in the axes around the camera (falling rain,
 * a wind). Writes into the three vectors given.
 *
 * @example
 * ```ts
 * import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
 * import { Vector3, type PerspectiveCamera } from 'three'
 *
 * declare const camera: PerspectiveCamera
 *
 * const east = new Vector3()
 * const north = new Vector3()
 * const up = new Vector3()
 * getEastNorthUpAxes(camera.position, east, north, up)
 * // A wind from the west blows along +east.
 * const windDirection = east.clone().multiplyScalar(5)
 * ```
 */
export const getEastNorthUpAxes = (positionMeters: Vector3, east: Vector3, north: Vector3, up: Vector3): void => {
  const a2 = WGS84_EQUATORIAL_RADIUS_METERS * WGS84_EQUATORIAL_RADIUS_METERS
  const b2 = WGS84_POLAR_RADIUS_METERS * WGS84_POLAR_RADIUS_METERS

  up.set(positionMeters.x / a2, positionMeters.y / a2, positionMeters.z / b2)
  if (up.lengthSq() === 0) up.set(0, 0, 1)

  up.normalize()
  east.set(-up.y, up.x, 0)
  if (east.lengthSq() < 1e-24) east.set(1, 0, 0)

  east.normalize()
  north.crossVectors(up, east)
}

/**
 * The camera's position in an object's local frame, computed in 64-bit on the CPU.
 *
 * @example
 * ```ts
 * import { getLocalCameraPosition } from '@earthkit/globe/nodes'
 * import { Vector3, type Mesh, type PerspectiveCamera } from 'three'
 *
 * declare const mesh: Mesh
 * declare const camera: PerspectiveCamera
 *
 * const cameraInMeshFrame = new Vector3()
 * getLocalCameraPosition(mesh, camera, cameraInMeshFrame)
 * ```
 */
export const getLocalCameraPosition = (object: Object3D, camera: Camera, target = new Vector3()): Vector3 => {
  cameraWorld.setFromMatrixPosition(camera.matrixWorld)

  return target.copy(cameraWorld).applyMatrix4(inverseWorld.copy(object.matrixWorld).invert())
}

/**
 * A TSL `vec3` uniform: the camera's position in the local frame of the object being drawn, computed per
 * object in 64-bit on the CPU. Planet-scale ECEF coordinates (millions of metres) lose about half a metre in
 * a shader's 32-bit floats; this vector is small near the object, so a ray built from it and `positionLocal`
 * (`normalize(positionLocal.sub(cameraPosition))`) is exact anywhere on Earth. One node can be shared by every
 * object using the material.
 *
 * @example
 * ```ts
 * import { createLocalCameraPositionNode, getLocalCameraPosition } from '@earthkit/globe/nodes'
 * import { positionLocal } from 'three/tsl'
 * import type { Mesh, PerspectiveCamera } from 'three'
 *
 * declare const mesh: Mesh
 * declare const camera: PerspectiveCamera
 *
 * const cameraPosition = createLocalCameraPositionNode()
 * const rayDirection = positionLocal.sub(cameraPosition).normalize()
 * // Each frame, before the mesh draws: the uniform holds the camera in the mesh's own frame.
 * getLocalCameraPosition(mesh, camera, cameraPosition.value)
 * ```
 */
export const createLocalCameraPositionNode = (): UniformNode<'vec3', Vector3> => {
  const node = uniform(new Vector3())

  return node.onObjectUpdate(({ object, camera }) => {
    if (object !== null && object !== undefined && camera !== null && camera !== undefined) getLocalCameraPosition(object, camera, node.value)

    return node.value
  }) as UniformNode<'vec3', Vector3>
}

/**
 * The depth-buffer value of a view-space depth (`viewZ`, negative in front of the camera), for a material's
 * `depthNode`, matching how the renderer was created: reversed (`reversedDepthBuffer: true`, recommended
 * with the atmosphere), logarithmic, or standard. Lets a raymarched surface write its true depth, so terrain
 * hides it, it hides terrain, and the atmosphere's aerial perspective hazes it. Writing depth turns off early
 * depth rejection for the draw: keep such meshes tight around what they show. For perspective cameras, which
 * the library uses.
 */
export const depthFromViewZ = Fn(([viewZ]: [Node<'float'>], builder: { renderer: { reversedDepthBuffer?: boolean; logarithmicDepthBuffer?: boolean } }) => {
  const { reversedDepthBuffer = false, logarithmicDepthBuffer = false } = builder.renderer

  if (reversedDepthBuffer) return viewZToReversedPerspectiveDepth(viewZ, cameraNear, cameraFar)

  if (logarithmicDepthBuffer) return viewZToLogarithmicDepth(viewZ, cameraNear, cameraFar)

  return viewZToPerspectiveDepth(viewZ, cameraNear, cameraFar)
}) as unknown as (viewZ: Node<'float'>) => Node<'float'>

/**
 * The light an object emits on the flat map so it keeps its colour there: `color × morph ×
 * view.flatMapLuminance`, as flat terrain does. On the map the atmosphere's sun fades out, so a lit object
 * would turn dark; use this as the material's `emissiveNode` (or add it to yours).
 * @example
 * ```ts
 * import { createFlatMapEmissionNode } from '@earthkit/globe/nodes'
 * import type { Earth } from '@earthkit/globe'
 * import { vec3 } from 'three/tsl'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * declare const earth: Earth
 *
 * const material = new MeshStandardNodeMaterial()
 * material.emissiveNode = createFlatMapEmissionNode(vec3(0.2, 0.4, 0.8), earth.view)
 * ```
 */
export const createFlatMapEmissionNode = (colorNode: Node, view: ViewMorph): Node<'vec3'> => {
  const emission = uniform(0).onRenderUpdate(() => view.morph * view.flatMapLuminance)

  return (colorNode as Node<'vec4'>).rgb.mul(emission) as Node<'vec3'>
}
