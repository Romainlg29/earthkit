import type { Color, InstancedMesh } from 'three'
import { BoxGeometry, Vector3 } from 'three'
import { MeshStandardNodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { gridPosition, Scatter, ScatterImpostor, viewBasis, viewDirection } from '../src/index.js'
import { createHarness, createTile, geometry, unpackDirection, up } from './harness.js'

const low = new BoxGeometry(2, 8, 2).translate(0, 4, 0)

/** A renderer that records what it is asked to draw, for bakes without a GPU. */
const fakeRenderer = () => {
  const drawn: unknown[] = []
  let target: unknown = null
  const renderer = {
    // Enough of three's internals for background compilation to wrap.
    _pipelines: {},
    backend: {},
    coordinateSystem: 2001,
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (next: unknown) => void (target = next),
    getClearColor: (color: Color) => color.set(0),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    compileAsync: async () => {},
    render: () => void drawn.push(target),
  }

  return { renderer: renderer as unknown as WebGPURenderer, drawn }
}

/** Marks an impostor's bake shaders compiled, as the renderer's background compilation would. */
const compiled = (impostor: ScatterImpostor): void => {
  const scene = (impostor as unknown as { bakeScene: { colorReady: boolean; normalReady: boolean } }).bakeScene

  scene.colorReady = true
  scene.normalReady = true
}

describe('ScatterImpostor', () => {
  it('lays its views over the upper half of the sphere, the grid inverting them', () => {
    const direction = new Vector3()
    const grid = { x: 0, y: 0 }

    for (let row = 0; row < 8; row++) {
      for (let column = 0; column < 8; column++) {
        viewDirection(column, row, 8, direction)
        expect(direction.length()).toBeCloseTo(1, 6)
        expect(direction.y).toBeGreaterThanOrEqual(-1e-9)
        gridPosition(direction, 8, grid)
        expect(grid.x).toBeCloseTo(column, 5)
        expect(grid.y).toBeCloseTo(row, 5)
      }
    }

    // The grid's centre looks straight down; its corners from the horizon.
    expect(viewDirection(3.5, 3.5, 8, direction).y).toBeCloseTo(1, 6)
    expect(viewDirection(0, 0, 8, direction).y).toBeCloseTo(0, 6)
  })

  it('gives each view right-handed axes, with the viewer behind the image', () => {
    const direction = new Vector3()
    const right = new Vector3()
    const upAxis = new Vector3()

    for (const [column, row] of [
      [0, 0],
      [3.5, 3.5],
      [7, 2],
      [5, 6],
    ] as const) {
      viewBasis(viewDirection(column, row, 8, direction), right, upAxis)
      expect(right.dot(upAxis)).toBeCloseTo(0, 6)
      expect(right.dot(direction)).toBeCloseTo(0, 6)
      expect(new Vector3().crossVectors(right, upAxis).dot(direction)).toBeCloseTo(1, 6)
    }
  })

  it('bakes once its shaders compiled, both atlases, then calls back', () => {
    const impostor = new ScatterImpostor({ geometry: low, material: new MeshStandardNodeMaterial({ color: '#2d5a27' }) })

    expect(impostor.colorTarget.width).toBe(8 * 128)
    expect(impostor.viewRadius).toBeGreaterThan(low.boundingSphere!.radius)
    const { renderer, drawn } = fakeRenderer()
    let called = 0

    impostor.onBaked(() => called++)
    // Drawn each frame while its shaders compile (draws skipped), then once more when both are ready.
    impostor.bake(renderer)
    expect(impostor.baked).toBe(false)
    compiled(impostor)
    impostor.bake(renderer)
    impostor.bake(renderer)
    expect(impostor.baked).toBe(true)
    expect(drawn).toEqual([impostor.colorTarget, impostor.normalTarget, impostor.colorTarget, impostor.normalTarget])
    expect(called).toBe(1)
    impostor.dispose()
  })

  it('states the fix for wrong options', () => {
    expect(() => new ScatterImpostor({ geometry: low, framesPerSide: 1 })).toThrow('framesPerSide must be an integer from 2 to 32')
    expect(() => new ScatterImpostor({ geometry: low, framesPerSide: 32, frameSizePixels: 256 })).toThrow('at most 4096')
  })
})

describe('ScatterImpostor memory', () => {
  it('holds depth textures only while it bakes', () => {
    const impostor = new ScatterImpostor({ geometry: low })
    const { renderer } = fakeRenderer()

    impostor.bake(renderer)
    expect(impostor.colorTarget.depthTexture).not.toBeNull()
    compiled(impostor)
    impostor.bake(renderer)
    expect(impostor.baked).toBe(true)
    expect(impostor.colorTarget.depthTexture).toBeNull()
    expect(impostor.normalTarget.depthTexture).toBeNull()
    // A bake after `dispose` gets its own again.
    impostor.dispose()
    impostor.bake(renderer)
    expect(impostor.normalTarget.depthTexture).not.toBeNull()
    impostor.dispose()
    expect(impostor.normalTarget.depthTexture).toBeNull()
  })
})

const installImpostorScatter = () => {
  const tile = createTile(300, 0)
  const harness = createHarness([tile])
  const scatter = new Scatter({
    geometry,
    createWorker: null,
    name: 'trees',
    patchCoverage: 1,
    density: 1,
    spacingMeters: 40,
    maximumDistanceMeters: 20_000,
    levelsOfDetail: [{ distanceMeters: 500, impostor: true }],
  })

  scatter.install(harness.context)
  const at = tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(5000))

  harness.settle(at)
  const meshes = () => harness.meshes() as InstancedMesh[]

  return { tile, harness, scatter, at, meshes }
}

describe('Scatter impostor levels', () => {
  it('draws the level before until the impostor is baked, then hands its far objects over', () => {
    const { tile, harness, scatter, at, meshes } = installImpostorScatter()

    // Not baked (no renderer here): the object at every distance, and the impostor drawn collapsed to compile.
    expect(meshes().map(mesh => mesh.visible)).toEqual([true, true])
    expect(scatter.inspect().impostorsBaking).toBe(1)
    const impostorMesh = meshes()[1]!

    expect(impostorMesh.geometry.getAttribute('position').count).toBe(4)
    const axes = impostorMesh.geometry.getAttribute('scatterImpostorAxes').array as Uint32Array
    // Upright objects on flat ground: their +y is the ground's up, with their scale.
    const normal = up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000)

    expect(unpackDirection(axes[1]!).dot(normal)).toBeGreaterThan(0.999)
    expect(new Float32Array(axes.buffer)[3]).toBeGreaterThan(0.6)

    // Baked: from 5 km up, only the impostors.
    const { renderer } = fakeRenderer()
    const update = (scatter as unknown as { update(frame: object): boolean }).update.bind(scatter)
    const frame = { earth: harness.context.earth, camera: null, morph: 1, deltaSeconds: 0, renderer }

    update(frame)
    compiled((scatter as unknown as { ownedImpostors: ScatterImpostor[] }).ownedImpostors[0]!)
    update(frame)
    // Baked, but its own shader not compiled yet: still held off, drawn collapsed to compile.
    harness.run(at)
    expect(meshes().map(mesh => mesh.visible)).toEqual([true, true])
    const levels = (
      scatter as unknown as { levels: { impostorState: { compiled: boolean; update(): void } | null; band: { start: { value: number } | null } }[][] }
    ).levels[0]!

    expect(levels[1]!.band.start!.value).toBe(1e12)
    // Compiled (as the renderer's background compilation reports): the impostors take over.
    levels[1]!.impostorState!.compiled = true
    levels[1]!.impostorState!.update()
    harness.run(at)
    expect(meshes().map(mesh => mesh.visible)).toEqual([false, true])
    // Removed (its impostor freed) and installed again: held off until baked again.
    harness.dispose()
    scatter.uninstall()
    expect(scatter.inspect().impostorsBaking).toBe(1)
    const again = createHarness([tile])

    scatter.install(again.context)
    expect(levels[1]!.band.start!.value).toBe(1e12)
    again.dispose()
  })

  it('states the fix for a misplaced impostor', () => {
    expect(
      () =>
        new Scatter({
          geometry,
          levelsOfDetail: [
            { distanceMeters: 100, impostor: true },
            { distanceMeters: 200, geometry: low },
          ],
        }),
    ).toThrow('must be the last')
    expect(() => new Scatter({ geometry, levelsOfDetail: [{ distanceMeters: 100, impostor: true, geometry: low }] })).toThrow('not both')
  })
})
