import { InstancedBufferAttribute } from 'three'
import { StorageInstancedBufferAttribute, type ComputeNode } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { GpuCulling, RangeAllocator } from '../src/gpuCulling.js'
import { uniform } from 'three/tsl'
import { Scatter } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

/** A WebGPU renderer as the culling sees it: initialised, with indirect draws from an offset, recording compute calls. */
const fakeRenderer = (features = true) => {
  const calls: ComputeNode[][] = []

  return {
    calls,
    renderer: {
      hasInitialized: () => true,
      hasFeature: (name: string) => features && name === 'indirect-first-instance',
      backend: { isWebGPUBackend: true },
      compute: (nodes: ComputeNode[]) => calls.push([...nodes]),
    },
  }
}

describe('RangeAllocator', () => {
  it('allocates first fit, merges freed neighbours and grows at the end', () => {
    const ranges = new RangeAllocator()

    expect(ranges.allocate(1)).toBe(-1)
    ranges.grow(100)
    expect(ranges.allocate(30)).toBe(0)
    expect(ranges.allocate(30)).toBe(30)
    expect(ranges.allocate(30)).toBe(60)
    expect(ranges.allocate(30)).toBe(-1)
    expect(ranges.used()).toBe(90)
    ranges.release(30, 30)
    expect(ranges.allocate(40)).toBe(-1)
    ranges.release(0, 30)
    // Merged with its neighbour: 60 free at the start.
    expect(ranges.allocate(60)).toBe(0)
    ranges.release(0, 60)
    ranges.release(60, 30)
    expect(ranges.used()).toBe(0)
    expect(ranges.allocate(100)).toBe(0)
    ranges.grow(150)
    expect(ranges.allocate(50)).toBe(100)
  })
})

const setup = (renderer: unknown, options: Record<string, unknown> = {}) => {
  const tile = createTile(300, 0)
  const harness = createHarness([tile], { renderer })
  const scatter = new Scatter({
    geometry,
    createWorker: null,
    name: 'trees',
    patchCoverage: 1,
    density: 1,
    spacingMeters: 40,
    maximumDistanceMeters: 20_000,
    ...options,
  })

  scatter.install(harness.context)
  const at = tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(50))

  return { tile, harness, scatter, at }
}

describe('Scatter GPU culling', () => {
  it('draws the tiles from pooled buffers, indirectly, culled in one compute call a frame', () => {
    const { renderer, calls } = fakeRenderer()
    const { harness, scatter, at } = setup(renderer)

    harness.settle(at)
    expect(scatter.inspect().culling).toBe('gpu')
    const meshes = harness.meshes().filter(mesh => mesh.visible)

    expect(meshes.length).toBeGreaterThan(0)
    for (const mesh of meshes) {
      expect(mesh.instanceMatrix).toBeInstanceOf(StorageInstancedBufferAttribute)
      expect(mesh.geometry.indirect).not.toBeNull()
      expect(mesh.geometry.getAttribute('scatterInstance')).toBeInstanceOf(StorageInstancedBufferAttribute)
      // The CPU's upper bound, so that three draws it: the GPU writes the real count.
      expect(mesh.count).toBeGreaterThan(0)
    }

    expect(calls.length).toBeGreaterThan(0)
    // Clear, classify, prefix, place.
    expect(calls.at(-1)!.length).toBeGreaterThanOrEqual(4)
    const before = calls.length

    harness.run(at)
    // Nothing moved: nothing culled again.
    expect(calls.length).toBe(before)
    harness.run(at.clone().multiplyScalar(1 + 1e-7))
    expect(calls.length).toBe(before + 1)
  })
})

describe('Scatter GPU culling, keeping objects', () => {
  it('keeps objects queryable, and goes back to per-tile culling when turned off', () => {
    const { renderer } = fakeRenderer()
    const { harness, scatter, at, tile } = setup(renderer)

    harness.settle(at)
    const found = scatter.objectsWithin(tile.center, 5_000)

    expect(found.length).toBeGreaterThan(0)
    scatter.setSettings({ ...scatter.settings, gpuCulling: false })
    harness.settle(at)
    expect(scatter.inspect().culling).toBe('tiles')
    const meshes = harness.meshes().filter(mesh => mesh.visible)

    expect(meshes.length).toBeGreaterThan(0)
    for (const mesh of meshes) {
      expect(mesh.instanceMatrix).not.toBeInstanceOf(StorageInstancedBufferAttribute)
      expect(mesh.instanceMatrix).toBeInstanceOf(InstancedBufferAttribute)
      expect(mesh.geometry.indirect).toBeNull()
    }

    expect(scatter.objectsWithin(tile.center, 5_000).length).toBe(found.length)
  })
})

describe('Scatter GPU culling, offsets and removal', () => {
  it('culls per tile without indirect draws from an offset, and the pool lets go of a removed tile', () => {
    const { renderer } = fakeRenderer(false)
    const { harness, scatter, at } = setup(renderer)

    harness.settle(at)
    expect(scatter.inspect().culling).toBe('tiles')

    const gpu = fakeRenderer()
    const second = setup(gpu.renderer, { levelsOfDetail: [{ geometry, distanceMeters: 200 }], contactShadowOpacity: 0.5, attributes: { height: 2 } })

    second.harness.settle(second.at)
    const meshes = second.harness.meshes()
    // Three levels (two and the contact shadows), each its own draw arguments in the shared buffer.
    const offsets = new Set(meshes.map(mesh => mesh.geometry.indirectOffset))

    expect(offsets.size).toBe(meshes.length)
    expect(meshes.every(mesh => mesh.geometry.indirect === meshes[0]!.geometry.indirect)).toBe(true)
    expect(meshes[0]!.geometry.getAttribute('scatterHeight')).toBeInstanceOf(StorageInstancedBufferAttribute)
    // Clear, classify, prefix, place, then the shadows' ground and the app's number.
    expect(gpu.calls.at(-1)!.length).toBe(6)
    second.harness.listeners.get('dispose-model')?.({ tile: second.tile.tile })
    expect(second.harness.meshes().length).toBe(0)
  })
})

describe('CullingPool', () => {
  const names = { instance: 'i', up: 'u', forward: 'f', right: 'r', ground: 'g', groundOffset: 'o' }
  const culling = () =>
    new GpuCulling(
      {
        fullDensityDistance: uniform(400),
        maximumDistance: uniform(6000),
        thinningCompensation: uniform(0.5),
        radius: uniform(1),
        shadowReach: uniform(0),
        crossfade: uniform(0.2),
        crossfadesOverlap: uniform(0),
      },
      names,
    )
  const source = (count: number, attributeCount: number, first: number) => ({
    instances: new Float32Array(count * 4).fill(first),
    matrices: new Float32Array(count * 16).fill(first),
    attributes: Float32Array.from({ length: count * attributeCount }, (_value, index) => first + index),
    grounds: null,
    groundOffsets: null,
  })

  it('rebinds the tiles placed before it grows to the new buffers', () => {
    const pool = culling().pool(0, { levels: [{ count: 6, indexed: true }], attributeNames: [], impostor: false, shadow: false, switches: [] })
    let rebound = 0
    const first = pool.add(1000, source(1000, 0, 1), () => rebound++)
    const before = pool.matrices
    const second = pool.add(1000, source(1000, 0, 2), () => {})

    expect(rebound).toBe(1)
    expect(pool.matrices).not.toBe(before)
    expect(second.start).toBe(1000)
    // The first tile's objects were carried over into the grown sources.
    const sources = (pool as unknown as { sourceMatrices: { array: Float32Array } }).sourceMatrices.array

    expect(sources[first.start * 16]).toBe(1)
    expect(sources[second.start * 16]).toBe(2)
    expect(pool.createGeometry(first, 0, { geometry, impostor: false, shadow: false }).getAttribute('i')).toBe(pool.instances)
  })

  it('keeps three numbers per object flat, so that three does not pad them', () => {
    const pool = culling().pool(0, {
      levels: [{ count: 6, indexed: true }],
      attributeNames: ['scatterA', 'scatterB', 'scatterC'],
      impostor: false,
      shadow: false,
      switches: [],
    })

    pool.add(10, source(10, 3, 0), () => {})
    const handle = pool.add(10, source(10, 3, 100), () => {})
    const attribute = (pool as unknown as { sourceAttributes: { array: Float32Array; itemSize: number } }).sourceAttributes

    expect(attribute.itemSize).toBe(1)
    expect(attribute.array[handle.start * 3 + 4]).toBe(104)
  })
})
