// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
import { GeometryClipper, type ClipTriangle, type SplitCallback } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import { Mesh, Triangle, Vector3, type BufferGeometry, type Matrix4 } from 'three'

import { addPieceCorner, addSourceCorner, finishClip, isPlain, startClip, type ClipState } from './clippedVertices.js'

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

/** A triangle's fate under the split operations, decided from its corners' values alone. */
const KEPT = 0
const DROPPED = 1
const CROSSING = 2

/** Split values (metres, in `ImageOverlayPlugin`'s splits) farther than this from 0 keep their sign in every piece of a triangle. */
const ROUNDING_MARGIN = 1e-3

/** The barycentric coordinates of a triangle's first corner: a split callback given them reads that vertex alone. */
const FIRST_CORNER = new Vector3(1, 0, 0)
const scratchPosition = new Vector3()
/** Upstream's names for a triangle's corners. */
const CORNERS = ['a', 'b', 'c'] as const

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
    const names = this.keptAttributes(geometry)

    if (range !== null || !this.canClip(geometry, names)) return super.clip(mesh, range)

    const result = new Mesh(this.clipGeometry(mesh, names), mesh.material)

    result.position.copy(mesh.position)
    result.quaternion.copy(mesh.quaternion)
    result.scale.copy(mesh.scale)

    return result
  }

  /** The attributes upstream copies into the pieces, in its order. */
  protected keptAttributes(geometry: BufferGeometry): string[] {
    const { attributeList } = this
    const names: string[] = []

    for (const name in geometry.attributes) {
      if (typeof attributeList === 'function' && !attributeList(name)) continue

      if (Array.isArray(attributeList) && !attributeList.includes(name)) continue

      names.push(name)
    }

    return names
  }

  /** Whether this clipper reproduces upstream on the geometry; otherwise upstream clips it. */
  protected canClip(geometry: BufferGeometry, names: string[]): boolean {
    const { index } = geometry
    const count = index === null ? geometry.attributes.position!.count : index.count

    if (!names.includes('position') || count % 3 !== 0) return false

    if (index !== null && (index.normalized || index.itemSize !== 1)) return false

    return names.every(name => {
      const { itemSize } = geometry.getAttribute(name)

      return itemSize >= 1 && itemSize <= 4
    })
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

      const { callback } = splitOperations[operation]!

      for (let vertex = 0; vertex < vertexCount; vertex++) values[row + vertex] = callback(geometry, vertex, vertex, vertex, FIRST_CORNER, mesh.matrixWorld)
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

  /**
   * Whether the triangle is kept whole, dropped, or crossed by a split, as upstream's operations would find in turn. A
   * triangle a split crosses is still dropped when a later split leaves all of it on the far side, by more than rounding.
   */
  protected classify(state: ClipState, i0: number, i1: number, i2: number): number {
    const { splitOperations } = this
    const { values, vertexCount } = state
    let fate = KEPT

    for (let operation = 0; operation < splitOperations.length; operation++) {
      const row = operation * vertexCount
      const v0 = values[row + i0]!
      const v1 = values[row + i1]!
      const v2 = values[row + i2]!
      let positive: boolean

      if (v0 > 0 && v1 > 0 && v2 > 0) positive = true
      else if (v0 < 0 && v1 < 0 && v2 < 0) positive = false
      else {
        fate = CROSSING
        continue
      }

      if (positive === splitOperations[operation]!.keepPositive) continue

      // Its pieces are on this side too: upstream's own interpolation of them errs by far less than the margin.
      if (fate === KEPT || Math.min(Math.abs(v0), Math.abs(v1), Math.abs(v2)) > ROUNDING_MARGIN) return DROPPED
    }

    return fate
  }

  protected clipGeometry(mesh: Mesh, names: string[]): BufferGeometry {
    const index = mesh.geometry.index
    const cornerCount = index === null ? mesh.geometry.attributes.position!.count : index.count
    const state = startClip(mesh, this.splitValuesOf(mesh), names, cornerCount)
    const corners = index === null ? null : index.array

    for (let corner = 0; corner < cornerCount; corner += 3) {
      const i0 = corners === null ? corner : (corners[corner] as number)
      const i1 = corners === null ? corner + 1 : (corners[corner + 1] as number)
      const i2 = corners === null ? corner + 2 : (corners[corner + 2] as number)
      const fate = this.classify(state, i0, i1, i2)

      if (fate === KEPT) {
        addSourceCorner(i0, state)
        addSourceCorner(i1, state)
        addSourceCorner(i2, state)
      } else if (fate === CROSSING) {
        this.clipCrossingTriangle(state, i0, i1, i2)
      }
    }

    return finishClip(names, state)
  }

  /**
   * A piece's corner under a split operation, as upstream's callback gives it: on a source vertex, the callback reads that
   * vertex alone (its other weights are 0), so the value taken once per vertex is the same number.
   */
  protected cornerValue(state: ClipState, operation: number, triangle: ClipTriangle, corner: Vector3): number {
    const { indices } = triangle
    const row = operation * state.vertexCount

    if (corner.x === 1 && corner.y === 0 && corner.z === 0) return state.values[row + indices.a]!

    if (corner.x === 0 && corner.y === 1 && corner.z === 0) return state.values[row + indices.b]!

    if (corner.x === 0 && corner.y === 0 && corner.z === 1) return state.values[row + indices.c]!

    return this.splitOperations[operation]!.callback(state.mesh.geometry, indices.a, indices.b, indices.c, corner, state.mesh.matrixWorld)
  }

  /** Upstream's `getClippedData` for one triangle: the pieces of it that each split keeps, deduplicated as upstream does. */
  protected clipCrossingTriangle(state: ClipState, i0: number, i1: number, i2: number): void {
    const { trianglePool, splitOperations } = this
    let triangles: ClipTriangle[] = [trianglePool.get().initFromIndices(i0, i1, i2)]

    for (let operation = 0; operation < splitOperations.length; operation++) {
      const kept: ClipTriangle[] = []

      for (const triangle of triangles) {
        for (const corner of CORNERS) triangle.clipValues[corner] = this.cornerValue(state, operation, triangle, triangle.barycoord[corner])

        this.splitTriangle(triangle, !splitOperations[operation]!.keepPositive, kept)
      }

      triangles = kept
    }

    for (const { indices, barycoord } of triangles) {
      addPieceCorner(indices, barycoord.a, state)
      addPieceCorner(indices, barycoord.b, state)
      addPieceCorner(indices, barycoord.c, state)
    }

    trianglePool.reset()
  }
}
