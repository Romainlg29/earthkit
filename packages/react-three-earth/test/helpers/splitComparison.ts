import {
  BufferAttribute,
  BufferGeometry,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  Triangle,
  Vector3,
  type Object3D,
} from 'three'
import { expect } from 'vitest'

import type { SplitKeys } from '../../src/tiles/imagery/splitTileForImagery.js'

type Keyed = Record<symbol, unknown>

export const geometriesOf = (object: Object3D): BufferGeometry[] => {
  const geometries: BufferGeometry[] = []

  object.traverse(child => {
    if (child instanceof Mesh) geometries.push(child.geometry as BufferGeometry)
  })

  return geometries
}

/** The number of entries that differ (`!==`), or -1 when the arrays differ in kind or length. */
export const differences = (actual: ArrayLike<number>, expected: ArrayLike<number>): number => {
  if (actual.constructor !== expected.constructor || actual.length !== expected.length) return -1

  let count = 0

  for (let index = 0; index < expected.length; index++) if (actual[index] !== expected[index]) count++

  return count
}

export const expectSameGeometry = (actual: BufferGeometry, expected: BufferGeometry, label: string): void => {
  expect(differences(actual.index!.array, expected.index!.array), `${label} index`).toBe(0)
  expect(Object.keys(actual.attributes), label).toEqual(Object.keys(expected.attributes))

  for (const name in expected.attributes) {
    const expectedAttribute = expected.getAttribute(name)
    const actualAttribute = actual.getAttribute(name)

    expect(differences(actualAttribute.array, expectedAttribute.array), `${label} ${name}`).toBe(0)
    expect([actualAttribute.itemSize, actualAttribute.normalized], `${label} ${name}`).toEqual([expectedAttribute.itemSize, expectedAttribute.normalized])
  }
}

/** The area of a geometry's triangles, in its own frame. */
export const areaOf = (geometry: BufferGeometry): number => {
  const position = geometry.getAttribute('position')
  const index = geometry.index!
  const triangle = new Triangle()
  let area = 0

  for (let corner = 0; corner < index.count; corner += 3) {
    triangle.setFromAttributeAndIndices(position, index.getX(corner), index.getX(corner + 1), index.getX(corner + 2))
    area += triangle.getArea()
  }

  return area
}

/** Expects a split child the same as upstream's, to the last bit; returns its area. */
export const expectSameChild = (actual: object, expected: object, keys: SplitKeys, child: number): number => {
  const { [keys.splitTileData]: actualResult, ...actualChild } = actual as Keyed
  const { [keys.splitTileData]: expectedResult, ...expectedChild } = expected as Keyed

  // Bounding volumes, errors and refine.
  expect(actualChild).toEqual(expectedChild)
  expect((actualResult as Object3D).matrix.equals((expectedResult as Object3D).matrix)).toBe(true)

  const actualGeometries = geometriesOf(actualResult as Object3D)
  const expectedGeometries = geometriesOf(expectedResult as Object3D)
  let area = 0

  expect(actualGeometries).toHaveLength(expectedGeometries.length)

  for (const [index, geometry] of actualGeometries.entries()) {
    expectSameGeometry(geometry, expectedGeometries[index]!, `child ${child}`)
    area += areaOf(geometry)
  }

  return area
}

/**
 * A 9 × 9 grid split through its vertices: positions and a texture coordinate interleaved, a 4-component tangent, a normalized
 * attribute, and the same positions again without an index.
 */
export const vertexGridScene = (): Group => {
  const side = 9
  const positions: number[] = []
  const tangents: number[] = []
  const shades: number[] = []

  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      positions.push(column - 4, row - 4, 0, 0.25 * column, 0.5 * row, 1)
      tangents.push(1, 0.1 * row, 0, row % 2 === 0 ? 1 : -1)
      shades.push(column * 7000, row * 7000)
    }
  }

  const corners: number[] = []

  for (let row = 0; row < side - 1; row++) {
    for (let column = 0; column < side - 1; column++) {
      const first = row * side + column

      corners.push(first, first + 1, first + side + 1, first, first + side + 1, first + side)
    }
  }

  const interleaved = new InterleavedBuffer(new Float32Array(positions), 6)
  const indexed = new BufferGeometry()

  indexed.setIndex(corners)
  indexed.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 0))
  indexed.setAttribute('texture', new InterleavedBufferAttribute(interleaved, 3, 3))
  indexed.setAttribute('tangent', new BufferAttribute(new Float32Array(tangents), 4))
  indexed.setAttribute('shade', new BufferAttribute(new Uint16Array(shades), 2, true))

  const plain = new BufferGeometry()
  const corner = new Vector3()
  const flat: number[] = []

  for (const vertex of corners) flat.push(...corner.fromBufferAttribute(indexed.getAttribute('position'), vertex).toArray())

  plain.setAttribute('position', new BufferAttribute(new Float32Array(flat), 3))

  const object = new Group().add(new Mesh(indexed, new MeshBasicMaterial()), new Mesh(plain, new MeshBasicMaterial()))

  object.position.set(3, 0, 0)
  object.updateMatrixWorld(true)

  return object
}
