// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
import { GeometryClipper, type SplitCallback } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import { Mesh, Triangle, Vector3, type BufferGeometry, type Matrix4 } from 'three'

import { canClip, finishClip, isPlain, keptAttributes, startClip } from './clippedVertices.js'
import { clipTriangles, writeCallbackValues } from './clipTriangles.js'

/** A split along a plane: a vertex's value is its distance from `center` along `direction`, in world space. */
interface SplitPlane {
  direction: Vector3
  center: Vector3
}

/** Each vertex's split values, one row of `vertexCount` per split operation, and the world matrix they were taken in. */
interface SplitValues {
  values: Float64Array
  matrixWorld: Matrix4
}

const scratchPosition = new Vector3()

/** The attributes upstream's split keeps: all but the overlays' layer UVs, which each child gets anew. */
export const keepsSplitAttribute = (name: string): boolean => !/^layer_uv_\d+/.test(name)

/**
 * 3DTilesRenderer's `GeometryClipper`, as `ImageOverlayPlugin` uses it to split a tile for its imagery, several times faster
 * and with the same output: each vertex's split values are taken once per geometry for all four children, a triangle wholly
 * on one side of every split is copied or dropped whole, and only the triangles a split crosses are cut, as upstream cuts
 * them. Measured in `docs/spike/SPIKE.md` (tile splitting).
 *
 * @internal
 */
export class TileSplitClipper extends GeometryClipper {
  /** Per split operation: its plane, or null for a callback given to `addSplitOperation`. */
  protected readonly planes: Array<SplitPlane | null> = []
  /** Split values by geometry: the source geometry is the same for every permutation. */
  protected readonly splitValues = new Map<BufferGeometry, SplitValues>()

  /** A split along a plane through `center` across `direction`: upstream's `ImageOverlayPlugin` split, evaluated without calls. */
  addSplitPlane(direction: Vector3, center: Vector3): void {
    const plane = { direction: direction.clone(), center: center.clone() }

    this.addSplitOperation((...[geometry, i0, i1, i2, barycoord, matrixWorld]: Parameters<SplitCallback>) => {
      Triangle.getInterpolatedAttribute(geometry.attributes.position!, i0, i1, i2, barycoord, scratchPosition)

      return scratchPosition.applyMatrix4(matrixWorld).sub(plane.center).dot(plane.direction)
    })
    this.planes[this.planes.length - 1] = plane
  }

  override addSplitOperation(...parameters: Parameters<GeometryClipper['addSplitOperation']>): void {
    this.splitValues.clear()
    super.addSplitOperation(...parameters)
    this.planes.push(null)
  }

  override clearSplitOperations(): void {
    this.splitValues.clear()
    this.planes.length = 0
    super.clearSplitOperations()
  }

  /** The clipped mesh: only its geometry is new, its material is the source's (`clipObject` keeps only the geometry). */
  override clip(mesh: Mesh, range: { start: number; count: number } | null = null): Mesh {
    const geometry = mesh.geometry
    const names = keptAttributes(this.attributeList, geometry)

    if (range !== null || !canClip(geometry, names)) return super.clip(mesh, range)

    const result = new Mesh(this.clipGeometry(mesh, names), mesh.material)

    result.position.copy(mesh.position)
    result.quaternion.copy(mesh.quaternion)
    result.scale.copy(mesh.scale)

    return result
  }

  /** Each vertex's value under each split operation, the same numbers upstream's callbacks give a triangle's corner. */
  protected splitValuesOf(mesh: Mesh): Float64Array {
    const geometry = mesh.geometry
    const cached = this.splitValues.get(geometry)

    if (cached?.matrixWorld.equals(mesh.matrixWorld) === true) return cached.values

    const { splitOperations, planes } = this
    const vertexCount = geometry.attributes.position!.count
    const values = new Float64Array(splitOperations.length * vertexCount)

    for (let operation = 0; operation < splitOperations.length; operation++) {
      const plane = planes[operation]!
      const row = operation * vertexCount

      if (plane !== null && this.writePlaneValues(values, row, mesh, plane)) continue

      writeCallbackValues(values, row, mesh, splitOperations[operation]!.callback)
    }

    this.splitValues.set(geometry, { values, matrixWorld: mesh.matrixWorld.clone() })

    return values
  }

  /**
   * `addSplitPlane`'s callback for every vertex, its arithmetic in its order (`getInterpolatedAttribute`, `applyMatrix4`,
   * `sub`, `dot`); false when the positions are not a plain array.
   */
  protected writePlaneValues(target: Float64Array, row: number, mesh: Mesh, { direction, center }: SplitPlane): boolean {
    const position = mesh.geometry.attributes.position!

    if (!isPlain(position) || position.itemSize !== 3) return false

    const positions = position.array
    const elements = mesh.matrixWorld.elements

    for (let vertex = 0; vertex < position.count; vertex++) {
      // `+ 0` as upstream's interpolation from 0 does: -0 becomes 0.
      const x = positions[vertex * 3]! + 0
      const y = positions[vertex * 3 + 1]! + 0
      const z = positions[vertex * 3 + 2]! + 0
      const w = 1 / (elements[3]! * x + elements[7]! * y + elements[11]! * z + elements[15]!)
      const worldX = (elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!) * w - center.x
      const worldY = (elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!) * w - center.y
      const worldZ = (elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]!) * w - center.z

      target[row + vertex] = worldX * direction.x + worldY * direction.y + worldZ * direction.z
    }

    return true
  }

  protected clipGeometry(mesh: Mesh, names: string[]): BufferGeometry {
    const index = mesh.geometry.index
    const cornerCount = index === null ? mesh.geometry.attributes.position!.count : index.count
    const state = startClip(mesh, this.splitValuesOf(mesh), names, cornerCount)

    clipTriangles(this, state, 0, cornerCount)

    return finishClip(names, state)
  }
}
