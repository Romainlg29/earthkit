import { Vector2, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { Water } from '../src/Water.js'
import { WaveField } from '../src/waves/WaveField.js'
import { WaveMesh } from '../src/waves/WaveMesh.js'
import { WaveProbe } from '../src/waves/WaveProbe.js'
import { WaveProbePool, WaveProbeSlots } from '../src/waves/WaveProbePool.js'
import { earthCenteredFromGeographic, geodeticLatitudeAndHeight, WaveSurface } from '../src/waves/WaveSurface.js'
import { laidSurface, openOcean, shade, webgpu } from './helpers/meshFixtures.js'

describe('wave seed and time', () => {
  it('draws another sea for another seed, and the same one back', () => {
    const field = new WaveField({ seed: 1 })

    field.setSeaState(openOcean)
    field.update(5)
    const first = Array.from(field.cascades[1]!.slopes)
    const version = field.seaStateVersion

    field.setSeed(2)
    expect(field.seed).toBe(2)
    expect(field.seaStateVersion).not.toBe(version)
    field.update(5)
    expect(Array.from(field.cascades[1]!.slopes)).not.toEqual(first)
    field.setSeed(1)
    field.update(5)
    expect(Array.from(field.cascades[1]!.slopes)).toEqual(first)
  })

  it('takes a seed and a clock from the water settings', () => {
    const water = new Water({ waveSeed: 42 })

    expect(water.waveSurface.seed).toBe(42)
    expect(water.state.waveSeed).toBe(42)
    expect(() => water.setSettings({ waveSeed: 1.5 })).toThrow(/integer/)
    water.waveSurface.timeSeconds = 120
    expect(water.waveSurface.timeSeconds).toBe(120)
    expect(() => (water.waveSurface.timeSeconds = Number.NaN)).toThrow(/finite/)
  })
})

describe('WaveProbeSlots', () => {
  it('gives each probe its own range, reuses freed ones first fit, merges neighbours and shortens the end', () => {
    const slots = new WaveProbeSlots()

    expect([slots.allocate(4), slots.allocate(4), slots.allocate(2), slots.allocate(4)]).toEqual([0, 4, 8, 10])
    expect(slots.extent).toBe(14)
    slots.free(4, 4)
    // Too small for 6: at the end.
    expect(slots.allocate(6)).toBe(14)
    expect(slots.allocate(3)).toBe(4)
    expect(slots.allocate(1)).toBe(7)
    slots.free(0, 4)
    slots.free(8, 2)
    slots.free(4, 3)
    slots.free(7, 1)
    // 0 to 10 freed, in pieces: one range again.
    expect(slots.allocate(10)).toBe(0)
    slots.free(14, 6)
    expect(slots.extent).toBe(14)
    slots.free(0, 10)
    slots.free(10, 4)
    // All freed: empty, from the start again.
    expect(slots.extent).toBe(0)
    expect(slots.allocate(16)).toBe(0)
    expect(() => slots.allocate(0)).toThrow(/whole number/)
  })
})

describe('WaveProbe', () => {
  it('places geographic points on the plane under the camera', () => {
    const point = earthCenteredFromGeographic(0.001, 0.002, 12, new Vector3())
    const { latitude, height } = geodeticLatitudeAndHeight(point)

    expect((latitude * 180) / Math.PI).toBeCloseTo(0.002, 9)
    expect(height).toBeCloseTo(12, 6)
    const surface = laidSurface(30)
    const plane = surface.planePosition(point, new Vector2())!

    // At the equator and the prime meridian, east is +y and north +z.
    expect(plane.x).toBeCloseTo(111.32, 1)
    expect(plane.y).toBeCloseTo(221.15, 0)
    expect(new WaveSurface().planePosition(point, new Vector2())).toBeNull()
  })

  it("puts the plane's origin at sea level under the camera, not at the camera (for the sun shadows)", () => {
    const surface = laidSurface(800)
    const origin = surface.planeOrigin(new Vector3())!

    expect(origin.x).toBeCloseTo(6378137, 3)
    expect(Math.hypot(origin.y, origin.z)).toBeCloseTo(0, 6)
    // East and north turned to ECEF: at the equator and the prime meridian, +y and +z.
    expect(
      surface
        .planeDirectionToEarth(new Vector3(1, 0, 0))
        .toArray()
        .map(value => Math.round(value)),
    ).toEqual([0, 1, 0])
    expect(new WaveSurface().planeOrigin(new Vector3())).toBeNull()
  })
})

describe('WaveProbe, the read-back', () => {
  it('reads the GPU back into heights and normals at each point', async () => {
    const readings = new Float32Array(16)

    // Point 0: 1.5 m up, sloping up eastwards. Point 1: not written yet. Point 2: on land, 12 m up.
    readings.set([1.5, 0.2, 0, 1], 0)
    readings.set([12, 0, 0, 2], 8)
    const renderer = webgpu({ getArrayBufferAsync: vi.fn(() => Promise.resolve(readings.buffer)) })
    const surface = laidSurface(30, renderer)

    surface.seaLevelMeters = 2
    const mesh = new WaveMesh(surface, shade)

    mesh.update(true)
    const probe = new WaveProbe(surface, mesh, { capacity: 4 })

    probe.setPoints([
      [0.001, 0],
      [0.002, 0],
      [0.003, 0],
    ])
    expect(probe.samples.map(sample => sample.ready)).toEqual([false, false, false])
    probe.update(renderer)
    // One reading in flight at a time.
    probe.update(renderer)
    expect(renderer.getArrayBufferAsync).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(probe.samples[0]!.ready).toBe(true))
    const [sample, unwritten] = probe.samples

    expect(sample!.waveHeightMeters).toBeCloseTo(1.5, 6)
    expect(sample!.heightMeters).toBeCloseTo(3.5, 6)
    expect(sample!.normal.x).toBeCloseTo(-0.2 / Math.hypot(0.2, 1), 4)
    expect(sample!.normal.z).toBeCloseTo(1 / Math.hypot(0.2, 1), 4)
    expect(sample!.onWater).toBe(true)
    expect(unwritten!.ready).toBe(false)
    expect(probe.samples[2]).toMatchObject({ onWater: false, waveHeightMeters: 12, ready: true })
    const targets = (probe as unknown as { pool: WaveProbePool }).pool.targets!

    expect(targets[0]).toBeCloseTo(111.32, 1)
    probe.dispose()
  })
})

describe('WaveProbe, a shared dispatch', () => {
  it('shares one dispatch and one read-back among the probes of a pool, each reading its own slots', async () => {
    let resolve: (buffer: ArrayBuffer) => void = () => {}
    const renderer = webgpu({
      getArrayBufferAsync: vi.fn(
        () =>
          new Promise<ArrayBuffer>(done => {
            resolve = done
          }),
      ),
    })
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)

    mesh.update(true)
    const pool = new WaveProbePool(surface, mesh)
    const first = new WaveProbe(surface, mesh, { capacity: 4 }, undefined, pool)
    const second = new WaveProbe(surface, mesh, { capacity: 4 }, undefined, pool)
    const idle = new WaveProbe(surface, mesh, { capacity: 2 }, undefined, pool)

    expect(first.computeNode).toBe(second.computeNode)
    first.setPoints([[0.001, 0]])
    second.setPoints([
      [0.002, 0],
      [0.003, 0],
    ])
    const compute = vi.mocked(renderer.compute)
    const computed = compute.mock.calls.length

    pool.update(renderer)
    // Every probe of the frame in one: the probe's own update is the pool's.
    first.update(renderer)
    second.update(renderer)
    expect(compute.mock.calls.length - computed).toBe(1)
    expect(renderer.getArrayBufferAsync).toHaveBeenCalledTimes(1)
    // Second's slots follow first's four; idle has no points and is skipped.
    expect(pool.targets![8]).toBeCloseTo(222.64, 1)
    // A probe added while the reading is in flight: the buffers grow, the old ones are read and then freed.
    const late = new WaveProbe(surface, mesh, { capacity: 8 }, undefined, pool)

    expect(pool.targets!.length).toBe(2 * 32)
    const readings = new Float32Array(10 * 4)

    readings.set([0.5, 0, 0, 1], 0)
    readings.set([1.5, 0, 0, 1], 16)
    readings.set([2.5, 0, 0, 2], 20)
    resolve(readings.buffer)
    await vi.waitFor(() => expect(second.samples[1]!.ready).toBe(true))
    expect(first.samples[0]!.waveHeightMeters).toBeCloseTo(0.5, 6)
    expect(second.samples.map(sample => sample.waveHeightMeters)).toEqual([1.5, 2.5])
    expect(second.samples[1]!.onWater).toBe(false)
    // Disposed with a reading in flight: it never lands, and its slots go to the next probe.
    pool.update(renderer)
    expect(renderer.getArrayBufferAsync).toHaveBeenCalledTimes(2)
    first.dispose()
    const next = new WaveProbe(surface, mesh, { capacity: 4 }, undefined, pool)

    expect((next as unknown as { offset: number }).offset).toBe(0)
    next.setPoints([[0.004, 0]])
    resolve(new Float32Array(20 * 4).fill(1).buffer)
    await vi.waitFor(() => expect(second.samples[0]!.waveHeightMeters).toBe(1))
    expect(next.samples[0]!.ready).toBe(false)
    for (const probe of [second, idle, late, next]) probe.dispose()

    pool.dispose()
    expect(pool.computeNode).toBeNull()
  })
})

describe('WaveProbe, moving points', () => {
  it('keeps reading points that move a little every frame (a moving boat), and starts afresh when they jump or change in number', async () => {
    const readings = new Float32Array([0.8, 0, 0, 1])
    let resolve: (buffer: ArrayBuffer) => void = () => {}
    const renderer = webgpu({
      getArrayBufferAsync: vi.fn(
        () =>
          new Promise<ArrayBuffer>(done => {
            resolve = done
          }),
      ),
    })
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)

    mesh.update(true)
    const probe = new WaveProbe(surface, mesh, { capacity: 2 })

    probe.setPoints([[0.001, 0]])
    probe.update(renderer)
    // Moved while its reading is in flight: the reading still lands.
    probe.setPoints([[0.00105, 0]])
    resolve(readings.buffer)
    await vi.waitFor(() => expect(probe.samples[0]!.ready).toBe(true))
    expect(probe.samples[0]!.waveHeightMeters).toBeCloseTo(0.8, 6)
    // Moved again: the last reading stays until the next.
    probe.setPoints([[0.0011, 0]])
    expect(probe.samples[0]!.ready).toBe(true)
    // Moved far (a teleport, about 1 km): no stale reading.
    probe.setPoints([[0.01, 0]])
    expect(probe.samples[0]!.ready).toBe(false)
    probe.setPoints([
      [0.01, 0],
      [0.002, 0],
    ])
    expect(probe.samples.map(sample => sample.ready)).toEqual([false, false])
    probe.dispose()
  })
})

describe('WaveProbe, a flat sea', () => {
  it('reports a flat sea without the GPU path, and refuses more points than it holds', () => {
    const surface = laidSurface(30, { backend: { isWebGLBackend: true } } as unknown as WebGPURenderer)

    surface.seaLevelMeters = -1
    const water = new Water()
    const probe = new WaveProbe(surface, new WaveMesh(surface, shade), { capacity: 1 })

    expect(() =>
      probe.setPoints([
        [0, 0],
        [1, 0],
      ]),
    ).toThrow(/capacity/)
    probe.setPoints([[0, 0]])
    const target: { renderer?: WebGPURenderer } = {}

    probe.update(target.renderer)
    expect(probe.samples[0]).toMatchObject({ heightMeters: -1, waveHeightMeters: 0, ready: true })
    expect(probe.samples[0]!.normal.toArray()).toEqual([0, 0, 1])
    probe.dispose()
    expect(() => probe.setPoints([])).toThrow(/disposed/)
    // The plugin's probes stop with it.
    const owned = water.createProbe()
    const dispose = vi.spyOn(owned, 'dispose')

    water.dispose()
    expect(dispose).toHaveBeenCalled()
  })
})
