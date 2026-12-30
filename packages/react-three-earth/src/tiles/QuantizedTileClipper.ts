// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./imagery/upstreamClipping.d.ts" />
import type { ClippedData, SplitCallback } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import { QuantizedMeshClipper } from '3d-tiles-renderer/src/three/plugins/utilities/QuantizedMeshClipper.js'
import { Vector2, Vector3, type BufferAttribute, type Mesh } from 'three'

import { canClip, finishClippedData, keptAttributes, startClip } from './imagery/clippedVertices.js'
import { clipTriangles, writeCallbackValues } from './imagery/clipTriangles.js'

/** Upstream's `hashVertex` quantization. */
const HASH_SCALE = 1e5
/** FNV-1a over a skirt vertex's rounded components. */
const FNV_OFFSET = 0x811c9dc5 | 0
const FNV_PRIME = 0x01000193
/** Position, normal and uv: what upstream hashes a skirt vertex by. */
const SKIRT_KEY_LENGTH = 8

const uv0 = new Vector2()
const uv1 = new Vector2()
const position0 = new Vector3()
const position1 = new Vector3()
const bottom0 = new Vector3()
const bottom1 = new Vector3()
const temporary = new Vector3()
const temporary2 = new Vector3()

/** A cap, bottom or skirt as `clipToQuadrant` builds them. */
interface Part {
  index: number[]
  attributes: Partial<Record<string, number[]>>
}

/** Upstream's skirt vertices, deduplicated by its `hashVertex` of position, normal and uv, keyed by integers. */
class SkirtVertices {
  readonly part: Part = { index: [], attributes: { position: [], normal: [], uv: [] } }
  protected readonly byHash = new Map<number, number>()
  protected keys: number[] = []
  protected next: number[] = []
  protected readonly key = new Int32Array(SKIRT_KEY_LENGTH)
  protected count = 0

  /** Upstream's `pushVertex`. */
  add(position: Vector3, uv: Vector2, normal: Vector3): void {
    const { key, part } = this

    key[0] = ~~(position.x * HASH_SCALE + 0.5)
    key[1] = ~~(position.y * HASH_SCALE + 0.5)
    key[2] = ~~(position.z * HASH_SCALE + 0.5)
    key[3] = ~~(normal.x * HASH_SCALE + 0.5)
    key[4] = ~~(normal.y * HASH_SCALE + 0.5)
    key[5] = ~~(normal.z * HASH_SCALE + 0.5)
    key[6] = ~~(uv.x * HASH_SCALE + 0.5)
    key[7] = ~~(uv.y * HASH_SCALE + 0.5)

    let hash = FNV_OFFSET

    for (let component = 0; component < SKIRT_KEY_LENGTH; component++) hash = Math.imul(hash ^ key[component]!, FNV_PRIME)

    let vertex = this.vertexOf(hash)

    if (vertex === -1) {
      vertex = this.count++

      for (let component = 0; component < SKIRT_KEY_LENGTH; component++) this.keys.push(key[component]!)

      this.next.push(this.byHash.get(hash) ?? -1)
      this.byHash.set(hash, vertex)
      part.attributes.position!.push(position.x, position.y, position.z)
      part.attributes.normal!.push(normal.x, normal.y, normal.z)
      part.attributes.uv!.push(uv.x, uv.y)
    }

    part.index.push(vertex)
  }

  protected vertexOf(hash: number): number {
    let vertex = this.byHash.get(hash) ?? -1

    while (vertex !== -1 && !this.matches(vertex)) vertex = this.next[vertex]!

    return vertex
  }

  protected matches(vertex: number): boolean {
    for (let component = 0; component < SKIRT_KEY_LENGTH; component++) {
      if (this.keys[vertex * SKIRT_KEY_LENGTH + component] !== this.key[component]) return false
    }

    return true
  }
}

/** Whether the cap's edge from vertex `i0` to `i1` lies on the tile's or the quadrant's border (upstream's test). */
const onBorder = (uv: number[], i0: number, i1: number): boolean => {
  uv0.fromArray(uv, i0 * 2)
  uv1.fromArray(uv, i1 * 2)

  return (uv0.x === uv1.x && (uv0.x === 0 || uv0.x === 0.5 || uv0.x === 1.0)) || (uv0.y === uv1.y && (uv0.y === 0 || uv0.y === 0.5 || uv0.y === 1.0))
}

/** Appends a part's triangles and vertices to the cap's (upstream's merge). */
const appendPart = (result: Part, part: Part): void => {
  const offset = result.attributes.position!.length / 3

  for (const vertex of part.index) result.index.push(vertex + offset)

  for (const key in result.attributes) {
    const target = result.attributes[key]!

    for (const value of part.attributes[key]!) target.push(value)
  }
}

/**
 * 3DTilesRenderer's `QuantizedMeshClipper`, which cuts a quadrant out of a quantized-mesh tile past the source's last level,
 * with the same output several times sooner: its cap is clipped as `TileSplitClipper` clips, only the triangles a split
 * crosses being cut, and its skirt's vertices are merged by integer keys. Measured in `docs/spike/SPIKE.md` (tile splitting).
 *
 * @internal
 */
export class QuantizedTileClipper extends QuantizedMeshClipper {
  /** Upstream's `clipToQuadrant` (0.5.4), its skirt built with `SkirtVertices`. */
  override clipToQuadrant(sourceMesh: Mesh, left: boolean, bottom: boolean): Mesh {
    const { solid, skirtLength } = this

    this.clearSplitOperations()
    this.addSplitOperation(uvSplitOperation('x'), !left)
    this.addSplitOperation(uvSplitOperation('y'), !bottom)

    const capResult = this.getClippedData(sourceMesh, sourceMesh.geometry.groups[0])

    this.adjustVertices(capResult, sourceMesh.position, 0)

    const bottomResult = solid ? this.bottomOf(capResult, sourceMesh) : null
    const skirtResult = skirtLength > 0 ? this.skirtOf(capResult, sourceMesh) : null
    const capLength = capResult.index.length
    const result = capResult

    if (bottomResult !== null) appendPart(result, bottomResult)

    if (skirtResult !== null) appendPart(result, skirtResult)

    const uvOffsetX = left ? 0 : -0.5
    const uvOffsetY = bottom ? 0 : -0.5
    const uv = result.attributes.uv!

    for (let index = 0; index < uv.length; index += 2) {
      uv[index] = (uv[index]! + uvOffsetX) * 2.0
      uv[index + 1] = (uv[index + 1]! + uvOffsetY) * 2.0
    }

    const resultMesh = this.constructMesh(result.attributes, result.index, sourceMesh)

    const { minHeight, maxHeight } = sourceMesh.userData as { minHeight: number; maxHeight: number }

    resultMesh.userData.minHeight = minHeight
    resultMesh.userData.maxHeight = maxHeight

    let materialIndex = 0
    let start = 0

    for (const length of [capLength, bottomResult?.index.length, skirtResult?.index.length]) {
      if (length === undefined) continue

      resultMesh.geometry.addGroup(start, length, materialIndex++)
      start += length
    }

    return resultMesh
  }

  /** Upstream's bottom of a solid tile: the cap, turned over and lowered by the skirt's length. */
  protected bottomOf(capResult: ClippedData, sourceMesh: Mesh): ClippedData {
    const attributes = Object.fromEntries(Object.entries(capResult.attributes).map(([key, values]) => [key, values!.slice()]))
    const bottomResult = { index: capResult.index.slice().reverse(), attributes, vertexIsClipped: [] }
    const normal = attributes.normal

    if (normal !== undefined) for (let index = 0; index < normal.length; index++) normal[index]! *= -1

    this.adjustVertices(bottomResult, sourceMesh.position, -this.skirtLength)

    return bottomResult
  }

  /** Upstream's skirt: a wall hanging from every cap edge on the tile's or the quadrant's border. */
  protected skirtOf(capResult: ClippedData, sourceMesh: Mesh): Part {
    const { ellipsoid, skirtLength, smoothSkirtNormals } = this
    const skirt = new SkirtVertices()
    const capIndex = capResult.index
    const capUv = capResult.attributes.uv!
    const capPosition = capResult.attributes.position!
    const capNormal = capResult.attributes.normal

    for (let corner = 0; corner < capIndex.length; corner += 3) {
      for (let edge = 0; edge < 3; edge++) {
        const i0 = capIndex[corner + edge]!
        const i1 = capIndex[corner + ((edge + 1) % 3)]!

        if (!onBorder(capUv, i0, i1)) continue

        position0.fromArray(capPosition, i0 * 3)
        position1.fromArray(capPosition, i1 * 3)
        bottom0.copy(position0)
        bottom1.copy(position1)
        temporary.copy(bottom0).add(sourceMesh.position)
        ellipsoid.getPositionToNormal(temporary, temporary)
        bottom0.addScaledVector(temporary, -skirtLength)
        temporary.copy(bottom1).add(sourceMesh.position)
        ellipsoid.getPositionToNormal(temporary, temporary)
        bottom1.addScaledVector(temporary, -skirtLength)

        if (smoothSkirtNormals && capNormal !== undefined) {
          temporary.fromArray(capNormal, i0 * 3)
          temporary2.fromArray(capNormal, i1 * 3)
        } else {
          temporary.subVectors(position0, position1)
          temporary2.subVectors(position0, bottom0).cross(temporary).normalize()
          temporary.copy(temporary2)
        }

        // `onBorder` left the edge's uvs in `uv0` and `uv1`.
        skirt.add(position1, uv1, temporary2)
        skirt.add(position0, uv0, temporary)
        skirt.add(bottom0, uv0, temporary)
        skirt.add(position1, uv1, temporary2)
        skirt.add(bottom0, uv0, temporary)
        skirt.add(bottom1, uv1, temporary2)
      }
    }

    return skirt.part
  }

  override getClippedData(mesh: Mesh, range: { start: number; count: number } | null = null, target: Partial<ClippedData> = {}): ClippedData {
    const geometry = mesh.geometry
    const names = keptAttributes(this.attributeList, geometry)

    // Upstream appends to a target it was given: only an empty one is written here.
    if (target.index !== undefined || !canClip(geometry, names)) return super.getClippedData(mesh, range, target)

    const { splitOperations } = this
    const vertexCount = geometry.attributes.position!.count
    const values = new Float64Array(splitOperations.length * vertexCount)

    for (let operation = 0; operation < splitOperations.length; operation++) {
      writeCallbackValues(values, operation * vertexCount, mesh, splitOperations[operation]!.callback)
    }

    const cornerCount = geometry.index === null ? vertexCount : geometry.index.count
    const start = range === null ? 0 : range.start
    const count = range === null ? cornerCount : range.count
    const state = startClip(mesh, values, names, cornerCount)

    clipTriangles(this, state, start, count)

    return Object.assign(target, finishClippedData(names, state))
  }
}

/** Upstream's split along a uv axis at 0.5 (`getUvSplitOperation`). */
const uvSplitOperation = (axis: 'x' | 'y'): SplitCallback => {
  const first = new Vector2()
  const second = new Vector2()
  const third = new Vector2()

  return (...[geometry, i0, i1, i2, barycoord]: Parameters<SplitCallback>) => {
    const uv = geometry.attributes.uv as BufferAttribute

    first.fromBufferAttribute(uv, i0)
    second.fromBufferAttribute(uv, i1)
    third.fromBufferAttribute(uv, i2)

    return first[axis] * barycoord.x + second[axis] * barycoord.y + third[axis] * barycoord.z - 0.5
  }
}
