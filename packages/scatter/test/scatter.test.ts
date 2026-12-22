import { InstancedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { resolveScatterSettings, Scatter } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

describe('Scatter', () => {
  it('places objects on flat ground, on the surface, upright, with only a geometry', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 20 })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.settle(camera)
    const [mesh] = harness.meshes()

    expect(mesh).toBeInstanceOf(InstancedMesh)
    // About one per 20 m cell over 2 km × 2 km, less the cells dropped by latitude (cos 0.7): 7,650, all drawn up close.
    const inspection = scatter.inspect()

    expect(inspection.instances).toBeGreaterThan(7000)
    expect(inspection.instances).toBeLessThan(8300)
    expect(inspection.instancesDrawn).toBe(inspection.instances)
    expect(mesh!.visible).toBe(true)

    // Every object stands on the tile's surface, its +y up.
    const matrix = mesh!.matrix.clone()
    const instance = new Float32Array(16)

    for (const index of [0, 100, mesh!.count - 1]) {
      instance.set(mesh!.instanceMatrix.array.subarray(index * 16, index * 16 + 16))
      const origin = new Vector3(instance[12], instance[13], instance[14]).applyMatrix4(matrix)
      // Height above the tile's centre along its up: the Earth's curve drops at most 0.2 m over the tile.
      const height = origin.clone().sub(tile.center).dot(up(0.1, 0.7))

      expect(Math.abs(height)).toBeLessThan(0.5)
      const yAxis = new Vector3(instance[4], instance[5], instance[6]).normalize()

      expect(yAxis.dot(origin.clone().normalize())).toBeGreaterThan(0.99)
    }

    harness.dispose()
    expect(scatter.inspect().tiles).toBe(0)
  })
})

describe('Scatter, distance and slopes', () => {
  it('draws fewer objects from farther away, and none past the maximum distance', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({
      geometry,
      createWorker: null,
      name: 'trees',
      patchCoverage: 1,
      density: 1,
      spacingMeters: 20,
      fullDensityDistanceMeters: 100,
      maximumDistanceMeters: 20_000,
    })

    scatter.install(harness.context)
    const above = (meters: number) => tile.center.clone().add(up(0.1, 0.7).multiplyScalar(meters))

    harness.settle(above(50))
    const near = scatter.inspect().instancesDrawn

    harness.run(above(3000))
    const far = scatter.inspect().instancesDrawn

    expect(far).toBeGreaterThan(0)
    expect(far).toBeLessThan(near / 20)
    harness.run(above(25_000))
    expect(scatter.inspect().instancesDrawn).toBe(0)
  })
})

describe('Scatter, sea and slopes', () => {
  it("keeps the default slopes off steep ground, and slopes of the app's own on it", () => {
    const tile = createTile(300, 50)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(100))
    const trees = createHarness([tile])
    const conifers = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1 })

    conifers.install(trees.context)
    trees.settle(camera)
    expect(conifers.inspect().instances).toBe(0)
    const boulders = createHarness([tile])
    const rocks = new Scatter({
      geometry,
      createWorker: null,
      name: 'rocks',
      spacingMeters: 12,
      density: 0.35,
      slopeDegrees: [12, 65],
      alignToSurface: 1,
      patchCoverage: 1,
    })

    rocks.install(boulders.context)
    boulders.settle(camera)
    expect(rocks.inspect().instances).toBeGreaterThan(1000)
  })

  it('keeps out of the sea, places again when a rule changes, and hides on the flat map', () => {
    const sea = createTile(0, 0)
    const harness = createHarness([sea])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1 })

    scatter.install(harness.context)
    const camera = sea.center.clone().add(up(0.1, 0.7).multiplyScalar(100))

    harness.settle(camera)
    expect(scatter.inspect().instances).toBe(0)
    scatter.setSettings({ patchCoverage: 1, elevationMeters: [-10, 100], spacingMeters: 40 })
    harness.settle(camera)
    expect(scatter.inspect().instances).toBeGreaterThan(1000)
    harness.run(camera, 0.5)
    expect(harness.meshes().every(mesh => !mesh.visible) || !harness.meshes()[0]!.parent!.visible).toBe(true)
  })
})

describe('Scatter, elevation and removal', () => {
  it("lifts the objects with the terrain's exaggeration, by their height", () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, spacingMeters: 40 })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(100))

    harness.settle(camera)
    const mesh = harness.meshes()[0]!
    const before = new Vector3().fromArray(mesh.instanceMatrix.array as Float32Array, 12)

    harness.terrain.exaggeration = 2
    harness.run(camera)
    const after = new Vector3().fromArray(mesh.instanceMatrix.array as Float32Array, 12)

    // Exaggeration 2 draws the ground 300 m higher here: the object rises with it, along the up.
    expect(after.clone().sub(before).dot(up(0.1, 0.7))).toBeCloseTo(300, 0)
  })

  it('places a tile again when terrain edits move its ground', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, spacingMeters: 40 })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(100))

    harness.settle(camera)
    const firstObject = () => new Vector3().fromArray(harness.meshes()[0]!.instanceMatrix.array as Float32Array, 12)
    const before = firstObject()
    const positions = tile.mesh.geometry.getAttribute('position')
    const lift = up(0.1, 0.7).multiplyScalar(50)

    for (let vertex = 0; vertex < positions.count; vertex++) {
      positions.setXYZ(vertex, positions.getX(vertex) + lift.x, positions.getY(vertex) + lift.y, positions.getZ(vertex) + lift.z)
    }

    positions.needsUpdate = true
    harness.settle(camera)
    expect(firstObject().sub(before).dot(up(0.1, 0.7))).toBeCloseTo(50, 0)
    expect(scatter.inspect().tiles).toBe(1)
  })

  it('drops a tile when the terrain disposes it', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, spacingMeters: 40 })

    scatter.install(harness.context)
    harness.settle(tile.center.clone().add(up(0.1, 0.7).multiplyScalar(100)))
    expect(scatter.inspect().tiles).toBe(1)
    let disposed = false

    geometry.addEventListener('dispose', () => (disposed = true))
    harness.meshes()[0]!.geometry.addEventListener('dispose', () => (disposed = true))
    harness.listeners.get('dispose-model')!({ tile: tile.tile })
    expect(scatter.inspect().tiles).toBe(0)
    expect(harness.meshes()).toHaveLength(0)
    // No geometry holding the object's attributes, shared by every tile, is disposed (that frees their GPU buffers).
    expect(disposed).toBe(false)
    expect(geometry.getAttribute('position')).toBeDefined()
  })
})

describe('resolveScatterSettings', () => {
  it('overrides the defaults with what is passed, and ignores undefined', () => {
    const settings = resolveScatterSettings({ density: 0.9, seed: undefined })

    expect(settings.density).toBe(0.9)
    expect(settings.seed).toBe(1)
    expect(settings.spacingMeters).toBe(7)
  })

  it('names the setting and the fix in its errors', () => {
    expect(() => resolveScatterSettings({ density: 2 })).toThrow('density must be between 0 and 1')
    expect(() => resolveScatterSettings({ slopeDegrees: [40, 10] })).toThrow('slopeDegrees must be [minimum, maximum]')
    expect(() => resolveScatterSettings({ spacingMeters: 0 })).toThrow('spacingMeters must be a number above 0')
    expect(() => new Scatter({} as never)).toThrow('geometry is required')
  })
})
