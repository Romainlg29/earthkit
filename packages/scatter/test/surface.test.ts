import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { Scatter } from '../src/index.js'
import { createHarness, ecef, geometry, up } from './harness.js'

const WEST = 0.1
const SOUTH = 0.7
const SIZE = 1000 / 6_371_000
const GROUND_METERS = 300
const ROOF_METERS = 320

/**
 * The app's own mesh, with no terrain attributes: ground 1 km wide at 300 m with a flat roof 20 m above its middle third
 * (a building with no walls), in one geometry, positions about its centre.
 */
const createModel = (): { surface: Group; mesh: Mesh; center: Vector3 } => {
  const center = ecef(WEST + SIZE / 2, SOUTH + SIZE / 2, GROUND_METERS)
  const positions: number[] = []
  const indices: number[] = []
  const quad = ([west, south, east, north]: readonly [number, number, number, number], height: number): void => {
    const first = positions.length / 3

    for (const [longitude, latitude] of [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ] as const) {
      const point = ecef(longitude, latitude, height).sub(center)

      positions.push(point.x, point.y, point.z)
    }

    indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }

  quad([WEST, SOUTH, WEST + SIZE, SOUTH + SIZE], GROUND_METERS)
  quad([WEST + SIZE / 3, SOUTH + SIZE / 3, WEST + (2 * SIZE) / 3, SOUTH + (2 * SIZE) / 3], ROOF_METERS)
  const model = new BufferGeometry()

  model.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  model.setIndex(indices)
  const mesh = new Mesh(model)

  mesh.position.copy(center)
  const surface = new Group()

  surface.add(mesh)
  surface.updateMatrixWorld(true)

  return { surface, mesh, center }
}

/** Each placed object's height above the ellipsoid, about: along up from the model's centre, plus the ground's height. */
const heights = (meshes: ReturnType<ReturnType<typeof createHarness>['meshes']>, center: Vector3): number[] => {
  const normal = up(WEST + SIZE / 2, SOUTH + SIZE / 2)
  const result: number[] = []
  const instance = new Matrix4()

  for (const mesh of meshes) {
    for (let index = 0; index < mesh.instanceMatrix.count; index++) {
      instance.fromArray(mesh.instanceMatrix.array, index * 16).premultiply(mesh.matrix)
      const origin = new Vector3().setFromMatrixPosition(instance)

      result.push(GROUND_METERS + origin.sub(center).dot(normal))
    }
  }

  return result
}

describe('Scatter on a surface', () => {
  it("places objects on the app's mesh instead of the terrain, on the highest of its triangles", () => {
    const { surface, center } = createModel()
    // No terrain tiles at all: the surface is enough.
    const harness = createHarness([])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'grass', patchCoverage: 1, density: 1, spacingMeters: 20, surface })

    scatter.install(harness.context)
    const camera = center.clone().add(up(WEST, SOUTH).multiplyScalar(200))

    harness.settle(camera)
    const placed = heights(harness.meshes(), center)

    // About one per 20 m cell over 1 km × 1 km less cos(0.7): 1,900.
    expect(placed.length).toBeGreaterThan(1600)
    expect(placed.length).toBeLessThan(2100)
    // On the ground or on the roof (a ninth of the area), never between (the Earth's curve drops 0.05 m over 1 km).
    const onRoof = placed.filter(height => Math.abs(height - ROOF_METERS) < 0.5).length
    const onGround = placed.filter(height => Math.abs(height - GROUND_METERS) < 0.5).length

    expect(onRoof + onGround).toBe(placed.length)
    expect(onRoof / placed.length).toBeGreaterThan(0.08)
    expect(onRoof / placed.length).toBeLessThan(0.15)
    harness.dispose()
  })
})

describe('Scatter on a surface, elevation and moves', () => {
  it('measures elevation above the ellipsoid on a mesh, places it again once moved, at the same sizes, and goes back to the terrain', () => {
    const { surface, mesh, center } = createModel()
    const harness = createHarness([])
    const scatter = new Scatter({
      geometry,
      createWorker: null,
      name: 'grass',
      patchCoverage: 1,
      density: 1,
      spacingMeters: 20,
      elevationMeters: [310, 400],
      scale: [1, 1],
      surface,
    })

    scatter.install(harness.context)
    const camera = center.clone().add(up(WEST, SOUTH).multiplyScalar(200))

    harness.settle(camera)
    // Only the roof is within 310 to 400 m.
    const placed = heights(harness.meshes(), center)

    expect(placed.length).toBeGreaterThan(150)
    expect(placed.every(height => Math.abs(height - ROOF_METERS) < 0.5)).toBe(true)

    // Scaled twice over (about its centre), the mesh is placed again, with objects of the same size in metres.
    mesh.scale.setScalar(2)
    harness.settle(camera)
    const [tile] = harness.meshes()
    const world = new Matrix4().fromArray(tile!.instanceMatrix.array, 0).premultiply(tile!.matrix)

    expect(new Vector3().setFromMatrixColumn(world, 1).length()).toBeCloseTo(1, 5)

    scatter.setSurface(null)
    harness.settle(camera)
    expect(scatter.inspect().tiles).toBe(0)
    harness.dispose()
  })
})

describe('Scatter on a surface, scale and placement', () => {
  it('keeps objects upright and true to size on a mesh scaled unevenly', () => {
    const { surface, mesh, center } = createModel()

    mesh.scale.set(1, 1.5, 0.8)
    const harness = createHarness([])
    const scatter = new Scatter({
      geometry,
      createWorker: null,
      name: 'grass',
      patchCoverage: 1,
      density: 1,
      spacingMeters: 40,
      scale: [1, 1],
      slopeDegrees: [0, 90],
      surface,
    })

    scatter.install(harness.context)
    harness.settle(center.clone().add(up(WEST, SOUTH).multiplyScalar(200)))
    const [tile] = harness.meshes()

    expect(tile!.instanceMatrix.count).toBeGreaterThan(50)
    const world = new Matrix4().fromArray(tile!.instanceMatrix.array, 0).premultiply(tile!.matrix)
    const xAxis = new Vector3().setFromMatrixColumn(world, 0)
    const yAxis = new Vector3().setFromMatrixColumn(world, 1)
    const origin = new Vector3().setFromMatrixPosition(world)

    expect(xAxis.length()).toBeCloseTo(1, 5)
    expect(yAxis.length()).toBeCloseTo(1, 5)
    expect(xAxis.dot(yAxis)).toBeCloseTo(0, 5)
    // Upright: along the ground's up (the geocentric direction within a fraction of a degree).
    expect(yAxis.normalize().dot(origin.normalize())).toBeGreaterThan(0.99)
    harness.dispose()
  })

  it('places a mesh moved in from afar, and drops one taken off the surface', () => {
    const { surface, mesh, center } = createModel()
    const position = mesh.position.clone()

    mesh.position.set(0, 0, 0)
    const harness = createHarness([])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'grass', patchCoverage: 1, density: 1, spacingMeters: 20, surface })

    scatter.install(harness.context)
    const camera = center.clone().add(up(WEST, SOUTH).multiplyScalar(200))

    harness.settle(camera)
    expect(scatter.inspect().tiles).toBe(0)
    mesh.position.copy(position)
    harness.settle(camera)
    expect(scatter.inspect().instances).toBeGreaterThan(1600)
    surface.remove(mesh)
    harness.run(camera)
    expect(scatter.inspect().tiles).toBe(0)
    harness.dispose()
  })
})
