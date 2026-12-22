import { Matrix3, Mesh, Sphere, Vector3, type Box3, type BufferGeometry, type Frustum, type FrustumArray, type Material } from 'three'

const center = new Vector3()
const halfSize = new Vector3()
const rotation = new Matrix3()
const normal = new Vector3()
const sphere = new Sphere()

/**
 * A mesh culled by its box as it stands, not by the sphere around it: a tile of buildings is wide and flat, so from
 * near the ground its sphere meets views the tile is not in. `box` is in the mesh's frame.
 *
 * @internal
 */
export class TileMesh<Surface extends Material = Material> extends Mesh<BufferGeometry, Surface> {
  constructor(
    geometry: BufferGeometry,
    material: Surface,
    protected readonly box: Box3,
  ) {
    super(geometry, material)
  }

  /** @hot */
  override intersectsFrustum(frustum: Frustum | FrustumArray): boolean {
    // Several views at once: the sphere is enough.
    if (!('planes' in frustum)) return frustum.intersectsSphere(this.box.getBoundingSphere(sphere).applyMatrix4(this.matrixWorld))

    this.box.getCenter(center).applyMatrix4(this.matrixWorld)
    this.box.getSize(halfSize).multiplyScalar(0.5)
    // Its transpose turns a plane's normal into the box's frame.
    rotation.setFromMatrix4(this.matrixWorld).transpose()
    for (const plane of frustum.planes) {
      normal.copy(plane.normal).applyMatrix3(rotation)
      const reach = Math.abs(normal.x) * halfSize.x + Math.abs(normal.y) * halfSize.y + Math.abs(normal.z) * halfSize.z

      if (plane.distanceToPoint(center) < -reach) return false
    }

    return true
  }
}
