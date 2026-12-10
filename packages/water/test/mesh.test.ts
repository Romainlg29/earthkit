import type { Color, OrthographicCamera, RenderTarget } from 'three'
import { DoubleSide, Frustum, Group, Matrix4, PerspectiveCamera, Vector2, Vector3 } from 'three'
import { vec3 } from 'three/tsl'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { Water } from '../src/Water.js'
import type { SeaStateOptions } from '../src/waves/spectrum.js'
import { WaveField } from '../src/waves/WaveField.js'
import {
  createRings,
  lookAhead,
  shallowsWeightAt,
  WATER_INDEX_OF_REFRACTION,
  WAVE_MESH_LOOK_AHEAD_HEIGHTS,
  WAVE_MESH_LOOK_AHEAD_SHARE,
  WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS,
  WAVE_MESH_MINIMUM_CELL_METERS,
  WAVE_MESH_SHALLOWS_FADE_SECONDS,
  WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS,
  WaveMesh,
  type WaveMeshBlock,
} from '../src/waves/WaveMesh.js'
import { WaveProbe } from '../src/waves/WaveProbe.js'
import { WaveProbePool, WaveProbeSlots } from '../src/waves/WaveProbePool.js'
import { earthCenteredFromGeographic, geodeticLatitudeAndHeight, WaveSurface } from '../src/waves/WaveSurface.js'

const openOcean: SeaStateOptions = { windSpeedMetersPerSecond: 10, windDirectionDegrees: 270, fetchKilometers: 300, temperatureCelsius: 15, salinityPartsPerThousand: 35 }
const webgpu = (extra: object = {}) => ({ backend: { isWebGPUBackend: true }, compute: vi.fn(), ...extra }) as unknown as WebGPURenderer

/** A surface laid under a camera `heightMeters` over the sea at longitude 0, latitude 0, on the GPU path. */
const laidSurface = (heightMeters: number, renderer: WebGPURenderer = webgpu()): WaveSurface => {
  const surface = new WaveSurface()
  surface.setSeaState(openOcean)
  const earth = new Group()
  earth.updateMatrixWorld()
  const camera = new PerspectiveCamera()
  camera.position.set(6378137 + heightMeters, 0, 0)
  camera.updateMatrixWorld()
  surface.update(0.016, camera, earth, renderer)
  return surface
}

const shade = () => ({ color: undefined as never, roughness: undefined as never })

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

describe('wave mesh culling', () => {
  /** A mesh laid 30 m over the sea at longitude 0, latitude 0, updated for a camera looking towards `east`, `north` and `up`. */
  const culledFor = (east: number, north: number, up: number, heightMeters = 30) => {
    const renderer = webgpu()
    const surface = new WaveSurface()
    surface.setSeaState(openOcean)
    const earth = new Group()
    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera(50, 1, 0.1, 100_000)
    // In ECEF there, up is +x, east +y and north +z.
    camera.position.set(6378137 + heightMeters, 0, 0)
    camera.up.set(1, 0, 0)
    camera.lookAt(camera.position.x + up, east, north)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth, renderer)
    const mesh = new WaveMesh(surface, shade)
    earth.add(mesh.mesh)
    mesh.update(true, { renderer, terrain: null, earth, camera })
    const geometry = mesh.mesh.geometry
    const blocks = geometry.userData.blocks as WaveMeshBlock[]
    const drawn = (block: WaveMeshBlock) => geometry.groups.some(group => block.start >= group.start && block.start < group.start + group.count)
    return { mesh, geometry, blocks, drawn, camera }
  }

  /** How far north of the plane's anchor a block reaches, metres, as its ring snaps. */
  const northEdge = (mesh: WaveMesh, block: WaveMeshBlock): number => {
    const cell = (mesh as unknown as { cellSize: { value: number } }).cellSize.value * 2 ** block.level
    return Math.floor(mesh.centre.value.y / (2 * cell)) * 2 * cell + block.maximumY * cell
  }

  it('skips the blocks behind the camera and keeps those it looks at', () => {
    const north = culledFor(0, 1000, 0)
    expect(north.mesh.mesh.visible).toBe(true)
    // The finest ring lies ahead, in view.
    for (const block of north.blocks.filter(block => block.level === 0)) expect(north.drawn(block)).toBe(true)
    // Well behind the camera (south of it), nothing.
    const behind = north.blocks.filter(block => northEdge(north.mesh, block) < -1000)
    expect(behind.length).toBeGreaterThan(0)
    for (const block of behind) expect(north.drawn(block)).toBe(false)
    const drawnCount = north.geometry.groups.reduce((sum, group) => sum + group.count, 0)
    expect(drawnCount).toBeLessThan(north.geometry.getIndex()!.count)
    expect(drawnCount).toBeGreaterThan(0)
    // Looking south instead: those blocks come into view.
    const south = culledFor(0, -1000, 0)
    expect(behind.some(block => south.drawn(block))).toBe(true)
  })

  it('never skips a block whose sea is in view, from low or high, looking level or down', () => {
    const point = new Vector3()
    const frustum = new Frustum()
    for (const [heightMeters, up] of [[30, 0], [30, -1000], [1300, -200], [1300, -2000]] as const) {
      const { mesh, blocks, drawn, camera } = culledFor(0, 1000, up, heightMeters)
      frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      const world = mesh.mesh.matrix.clone().premultiply(mesh.mesh.parent!.matrixWorld)
      const curvature = (mesh as unknown as { curvature: { value: number } }).curvature.value
      const cellSize = (mesh as unknown as { cellSize: { value: number } }).cellSize.value
      let seen = 0
      for (const block of blocks) {
        const cell = cellSize * 2 ** block.level
        const centreX = Math.floor(mesh.centre.value.x / (2 * cell)) * 2 * cell
        const centreY = Math.floor(mesh.centre.value.y / (2 * cell)) * 2 * cell
        let inView = false
        // The block's flat sea, bent with the Earth, sampled every few cells.
        for (let x = block.minimumX; x <= block.maximumX && !inView; x += 2) {
          for (let y = block.minimumY; y <= block.maximumY && !inView; y += 2) {
            const east = centreX + x * cell
            const north = centreY + y * cell
            inView = frustum.containsPoint(point.set(east, north, -(east * east + north * north) * curvature).applyMatrix4(world))
          }
        }
        if (!inView) continue
        seen++
        expect(drawn(block), `level ${block.level} block at ${block.minimumX}, ${block.minimumY}, ${heightMeters} m up`).toBe(true)
      }
      expect(seen).toBeGreaterThan(0)
    }
  })

  it('merges adjacent blocks in view into one group', () => {
    const { geometry, blocks, drawn } = culledFor(1000, 0, -1000)
    const groups = geometry.groups
    expect(groups.length).toBeGreaterThan(0)
    expect(groups.length).toBeLessThan(blocks.filter(drawn).length)
    for (let index = 1; index < groups.length; index++) {
      // Runs never touch: adjacent ones were merged.
      expect(groups[index]!.start).toBeGreaterThan(groups[index - 1]!.start + groups[index - 1]!.count)
    }
    // Each group is a whole run of blocks.
    for (const group of groups) {
      const covered = blocks.filter(block => block.start >= group.start && block.start < group.start + group.count)
      expect(covered.reduce((sum, block) => sum + block.count, 0)).toBe(group.count)
    }
  })
})

describe('lookAhead', () => {
  it('centres the rings ahead along the view, never past a few camera heights, and under a camera looking down', () => {
    const camera = new Vector2(100, -50)
    const target = new Vector2()
    // Looking east, 45° down from 10 m: the view meets the sea 10 m ahead.
    lookAhead(camera, new Vector3(1, 0, -1).normalize(), 10, target)
    expect(target.x).toBeCloseTo(100 + 10 * WAVE_MESH_LOOK_AHEAD_SHARE, 9)
    expect(target.y).toBeCloseTo(-50, 9)
    // Looking north at the horizon: as far as the bottom of the view allows.
    lookAhead(camera, new Vector3(0, 1, 0), 10, target)
    expect(target.y).toBeCloseTo(-50 + 10 * WAVE_MESH_LOOK_AHEAD_HEIGHTS, 9)
    lookAhead(camera, new Vector3(0, 0, -1), 10, target)
    expect(target.equals(camera)).toBe(true)
  })
})

describe('wave mesh material', () => {
  it('reflects as water does, and glows with the light its shading scatters', () => {
    const plain = new WaveMesh(laidSurface(30), shade)
    expect(plain.material.ior).toBe(WATER_INDEX_OF_REFRACTION)
    expect(plain.material.metalness).toBe(0)
    // Both sides: a crest over the camera shows its underside rather than a hole.
    expect(plain.material.side).toBe(DoubleSide)
    const glow = vec3(0, 0.1, 0.2)
    let seen: Parameters<ConstructorParameters<typeof WaveMesh>[1]>[2] | undefined
    const glowing = new WaveMesh(laidSurface(30), (_waves, _ground, view) => {
      seen = view
      return { ...shade(), emissive: glow }
    })
    expect(glowing.material.emissiveNode).not.toBeNull()
    expect(seen?.significantWaveHeightMeters).toBe(glowing.significantWaveHeightMeters)
  })
})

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

  it('puts the plane\'s origin at sea level under the camera, not at the camera (for the sun shadows)', () => {
    const surface = laidSurface(800)
    const origin = surface.planeOrigin(new Vector3())!
    expect(origin.x).toBeCloseTo(6378137, 3)
    expect(Math.hypot(origin.y, origin.z)).toBeCloseTo(0, 6)
    // East and north turned to ECEF: at the equator and the prime meridian, +y and +z.
    expect(surface.planeDirectionToEarth(new Vector3(1, 0, 0)).toArray().map(value => Math.round(value))).toEqual([0, 1, 0])
    expect(new WaveSurface().planeOrigin(new Vector3())).toBeNull()
  })

  it('reads the GPU back into heights and normals at each point', async () => {
    const readings = new Float32Array(16)
    // Point 0: 1.5 m up, sloping up eastwards. Point 1: not written yet. Point 2: on land, 12 m up.
    readings.set([1.5, 0.2, 0, 1], 0)
    readings.set([12, 0, 0, 2], 8)
    const renderer = webgpu({ getArrayBufferAsync: vi.fn(async () => readings.buffer) })
    const surface = laidSurface(30, renderer)
    surface.seaLevelMeters = 2
    const mesh = new WaveMesh(surface, shade)
    mesh.update(true)
    const probe = new WaveProbe(surface, mesh, { capacity: 4 })
    probe.setPoints([
      { longitudeDegrees: 0.001, latitudeDegrees: 0 },
      { longitudeDegrees: 0.002, latitudeDegrees: 0 },
      { longitudeDegrees: 0.003, latitudeDegrees: 0 },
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

  it('shares one dispatch and one read-back among the probes of a pool, each reading its own slots', async () => {
    let resolve: (buffer: ArrayBuffer) => void = () => {}
    const renderer = webgpu({ getArrayBufferAsync: vi.fn(() => new Promise<ArrayBuffer>(done => (resolve = done))) })
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    mesh.update(true)
    const pool = new WaveProbePool(surface, mesh)
    const first = new WaveProbe(surface, mesh, { capacity: 4 }, undefined, pool)
    const second = new WaveProbe(surface, mesh, { capacity: 4 }, undefined, pool)
    const idle = new WaveProbe(surface, mesh, { capacity: 2 }, undefined, pool)
    expect(first.computeNode).toBe(second.computeNode)
    first.setPoints([{ longitudeDegrees: 0.001, latitudeDegrees: 0 }])
    second.setPoints([{ longitudeDegrees: 0.002, latitudeDegrees: 0 }, { longitudeDegrees: 0.003, latitudeDegrees: 0 }])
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
    next.setPoints([{ longitudeDegrees: 0.004, latitudeDegrees: 0 }])
    resolve(new Float32Array(20 * 4).fill(1).buffer)
    await vi.waitFor(() => expect(second.samples[0]!.waveHeightMeters).toBe(1))
    expect(next.samples[0]!.ready).toBe(false)
    for (const probe of [second, idle, late, next]) probe.dispose()
    pool.dispose()
    expect(pool.computeNode).toBeNull()
  })

  it('keeps reading points that move a little every frame (a moving boat), and starts afresh when they jump or change in number', async () => {
    const readings = new Float32Array([0.8, 0, 0, 1])
    let resolve: (buffer: ArrayBuffer) => void = () => {}
    const renderer = webgpu({ getArrayBufferAsync: vi.fn(() => new Promise<ArrayBuffer>(done => (resolve = done))) })
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    mesh.update(true)
    const probe = new WaveProbe(surface, mesh, { capacity: 2 })
    probe.setPoints([{ longitudeDegrees: 0.001, latitudeDegrees: 0 }])
    probe.update(renderer)
    // Moved while its reading is in flight: the reading still lands.
    probe.setPoints([{ longitudeDegrees: 0.00105, latitudeDegrees: 0 }])
    resolve(readings.buffer)
    await vi.waitFor(() => expect(probe.samples[0]!.ready).toBe(true))
    expect(probe.samples[0]!.waveHeightMeters).toBeCloseTo(0.8, 6)
    // Moved again: the last reading stays until the next.
    probe.setPoints([{ longitudeDegrees: 0.0011, latitudeDegrees: 0 }])
    expect(probe.samples[0]!.ready).toBe(true)
    // Moved far (a teleport, about 1 km): no stale reading.
    probe.setPoints([{ longitudeDegrees: 0.01, latitudeDegrees: 0 }])
    expect(probe.samples[0]!.ready).toBe(false)
    probe.setPoints([{ longitudeDegrees: 0.01, latitudeDegrees: 0 }, { longitudeDegrees: 0.002, latitudeDegrees: 0 }])
    expect(probe.samples.map(sample => sample.ready)).toEqual([false, false])
    probe.dispose()
  })

  it('reports a flat sea without the GPU path, and refuses more points than it holds', () => {
    const surface = laidSurface(30, { backend: { isWebGLBackend: true } } as unknown as WebGPURenderer)
    surface.seaLevelMeters = -1
    const water = new Water()
    const probe = new WaveProbe(surface, new WaveMesh(surface, shade), { capacity: 1 })
    expect(() => probe.setPoints([{ longitudeDegrees: 0, latitudeDegrees: 0 }, { longitudeDegrees: 1, latitudeDegrees: 0 }])).toThrow(/capacity/)
    probe.setPoints([{ longitudeDegrees: 0, latitudeDegrees: 0 }])
    probe.update(undefined)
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

describe('WaveDepthCache', () => {
  /** A terrain stand-in that records its draws and says where its ground is. */
  const fakeTerrain = (groundMeters: number | null = 0) => {
    return {
      visibleTilesVersion: 0,
      renderTiles: vi.fn(() => true),
      sampleElevation: vi.fn(() => groundMeters),
    }
  }

  it('draws the ground again only when the mesh moves, or now and then when tiles change', () => {
    const renderer = webgpu()
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    const terrain = fakeTerrain()
    const earth = new Group()
    const source = { renderer, terrain: terrain as never, earth }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    expect(mesh.ground.valid.value).toBe(1)
    // The shore pass follows each draw, in one submit: the cracks filled, seeds, the water's level and its six passes, the
    // jump flood's ten steps (768 texels), the ground, and the shore's blur across and down.
    expect((vi.mocked(renderer.compute).mock.lastCall![0] as unknown[]).length).toBe(22)
    expect(() => mesh.setSurf(-1, 8)).toThrow(/surf's height/)
    expect(() => mesh.setSurf(1, 0)).toThrow(/surf's period/)
    // Covers the outer ring: 2 × 48 of its 128 m cells.
    expect(mesh.ground.halfSizeMeters.value).toBe(48 * 128)
    expect(mesh.ground.target.width).toBe(96 * 8)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    // Tiles changed: not before the refresh interval.
    terrain.visibleTilesVersion++
    now.mockReturnValue(1900)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    now.mockReturnValue(2000)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Lower: finer cells, a smaller square, drawn at once.
    surface.cameraHeightMeters = 3
    surface.cameraHeightAboveSeaMeters = 3
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(3)
    expect(mesh.ground.halfSizeMeters.value).toBe(48 * 128 / 8)
    // Without a terrain nothing is known: the mesh lies at sea level over everything.
    mesh.update(true, { renderer, terrain: null, earth })
    expect(mesh.ground.valid.value).toBe(0)
    now.mockRestore()
  })

  it('draws the bathymetry with the ground, and again now and then when its tiles change', () => {
    const renderer = webgpu()
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    const terrain = fakeTerrain()
    const bathymetry = { terrain: fakeTerrain(), seaLevelMeters: 0 }
    const earth = new Group()
    const source = { renderer, terrain: terrain as never, earth, bathymetry: bathymetry as never }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(1)
    expect(mesh.ground.bathymetryValid.value).toBe(1)
    // Drawn at the cache's size into the terrain's target (copied out in between), cleared to nothing known with elevation
    // 0, so it filters weighted by what was drawn.
    expect((mesh.ground.seafloor.image as { width: number }).width).toBe(mesh.ground.texels)
    const call = bathymetry.terrain.renderTiles.mock.lastCall as unknown as [unknown, unknown, unknown, unknown, Color, number]
    expect(call[2]).toBe(mesh.ground.target)
    expect(call[4].getHex()).toBe(0)
    expect(call[5]).toBe(0)
    bathymetry.terrain.visibleTilesVersion++
    now.mockReturnValue(1500)
    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(1)
    now.mockReturnValue(2100)
    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Its tiles alone changing draw the terrain's again too (one view of the place for both).
    expect(terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Without it, nothing is known of it.
    mesh.update(true, { renderer, terrain: terrain as never, earth })
    expect(mesh.ground.bathymetryValid.value).toBe(0)
    now.mockRestore()
  })

  describe('scrolling', () => {
    // 768 texels across 12 288 m: 16 m a texel.
    const halfSizeMeters = 6144
    const texelMeters = 16

    /** A cache over a terrain that records each draw: the strip's size in the target and what its camera covers. */
    const scrollingCache = (bathymetry = false) => {
      const renderer = webgpu()
      const surface = laidSurface(30, renderer)
      const ground = new WaveMesh(surface, shade).ground
      const draws: { width: number; height: number; widthMeters: number; heightMeters: number; east: number; north: number }[] = []
      const record = (_renderer: unknown, camera: OrthographicCamera, target: RenderTarget) => {
        // The camera's place on the plane: its world matrix over the plane's frame (the earth's is the identity here).
        const local = new Matrix4().copy(surface.planeFrame).invert().multiply(camera.matrixWorld)
        const position = new Vector3().setFromMatrixPosition(local)
        draws.push({ width: target.viewport.z, height: target.viewport.w, widthMeters: camera.right - camera.left, heightMeters: camera.top - camera.bottom, east: position.x, north: position.y })
        return true
      }
      const terrain = { visibleTilesVersion: 0, exaggeration: 1, renderTiles: vi.fn(record) }
      const seafloor = bathymetry ? { terrain: { visibleTilesVersion: 0, exaggeration: 1, renderTiles: vi.fn(() => true) }, seaLevelMeters: 0 } : null
      const earth = new Group()
      const update = (east: number, north: number) => ground.update(renderer, terrain as never, earth, new Vector2(east, north), halfSizeMeters, seafloor as never)
      return { renderer, surface, ground, terrain, seafloor, draws, update }
    }
    const area = (draws: { width: number; height: number }[]) => draws.reduce((sum, draw) => sum + draw.width * draw.height, 0)

    it('draws only the strips a move uncovers, each from a camera over it alone', () => {
      const { renderer, ground, draws, update } = scrollingCache()
      update(0, 0)
      expect(draws).toHaveLength(1)
      expect(area(draws)).toBe(768 * 768)
      draws.length = 0
      // Two of the outer ring's cells east (16 texels): a column strip along the east edge.
      update(16 * texelMeters, 0)
      expect(draws).toEqual([{ width: 16, height: 768, widthMeters: 16 * texelMeters, heightMeters: 768 * texelMeters, east: halfSizeMeters + 8 * texelMeters, north: 0 }])
      // Copied out, then the shore pass over the whole square.
      const copy = vi.mocked(renderer.compute).mock.calls.at(-2)![0] as unknown as { count: number }
      expect(copy.count).toBe(16 * 768)
      expect((vi.mocked(renderer.compute).mock.lastCall![0] as unknown[]).length).toBe(22)
      draws.length = 0
      // South-west by 32 and 16 texels: an L, the columns along the west edge and the rows along the south edge between.
      update(-16 * texelMeters, -16 * texelMeters)
      expect(draws.map(({ width, height }) => [width, height])).toEqual([
        [32, 768],
        [768 - 32, 16],
      ])
      // The square now spans -6400 to 5888 m east, -6400 to 5888 m north; it spanned -5888 to 6400 m east, -6144 to 6144 m north.
      expect(draws[0]!.east).toBeCloseTo(-6400 + 16 * texelMeters, 6)
      expect(draws[1]!.east).toBeCloseTo((-5888 + 5888) / 2, 6)
      expect(draws[1]!.north).toBeCloseTo(-6400 + 8 * texelMeters, 6)
      expect(area(draws)).toBe(32 * 768 + 736 * 16)
      expect(ground.valid.value).toBe(1)
    })

    it('draws the whole square for a move longer than it, a plane laid again, or tiles changed', () => {
      const { surface, terrain, seafloor, draws, update } = scrollingCache(true)
      const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
      update(0, 0)
      draws.length = 0
      update(768 * texelMeters, 0)
      expect(area(draws)).toBe(768 * 768)
      draws.length = 0
      update(768 * texelMeters, 16 * texelMeters)
      expect(area(draws)).toBe(768 * 16)
      // The bathymetry draws the same strips, after the terrain's.
      expect(seafloor!.terrain.renderTiles).toHaveBeenCalledTimes(3)
      draws.length = 0
      surface.anchorVersion++
      update(768 * texelMeters, 32 * texelMeters)
      expect(area(draws)).toBe(768 * 768)
      draws.length = 0
      // Tiles changed and the interval passed: whole, even with a move.
      terrain.visibleTilesVersion++
      now.mockReturnValue(3000)
      update(768 * texelMeters, 48 * texelMeters)
      expect(area(draws)).toBe(768 * 768)
      // Nothing changed: nothing drawn.
      draws.length = 0
      update(768 * texelMeters, 48 * texelMeters)
      expect(draws).toHaveLength(0)
      now.mockRestore()
    })

    it('keeps each point of the plane in the same texel as it scrolls, its edges on whole texels', () => {
      const { ground, update } = scrollingCache()
      // Off the texel grid: laid on it.
      update(5, -3)
      expect(ground.centre.value.x).toBe(0)
      expect(ground.centre.value.y).toBe(0)
      const point = new Vector2(1234.5, -2345.25)
      const before = new Vector2()
      const after = new Vector2()
      expect(ground.texelOf(point, before)).toBe(true)
      // The texel is the point's on the plane, modulo the square: whichever way the square scrolls.
      expect(before.x).toBe(((Math.floor(point.x / texelMeters) % 768) + 768) % 768)
      expect(before.y).toBe(((Math.floor(point.y / texelMeters) % 768) + 768) % 768)
      update(48 * texelMeters, -80 * texelMeters)
      expect(ground.texelOf(point, after)).toBe(true)
      expect(after).toEqual(before)
      // The square's corner moved with it, in the wrapping textures too.
      expect(ground.originColumn.value).toBe((48 - 384 + 768) % 768)
      expect(ground.originRow.value).toBe(-80 - 384 + 768)
      // Out of the square: unknown.
      expect(ground.texelOf(new Vector2(-halfSizeMeters - 1, 0), after)).toBe(false)
    })
  })

  it('sizes the mesh by the camera height over the ground drawn under it, a lake below sea level included', () => {
    const surface = laidSurface(30)
    surface.cameraHeightMeters = -400
    surface.cameraHeightAboveSeaMeters = -400
    const mesh = new WaveMesh(surface, shade)
    const cellSize = (mesh as unknown as { cellSize: { value: number } }).cellSize
    // 30 m over the Dead Sea's surface at -430 m.
    mesh.update(true, { renderer: webgpu(), terrain: fakeTerrain(-430) as never, earth: new Group() })
    expect(mesh.mesh.visible).toBe(true)
    expect(cellSize.value).toBe(1 / 4)
    // 3 m over a sea whose seafloor the terrain draws 2 km down: by the sea's level.
    surface.cameraHeightMeters = 3
    surface.cameraHeightAboveSeaMeters = 3
    mesh.update(true, { renderer: webgpu(), terrain: fakeTerrain(-2000) as never, earth: new Group() })
    expect(mesh.mesh.visible).toBe(true)
    expect(cellSize.value).toBe(1 / 32)
  })
})
