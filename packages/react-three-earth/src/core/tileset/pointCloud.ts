import {
  BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Points,
  type BufferGeometry,
  type InterleavedBufferAttribute,
  type PointsMaterial,
} from 'three'
import { attribute } from 'three/tsl'
import { PointsNodeMaterial } from 'three/webgpu'

import { pointOutputNode, pointSizeNode, srgbPointOutputNode } from './tilesetNodes.js'

const POINT_POSITION = 'pointPosition'
const POINT_COLOR = 'pointColor'
const pointPosition = attribute(POINT_POSITION, 'vec3')
const pointColor = attribute(POINT_COLOR, 'vec4')
/** The least distance to a ray at which a point is hit, in metres. */
const SMALLEST_RAYCAST_THRESHOLD_METERS = 0.02

type AnyAttribute = BufferAttribute | InterleavedBufferAttribute

const instancedPositions = (source: AnyAttribute): InstancedBufferAttribute => {
  if (source instanceof BufferAttribute && source.array instanceof Float32Array && source.itemSize === 3) return new InstancedBufferAttribute(source.array, 3)

  const positions = new Float32Array(source.count * 3)

  for (let index = 0; index < source.count; index++) {
    positions[index * 3] = source.getX(index)
    positions[index * 3 + 1] = source.getY(index)
    positions[index * 3 + 2] = source.getZ(index)
  }

  return new InstancedBufferAttribute(positions, 3)
}

/** Four bytes per point: WebGPU has no vertex format of three. Linear colours of a glTF keep 16 bits, or shadows band. */
const instancedColors = (source: AnyAttribute, srgb: boolean): InstancedBufferAttribute => {
  const maximum = srgb ? 255 : 65_535
  const colors = srgb ? new Uint8Array(source.count * 4) : new Uint16Array(source.count * 4)

  for (let index = 0; index < source.count; index++) {
    colors[index * 4] = Math.round(source.getX(index) * maximum)
    colors[index * 4 + 1] = Math.round(source.getY(index) * maximum)
    colors[index * 4 + 2] = Math.round(source.getZ(index) * maximum)
    colors[index * 4 + 3] = source.itemSize > 3 ? Math.round(source.getW(index) * maximum) : maximum
  }

  return new InstancedBufferAttribute(colors, 4, true)
}

/** A point cloud drawn as one square per point: WebGPU draws points one pixel wide. Raycasts test the points themselves. */
class PointCloud extends Mesh {
  protected readonly points: Points

  constructor(points: Points, material: PointsNodeMaterial, srgb: boolean) {
    const source: BufferGeometry = points.geometry
    const geometry = new InstancedBufferGeometry()
    const color = source.getAttribute('color') as AnyAttribute | undefined

    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3))
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    geometry.setAttribute(POINT_POSITION, instancedPositions(source.getAttribute('position') as AnyAttribute))
    if (color !== undefined) geometry.setAttribute(POINT_COLOR, instancedColors(color, srgb))

    geometry.instanceCount = source.getAttribute('position').count
    if (source.boundingSphere === null) source.computeBoundingSphere()

    geometry.boundingSphere = source.boundingSphere
    super(geometry, material)
    this.name = points.name
    this.points = new Points(source)
  }

  override raycast(raycaster: Parameters<Points['raycast']>[0], intersects: Parameters<Points['raycast']>[1]): void {
    const { points } = this
    const parameters = raycaster.params.Points as { threshold: number }
    const { threshold } = parameters
    const first = intersects.length
    const { count } = points.geometry.getAttribute('position')

    // About the spacing of points spread over a surface as wide as the cloud, so a ray does not slip between them.
    parameters.threshold = Math.max((2 * (points.geometry.boundingSphere?.radius ?? 0)) / Math.sqrt(Math.max(count, 1)), SMALLEST_RAYCAST_THRESHOLD_METERS)
    points.matrixWorld.copy(this.matrixWorld)
    points.raycast(raycaster, intersects)
    parameters.threshold = threshold
    for (let index = first; index < intersects.length; index++) intersects[index]!.object = this
  }
}

/** Draws `points` as squares: a cloud added inside them, which are then neither drawn nor hit themselves. */
export const createPointCloud = (points: Points): Mesh => {
  const source = points.material as PointsMaterial
  // A `pnts` tile stores display colours (sRGB); a glTF's vertex colours are linear.
  const srgb = 'featureTable' in points
  const material = new PointsNodeMaterial({ sizeAttenuation: false, transparent: source.transparent, opacity: source.opacity, depthWrite: source.depthWrite })

  material.color.copy(source.color)
  material.positionNode = pointPosition
  material.sizeNode = pointSizeNode
  if (points.geometry.hasAttribute('color')) material.colorNode = pointColor

  material.outputNode = srgb ? srgbPointOutputNode : pointOutputNode
  const cloud = new PointCloud(points, material, srgb)

  // What a hit's feature is read from (`tileFeatures.ts`).
  Object.assign(cloud.userData, points.userData)
  // Not hidden: that would hide the cloud inside too.
  points.layers.disableAll()
  points.add(cloud)

  return cloud
}
