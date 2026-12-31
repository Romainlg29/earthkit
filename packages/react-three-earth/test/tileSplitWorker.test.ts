import { BufferAttribute, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh, type BufferGeometry, type Material, type Object3D } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { ImagerySplitter } from '../src/tiles/imagery/ImagerySplitter.js'
import { splitTileForImagery, splitKeysOf, type SplitHost, type SplitKeys } from '../src/tiles/imagery/splitTileForImagery.js'
import { FakeSplitWorker } from './helpers/splitWorkerFake.js'
import { expectSameChild, expectSameGeometry, geometriesOf, vertexGridScene } from './helpers/splitComparison.js'
import { gridTile, quantizedMeshTile, splitHost, splitTile, upstreamExpandVirtualChildren, type TileScene } from './helpers/tileSplitFixtures.js'

type Keyed = Record<symbol, unknown>
type Tile = ReturnType<typeof splitTile>

const splitterWith = () => {
  const worker = new FakeSplitWorker()
  const settled = vi.fn()
  const splitter = new ImagerySplitter({
    measure: work => work(),
    onSettled: settled,
    createWorker: () => worker as unknown as Worker,
    expandVirtualChildren: upstreamExpandVirtualChildren,
  })

  return { worker, settled, splitter }
}

const keys = (): SplitKeys => splitKeysOf(upstreamExpandVirtualChildren)!

/** Every node of a child's object, in order: matrices the same to the last bit, and the same materials' kind. */
const expectSameObjects = (actual: Object3D, expected: Object3D): void => {
  const actualNodes: Object3D[] = []
  const expectedNodes: Object3D[] = []

  actual.traverse(node => actualNodes.push(node))
  expected.traverse(node => expectedNodes.push(node))
  expect(actualNodes).toHaveLength(expectedNodes.length)

  actualNodes.forEach((node, index) => {
    const other = expectedNodes[index]!

    expect(node.matrix.elements).toEqual(other.matrix.elements)
    expect(node.matrixWorld.elements).toEqual(other.matrixWorld.elements)
    expect([...node.position.toArray(), ...node.quaternion.toArray(), ...node.scale.toArray()]).toEqual([
      ...other.position.toArray(),
      ...other.quaternion.toArray(),
      ...other.scale.toArray(),
    ])

    if (!(node instanceof Mesh)) return

    const geometry = node.geometry as BufferGeometry
    const otherGeometry = (other as Mesh).geometry as BufferGeometry

    const material = node.material as Material
    const otherMaterial = (other as Mesh).material as Material

    expect(material).not.toBe(otherMaterial)
    expect(material.constructor).toBe(otherMaterial.constructor)
    expect(geometry.boundingBox).toEqual(otherGeometry.boundingBox)
    expect(geometry.index!.normalized).toBe(otherGeometry.index!.normalized)

    for (const name in otherGeometry.attributes) {
      expect((geometry.getAttribute(name) as BufferAttribute).gpuType, name).toBe((otherGeometry.getAttribute(name) as BufferAttribute).gpuType)
    }
  })
}

/** Expects the tile split through the worker the same as split here, to the last bit. */
const expectSameSplit = (actual: Tile, expected: Tile): void => {
  const splitKeys = keys()

  expect(actual.children.length).toBeGreaterThan(0)
  expect(actual.children).toHaveLength(expected.children.length)
  expect([actual.refine, actual.geometricError, actual.internal.virtualChildCount]).toEqual([
    expected.refine,
    expected.geometricError,
    expected.children.length,
  ])

  for (const key of [splitKeys.splitHash, splitKeys.originalRefine, splitKeys.originalGeometricError]) {
    expect((actual as unknown as Keyed)[key]).toBe((expected as unknown as Keyed)[key])
  }

  actual.children.forEach((child, index) => {
    expectSameChild(child, expected.children[index]!, splitKeys, index)
    expectSameObjects((child as Keyed)[splitKeys.splitTileData] as Object3D, (expected.children[index] as Keyed)[splitKeys.splitTileData] as Object3D)
  })
}

/** A tile split here, for comparison. */
const splitHere = ({ scene, region }: TileScene): Tile => {
  const tile = splitTile(region)

  splitTileForImagery(splitHost(tile) as unknown as SplitHost, scene, tile, keys())

  return tile
}

/** Packs a layer's UVs into an interleaved buffer, as the plugin does for its shaders: the worker gets it too. */
const withPackedLayers = (fixture: TileScene): TileScene => {
  fixture.scene.traverse(object => {
    if (!(object instanceof Mesh)) return

    const geometry = object.geometry as BufferGeometry
    const count = geometry.getAttribute('position').count
    const buffer = new InterleavedBuffer(
      Float32Array.from({ length: count * 6 }, (_value, index) => (index % 7) / 7),
      6,
    )

    geometry.setAttribute('layer_uv_0', new InterleavedBufferAttribute(buffer, 3, 0))
    geometry.setAttribute('layer_uv_1', new InterleavedBufferAttribute(buffer, 3, 3))
  })

  return fixture
}

const TILES: Array<[string, () => TileScene]> = [
  ['a 32 x 32 grid with a sphere', () => gridTile(32)],
  ['a 64 x 64 grid with a region', () => gridTile(64, [0, 0, 0.002, 0.002, 0, 300])],
  ['a quantized-mesh tile with skirts and a region', () => quantizedMeshTile(10, 1100, 700)],
  ['a quantized-mesh tile with packed layer UVs', () => withPackedLayers(quantizedMeshTile(6, 70, 40))],
  [
    'interleaved, normalized and non-indexed meshes in a group',
    () => {
      const scene = new Group().add(vertexGridScene())

      scene.updateMatrixWorld(true)

      return { scene, region: [0, 0, 0.001, 0.001, -10, 10] }
    },
  ],
]

describe('ImagerySplitter', () => {
  it.each(TILES)('splits %s in the worker into the same children as on the main thread', (_name, build) => {
    const fixture = build()
    const expected = splitHere(fixture)
    const { worker, settled, splitter } = splitterWith()
    const actual = splitTile(fixture.region)

    splitter.split(splitHost(actual) as unknown as SplitHost, fixture.scene, actual, true)

    // Drawn whole until the worker answers.
    expect([actual.children.length, splitter.pendingCount, worker.inbox.length]).toEqual([0, 1, 1])
    expect(Object.getOwnPropertySymbols(actual)).toEqual([])

    worker.deliver()
    expect(splitter.pendingCount).toBe(0)
    expect(settled).toHaveBeenCalledOnce()
    expectSameSplit(actual, expected)
  })

  it('splits on the main thread while the first view loads', () => {
    const fixture = gridTile(8)
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)

    splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, false)
    expect(worker.inbox).toHaveLength(0)
    expectSameSplit(tile, splitHere(fixture))
  })
})

describe('ImagerySplitter while the worker clips', () => {
  it('holds two splits at once and drops the answer for a tile unloaded meanwhile', () => {
    const fixture = gridTile(8)
    const { worker, settled, splitter } = splitterWith()
    const tiles = [splitTile(null), splitTile(null)]

    for (const tile of tiles) splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, true)

    expect(splitter.canStart).toBe(false)
    splitter.cancel(tiles[0]!)
    expect(splitter.pendingCount).toBe(1)
    // The worker still clips it: the next starts once it is back.
    expect(splitter.canStart).toBe(false)
    worker.deliver()
    expect([tiles[0]!.children.length, splitter.canStart, settled.mock.calls.length]).toEqual([0, true, 1])
    worker.deliver()
    expectSameSplit(tiles[1]!, splitHere(fixture))
  })

  it('splits again when the tile’s heights changed while the worker clipped it', () => {
    const fixture = gridTile(16, [0, 0, 0.002, 0.002, 0, 300])
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)

    splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, true)

    const position = geometriesOf(fixture.scene)[0]!.getAttribute('position') as BufferAttribute

    for (let vertex = 0; vertex < position.count; vertex += 5) position.setZ(vertex, position.getZ(vertex) + 40)

    position.needsUpdate = true
    worker.deliver()
    expect([tile.children.length, worker.inbox.length, splitter.pendingCount]).toEqual([0, 1, 1])
    worker.deliver()
    expectSameSplit(tile, splitHere(fixture))
  })

  it('splits again when a layer’s UVs were replaced while the worker clipped it, not for a new view of the same buffer', () => {
    const fixture = withPackedLayers(gridTile(16, [0, 0, 0.002, 0.002, 0, 300]))
    const geometry = geometriesOf(fixture.scene)[0]!
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)

    splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, true)

    // As the plugin does each time it updates the tile's layers: new views, the same packed buffer.
    const packed = geometry.getAttribute('layer_uv_1') as InterleavedBufferAttribute

    geometry.setAttribute('layer_uv_1', new InterleavedBufferAttribute(packed.data, 3, 3))
    worker.deliver()
    expect([tile.children.length, worker.inbox.length]).toEqual([4, 0])

    // Upstream's `_updateLayers` sets a layer's UVs anew.
    const again = splitTile(fixture.region)

    splitter.split(splitHost(again) as unknown as SplitHost, fixture.scene, again, true)
    geometry.setAttribute('layer_uv_0', new BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3), 3))
    worker.deliver()
    expect([again.children.length, worker.inbox.length]).toEqual([0, 1])
    worker.deliver()
    expectSameSplit(again, splitHere(fixture))
  })

  it('leaves a tile whole when it no longer needs a split once the worker answers', () => {
    const fixture = gridTile(8)
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)
    const host = splitHost(tile)

    splitter.split(host as unknown as SplitHost, fixture.scene, tile, true)
    // The imagery's detail is all loaded: upstream would not split it now.
    for (const [overlay] of host.overlayInfo) overlay.shouldSplit = () => false

    worker.deliver()
    expect([tile.children.length, worker.inbox.length, Object.getOwnPropertySymbols(tile).length]).toEqual([0, 0, 0])
  })
})

describe('ImagerySplitter when a split fails', () => {
  it('splits on the main thread once the worker fails, its pending tiles first', () => {
    const fixture = gridTile(8)
    const { worker, settled, splitter } = splitterWith()
    const tiles = [splitTile(null), splitTile(null)]
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})

    splitter.split(splitHost(tiles[0]!) as unknown as SplitHost, fixture.scene, tiles[0]!, true)
    worker.onerror!({ message: 'it did not load' })
    expect(warning).toHaveBeenCalledOnce()
    expect(String(warning.mock.calls[0]![0])).toContain('main thread')
    expect([worker.terminated, settled.mock.calls.length, splitter.pendingCount]).toEqual([true, 1, 0])
    expectSameSplit(tiles[0]!, splitHere(fixture))

    splitter.split(splitHost(tiles[1]!) as unknown as SplitHost, fixture.scene, tiles[1]!, true)
    expect(worker.inbox).toHaveLength(1)
    expectSameSplit(tiles[1]!, splitHere(fixture))
    warning.mockRestore()
  })

  it('reports a split the worker could not make, and leaves the tile whole', () => {
    const fixture = gridTile(8)
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, true)
    worker.inbox[0]!.meshes[0]!.attributes = []
    worker.deliver()
    expect(error).toHaveBeenCalledOnce()
    expect(String(error.mock.calls[0]![0])).toContain('drawn whole')
    expect([tile.children.length, Object.getOwnPropertySymbols(tile).length]).toEqual([0, 0])
    error.mockRestore()
  })
})

describe('the split task', () => {
  it('clips a copy of each mesh: the geometry posted is not the tile’s', () => {
    const fixture = gridTile(8)
    const { worker, splitter } = splitterWith()
    const tile = splitTile(fixture.region)
    const position = geometriesOf(fixture.scene)[0]!.getAttribute('position')

    splitter.split(splitHost(tile) as unknown as SplitHost, fixture.scene, tile, true)

    const sent = worker.inbox[0]!.meshes[0]!.attributes.find(attribute => attribute.name === 'position')!

    expect(sent.array).not.toBe(position.array)
    expect(position.array.byteLength).toBeGreaterThan(0)
    expectSameGeometry(geometriesOf(fixture.scene)[0]!, geometriesOf(gridTile(8).scene)[0]!, 'source')
  })
})
