import { GeometryClipper, type SplitCallback } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import {
  BufferAttribute,
  BufferGeometry,
  Material,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  Triangle,
  Vector3,
  type Object3D,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import { TileSplitClipper } from '../src/tiles/imagery/TileSplitClipper.js'
import { findSplitKeys, splitForImagery, splitTileForImagery, type SplitHost, type SplitKeys } from '../src/tiles/imagery/splitTileForImagery.js'
import { gridTile, quantizedMeshTile, splitHost, splitTile, upstreamExpandVirtualChildren, type TileScene } from './helpers/tileSplitFixtures.js'

type Keyed = Record<symbol, unknown>

const geometriesOf = (object: Object3D): BufferGeometry[] => {
  const geometries: BufferGeometry[] = []

  object.traverse(child => {
    if (child instanceof Mesh) geometries.push(child.geometry as BufferGeometry)
  })

  return geometries
}

/** The number of entries that differ (`!==`), or -1 when the arrays differ in kind or length. */
const differences = (actual: ArrayLike<number>, expected: ArrayLike<number>): number => {
  if (actual.constructor !== expected.constructor || actual.length !== expected.length) return -1

  let count = 0

  for (let index = 0; index < expected.length; index++) if (actual[index] !== expected[index]) count++

  return count
}

const expectSameGeometry = (actual: BufferGeometry, expected: BufferGeometry, label: string): void => {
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
const areaOf = (geometry: BufferGeometry): number => {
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

/** Upstream's split operation for a plane, as its `expandVirtualChildren` adds it. */
const planeCallback = (direction: Vector3, center: Vector3) => {
  const scratch = new Vector3()

  return (...[geometry, i0, i1, i2, barycoord, matrixWorld]: Parameters<SplitCallback>) => {
    Triangle.getInterpolatedAttribute(geometry.attributes.position!, i0, i1, i2, barycoord, scratch)

    return scratch.applyMatrix4(matrixWorld).sub(center).dot(direction)
  }
}

/** Every permutation's clipped object, from upstream's clipper and from `TileSplitClipper`, on the same planes. */
const clipBoth = (object: Object3D, planes: Array<[Vector3, Vector3]>, attributeList: (name: string) => boolean = () => true) => {
  const upstream = new GeometryClipper()
  const ours = new TileSplitClipper()

  upstream.attributeList = attributeList
  ours.attributeList = attributeList

  for (const [direction, center] of planes) {
    upstream.addSplitOperation(planeCallback(direction, center))
    ours.addSplitPlane(direction, center)
  }

  const expected: Object3D[] = []
  const actual: Object3D[] = []

  upstream.forEachSplitPermutation(() => expected.push(upstream.clipObject(object)))
  ours.forEachSplitPermutation(() => actual.push(ours.clipObject(object)))

  return { expected, actual }
}

/** Expects a split child the same as upstream's, to the last bit; returns its area. */
const expectSameChild = (actual: object, expected: object, keys: SplitKeys, child: number): number => {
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
const vertexGridScene = (): Group => {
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

const TILES: Array<[string, () => TileScene]> = [
  ['a 32 x 32 grid with a sphere', () => gridTile(32)],
  ['a 64 x 64 grid with a region', () => gridTile(64, [0, 0, 0.002, 0.002, 0, 300])],
  ['a quantized-mesh tile with skirts, level 10', () => quantizedMeshTile(10, 1100, 700)],
  ['a quantized-mesh tile with skirts, level 6', () => quantizedMeshTile(6, 70, 40)],
]

describe('TileSplitClipper', () => {
  it('finds upstream’s private keys on a split tile', () => {
    const keys = findSplitKeys(upstreamExpandVirtualChildren)

    expect(keys).not.toBeNull()
    expect([keys!.splitTileData, keys!.splitHash, keys!.originalRefine, keys!.originalGeometricError].map(key => key.description)).toEqual([
      'SPLIT_TILE_DATA',
      'SPLIT_HASH',
      'ORIGINAL_REFINE',
      'ORIGINAL_GEOMETRIC_ERROR',
    ])
  })

  it.each(TILES)('splits %s into the same children as upstream', (_name, build) => {
    const { scene, region } = build()
    const keys = findSplitKeys(upstreamExpandVirtualChildren)!
    const expected = splitTile(region)
    const actual = splitTile(region)

    void upstreamExpandVirtualChildren.call(splitHost(expected), scene, expected)
    splitTileForImagery(splitHost(actual) as unknown as SplitHost, scene, actual, keys)

    expect(expected.children).toHaveLength(4)
    expect(actual.children).toHaveLength(4)
    expect([actual.refine, actual.geometricError, actual.internal.virtualChildCount]).toEqual([expected.refine, expected.geometricError, 4])

    for (const key of [keys.splitHash, keys.originalRefine, keys.originalGeometricError]) {
      expect((actual as unknown as Keyed)[key]).toBe((expected as unknown as Keyed)[key])
    }

    const sourceArea = geometriesOf(scene).reduce((sum, geometry) => sum + areaOf(geometry), 0)
    let splitArea = 0

    for (let child = 0; child < 4; child++) splitArea += expectSameChild(actual.children[child]!, expected.children[child]!, keys, child)

    // The four children cover the tile, with nothing twice.
    expect(splitArea / sourceArea).toBeCloseTo(1, 6)
  })

  it('cuts as upstream does along a split through vertices, on interleaved, normalized and non-indexed attributes', () => {
    const object = vertexGridScene()

    // Through the middle column of vertices, and diagonally through the grid's corners.
    const planes: Array<[Vector3, Vector3]> = [
      [new Vector3(1, 0, 0), new Vector3(3, 0, 0)],
      [new Vector3(1, -1, 0).normalize(), new Vector3(3, 0, 0)],
    ]
    const { expected, actual } = clipBoth(object, planes, name => name !== 'texture')

    expected.forEach((result, permutation) => {
      const expectedGeometries = geometriesOf(result)
      const actualGeometries = geometriesOf(actual[permutation]!)

      expect(actualGeometries).toHaveLength(expectedGeometries.length)
      actualGeometries.forEach((geometry, index) => expectSameGeometry(geometry, expectedGeometries[index]!, `permutation ${permutation}`))
    })
  })

  it('takes the split values again when the mesh moves', () => {
    const { scene } = gridTile(16)
    const mesh = scene.children[0] as Mesh
    const planes: Array<[Vector3, Vector3]> = [[new Vector3(0, 1, 0), new Vector3(6371000, 0, 0)]]
    const clipper = new TileSplitClipper()

    for (const [direction, center] of planes) clipper.addSplitPlane(direction, center)

    clipper.clip(mesh)
    mesh.position.y += 100
    scene.updateMatrixWorld(true)

    const { expected } = clipBoth(scene, planes)

    expectSameGeometry(clipper.clip(mesh).geometry as BufferGeometry, geometriesOf(expected[0]!)[0]!, 'moved')
  })
})

describe('findSplitKeys', () => {
  it('finds no keys when upstream leaves other symbols on a split tile', () => {
    const extra = Symbol('SOMETHING_NEW')
    const changed = function (this: unknown, scene: Object3D, tile: object): Promise<void> {
      const promise = upstreamExpandVirtualChildren.call(this, scene, tile)

      ;(tile as Keyed)[extra] = true

      return promise
    }

    expect(findSplitKeys(changed)).toBeNull()
  })
})

describe('splitForImagery', () => {
  it('splits through the plugin’s path, and reports a tile it cannot split instead of throwing', () => {
    const { scene, region } = gridTile(8)
    const tile = splitTile(region)

    splitForImagery(splitHost(tile) as unknown as SplitHost, scene, tile, upstreamExpandVirtualChildren)
    expect(tile.children).toHaveLength(4)

    const broken = { ...splitTile(region), engineData: {} }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(() => splitForImagery(splitHost(broken) as unknown as SplitHost, scene, broken, upstreamExpandVirtualChildren)).not.toThrow()
    expect(error).toHaveBeenCalledOnce()
    expect(String(error.mock.calls[0]![0])).toContain('drawn whole')
    error.mockRestore()
  })

  it('leaves a tile as it was and frees what it made when a split throws part way', () => {
    const { scene, region } = quantizedMeshTile(6, 70, 40)
    const tile = splitTile(region)
    const host = splitHost(tile)
    const { surface } = host.tiles
    let reads = 0

    // The first child's region is read, the second's throws.
    host.tiles = {
      get surface() {
        reads++
        if (reads > 1) throw new Error('surface lost')

        return surface
      },
    }

    const clones = vi.spyOn(Material.prototype, 'clone')
    const materialDisposals = vi.spyOn(Material.prototype, 'dispose')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    splitForImagery(host as unknown as SplitHost, scene, tile, upstreamExpandVirtualChildren)

    expect(error).toHaveBeenCalledOnce()
    expect(Object.getOwnPropertySymbols(tile)).toEqual([])
    expect([tile.refine, tile.geometricError, tile.children.length, tile.internal.virtualChildCount]).toEqual(['REPLACE', 100, 0, 0])
    // Every material clone the children took is freed, and nothing else.
    const cloned = clones.mock.results.map(result => result.value as Material)

    expect(cloned.length).toBeGreaterThan(0)
    expect(materialDisposals.mock.contexts).toEqual(cloned)
    clones.mockRestore()
    materialDisposals.mockRestore()
    error.mockRestore()

    host.tiles = { surface }
    splitForImagery(host as unknown as SplitHost, scene, tile, upstreamExpandVirtualChildren)
    expect(tile.children).toHaveLength(4)
  })
})
