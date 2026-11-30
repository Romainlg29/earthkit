import { HEIGHT_OFFSET_ATTRIBUTE, TERRAIN_SURFACE_ATTRIBUTE, type PluginContext, type PluginFrame } from '@earthkit/globe'
import { BoxGeometry, BufferAttribute, BufferGeometry, Group, InstancedMesh, Mesh, PerspectiveCamera, Vector3, type Object3D } from 'three'
import { describe, expect, it } from 'vitest'

import { resolveScatterSettings, Scatter, SCATTER_PRESETS } from '../src/index.js'

/** The object scattered: a box standing on y = 0. */
const geometry = new BoxGeometry(2, 8, 2).translate(0, 4, 0)

const EQUATORIAL_RADIUS = 6_378_137
const ECCENTRICITY_SQUARED = 0.00669437999014

function ecef(longitude: number, latitude: number, height: number, target = new Vector3()): Vector3 {
  const sine = Math.sin(latitude)
  const radius = EQUATORIAL_RADIUS / Math.sqrt(1 - ECCENTRICITY_SQUARED * sine * sine)
  return target.set(
    (radius + height) * Math.cos(latitude) * Math.cos(longitude),
    (radius + height) * Math.cos(latitude) * Math.sin(longitude),
    (radius * (1 - ECCENTRICITY_SQUARED) + height) * sine,
  )
}

function up(longitude: number, latitude: number): Vector3 {
  return new Vector3(Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude))
}

/** A terrain tile about 2 km wide at a height, as the terrain builds it: positions about its centre, with its attributes. */
function createTile(heightMeters: number, slopeDegrees: number) {
  const west = 0.1
  const south = 0.7
  const size = 2000 / 6_371_000
  const region = [west, south, west + size, south + size, heightMeters, heightMeters]
  const center = ecef(west + size / 2, south + size / 2, heightMeters)
  const side = 9
  const positions: number[] = []
  const normals: number[] = []
  const surfaces: number[] = []
  const lifts: number[] = []
  const indices: number[] = []
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const longitude = west + (size * column) / (side - 1)
      const latitude = south + (size * row) / (side - 1)
      const point = ecef(longitude, latitude, heightMeters).sub(center)
      positions.push(point.x, point.y, point.z)
      const normal = up(longitude, latitude)
      normals.push(normal.x, normal.y, normal.z)
      // The slope as the terrain's surface attribute holds it: the normal's east component.
      surfaces.push(heightMeters, Math.sin((slopeDegrees * Math.PI) / 180), 0)
      lifts.push(normal.x * heightMeters, normal.y * heightMeters, normal.z * heightMeters)
      if (row < side - 1 && column < side - 1) {
        const first = row * side + column
        indices.push(first, first + 1, first + side, first + 1, first + side + 1, first + side)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3))
  geometry.setAttribute(TERRAIN_SURFACE_ATTRIBUTE, new BufferAttribute(new Float32Array(surfaces), 3))
  geometry.setAttribute(HEIGHT_OFFSET_ATTRIBUTE, new BufferAttribute(new Float32Array(lifts), 3))
  geometry.setIndex(indices)
  const mesh = new Mesh(geometry)
  mesh.position.copy(center)
  const scene = new Group()
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  return { tile: { boundingVolume: { region }, engineData: { scene } }, center, mesh }
}

function createHarness(tiles: ReturnType<typeof createTile>[]) {
  const listeners = new Map<string, (event: { tile: unknown }) => void>()
  const terrain = {
    exaggeration: 1,
    tiles: {
      visibleTiles: new Set(tiles.map(({ tile }) => tile)),
      addEventListener: (type: string, listener: (event: { tile: unknown }) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    },
  }
  const earth = { terrain, requestFrame() {} }
  const root = new Group()
  const updates: ((frame: PluginFrame) => boolean | void)[] = []
  const disposals: (() => void)[] = []
  const context = {
    earth,
    addObject: (object: Object3D) => {
      root.add(object)
      return () => root.remove(object)
    },
    onUpdate: (callback: (frame: PluginFrame) => boolean | void) => updates.push(callback),
    onDispose: (callback: () => void) => disposals.push(callback),
  } as unknown as PluginContext
  const camera = new PerspectiveCamera()
  const run = (cameraPosition: Vector3, morph = 0): boolean => {
    camera.position.copy(cameraPosition)
    camera.updateMatrixWorld(true)
    let more = false
    for (const update of updates) more = update({ earth, camera, morph, deltaSeconds: 1 / 60 } as unknown as PluginFrame) === true || more
    return more
  }
  const settle = (cameraPosition: Vector3): void => {
    for (let frame = 0; frame < 1000 && run(cameraPosition); frame++);
  }
  const meshes = () => root.children.flatMap(group => group.children) as InstancedMesh[]
  return { context, terrain, listeners, run, settle, meshes, dispose: () => disposals.forEach(dispose => dispose()) }
}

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

  it('draws fewer objects from farther away, and none past the maximum distance', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 20, fullDensityDistanceMeters: 100, maximumDistanceMeters: 20_000 })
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

  it('keeps the forest rules off steep ground and the boulder rules on it', () => {
    const tile = createTile(300, 50)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(100))
    const trees = createHarness([tile])
    const conifers = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1 })
    conifers.install(trees.context)
    trees.settle(camera)
    expect(conifers.inspect().instances).toBe(0)
    const boulders = createHarness([tile])
    const rocks = new Scatter({ geometry, createWorker: null, name: 'rocks', preset: 'boulders', patchCoverage: 1 })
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
  it('overrides the preset with what is passed, and ignores undefined', () => {
    const settings = resolveScatterSettings('boulders', { density: 0.9, seed: undefined })
    expect(settings.density).toBe(0.9)
    expect(settings.seed).toBe(SCATTER_PRESETS.boulders.seed)
  })

  it('names the setting and the fix in its errors', () => {
    expect(() => resolveScatterSettings('forest', { density: 2 })).toThrow('density must be between 0 and 1')
    expect(() => resolveScatterSettings('forest', { slopeDegrees: [40, 10] })).toThrow('slopeDegrees must be [minimum, maximum]')
    expect(() => resolveScatterSettings('forest', { spacingMeters: 0 })).toThrow('spacingMeters must be a number above 0')
    expect(() => new Scatter({ geometry, createWorker: null, preset: 'palms' as 'boulders' })).toThrow('unknown preset "palms"')
    expect(() => new Scatter({} as never)).toThrow('geometry is required')
  })
})
