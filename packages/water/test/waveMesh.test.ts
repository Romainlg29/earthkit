import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { WaveMesh } from '../src/waves/WaveMesh.js'
import {
  WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS,
  WAVE_MESH_MINIMUM_CELL_METERS,
  WAVE_MESH_SHALLOWS_FADE_SECONDS,
  WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS,
} from '../src/waves/waveMeshDefinitions.js'
import { createRings, shallowsWeightAt, type WaveMeshBlock } from '../src/waves/waveMeshGeometry.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'
import { laidSurface, shade } from './helpers/meshFixtures.js'

describe('createRings', () => {
  it('lays a full grid inside and rings with a hole around it, overlapping by one cell', () => {
    const resolution = 8
    const levels = 3
    const geometry = createRings(resolution, levels)
    const side = 2 * resolution + 1

    expect(geometry.getAttribute('position').count).toBe(levels * side * side)
    const fullCells = (2 * resolution) ** 2
    const hole = resolution / 2 - 1
    const ringCells = fullCells - (2 * hole) ** 2

    expect(geometry.getIndex()!.count).toBe(6 * (fullCells + (levels - 1) * ringCells))
    // Ring 1's hole edge (in its cells, twice ring 0's) lies one of its cells inside ring 0's edge.
    expect(2 * hole).toBe(resolution - 2)
  })

  it('lists its triangles block by block, each exactly once, inside its block and ring', () => {
    const resolution = 8
    const geometry = createRings(resolution, 3)
    const blocks = geometry.userData.blocks as WaveMeshBlock[]
    const index = geometry.getIndex()!
    const position = geometry.getAttribute('position')

    // Ring 0 is whole; the outer rings keep their middle blocks' one-cell border, so no block is empty.
    expect(blocks.length).toBe(3 * 16)
    let next = 0

    for (const block of blocks) {
      expect(block.start).toBe(next)
      next += block.count
      expect(block.maximumX - block.minimumX).toBe(resolution / 2)
      for (let item = block.start; item < block.start + block.count; item++) {
        const vertex = index.getX(item)

        expect(position.getX(vertex)).toBeGreaterThanOrEqual(block.minimumX)
        expect(position.getX(vertex)).toBeLessThanOrEqual(block.maximumX)
        expect(position.getY(vertex)).toBeGreaterThanOrEqual(block.minimumY)
        expect(position.getY(vertex)).toBeLessThanOrEqual(block.maximumY)
        expect(position.getZ(vertex)).toBe(block.level)
      }
    }

    expect(next).toBe(index.count)
    // Every cell once: no triangle repeats.
    const triangles = new Set<string>()

    for (let item = 0; item < index.count; item += 3) triangles.add(`${index.getX(item)},${index.getX(item + 1)},${index.getX(item + 2)}`)

    expect(triangles.size).toBe(index.count / 3)
    // Without a camera, one group draws it all.
    expect(geometry.groups).toEqual([{ start: 0, count: index.count, materialIndex: 0 }])
  })

  it('switches to 32-bit indices past 65535 vertices', () => {
    expect(createRings(48, 8).getIndex()!.array).toBeInstanceOf(Uint32Array)
    expect(createRings(16, 2).getIndex()!.array).toBeInstanceOf(Uint16Array)
  })
})

describe('WaveMesh', () => {
  it('refuses a resolution or level count it cannot lay', () => {
    const surface = new WaveSurface()

    expect(() => new WaveMesh(surface, shade, { resolution: 10 })).toThrow(/multiple of 4/)
    expect(() => new WaveMesh(surface, shade, { resolution: 16 })).toThrow(/at least 24/)
    expect(() => new WaveMesh(surface, shade, { levels: 0 })).toThrow(/levels/)
  })

  it('fades the shallows it alone knows in with the height and over time, never at once', () => {
    expect(shallowsWeightAt(WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS)).toBe(1)
    expect(shallowsWeightAt(10)).toBe(1)
    expect(shallowsWeightAt(WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS)).toBe(0)
    const middle = shallowsWeightAt((WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS + WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS) / 2)

    expect(middle).toBeCloseTo(0.5, 6)

    let now = 1000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)

    onTestFinished(() => clock.mockRestore())
    const surface = laidSurface(30)
    const mesh = new WaveMesh(surface, shade)

    // Shown: from nothing, eased in rather than all at once.
    mesh.update(true)
    expect(mesh.shallowsWeight.value).toBe(0)
    now += WAVE_MESH_SHALLOWS_FADE_SECONDS * 1000 * 0.5
    mesh.update(true)
    expect(mesh.shallowsWeight.value).toBeGreaterThan(0.2)
    expect(mesh.shallowsWeight.value).toBeLessThan(0.6)
    for (let frame = 0; frame < 240; frame++) {
      now += 16
      mesh.update(true)
    }

    expect(mesh.shallowsWeight.value).toBe(1)
    // A long pause (a hidden tab) jumps no further than a quarter second's easing.
    surface.cameraHeightAboveSeaMeters = WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS - 1
    now += 60_000
    mesh.update(true)
    expect(mesh.shallowsWeight.value).toBeGreaterThan(0.4)
    // Hidden: gone, and the next showing fades in again.
    mesh.update(false)
    expect(mesh.shallowsWeight.value).toBe(0)
  })
})

describe('WaveMesh, the GPU path', () => {
  it('shows only on the GPU path, low over the sea, with finer cells nearer the water', () => {
    const surface = laidSurface(30)
    const mesh = new WaveMesh(surface, shade)

    mesh.update(true)
    expect(mesh.mesh.visible).toBe(true)
    expect(mesh.active.value).toBe(1)
    const cellSize = (mesh as unknown as { cellSize: { value: number } }).cellSize

    // About a 96th of the height, a power of two.
    expect(cellSize.value).toBe(1 / 4)
    surface.cameraHeightAboveSeaMeters = 2
    mesh.update(true)
    expect(cellSize.value).toBe(WAVE_MESH_MINIMUM_CELL_METERS)
    // Laid on the plane's frame: sea level under the anchor.
    expect(mesh.mesh.matrix.elements[12]).toBeCloseTo(6378137, 3)
    mesh.update(false)
    expect(mesh.mesh.visible).toBe(false)
    expect(mesh.active.value).toBe(0)
    surface.cameraHeightAboveSeaMeters = WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS + 1
    mesh.update(true)
    expect(mesh.mesh.visible).toBe(false)
    const cpu = laidSurface(30, { backend: { isWebGLBackend: true } } as unknown as WebGPURenderer)
    const cpuMesh = new WaveMesh(cpu, shade)

    cpuMesh.update(true)
    expect(cpuMesh.mesh.visible).toBe(false)
  })
})
