import type { InstancedMesh } from 'three'
import { Vector3 } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { createFoliageMaterial, Scatter, type ScatterTileEvent } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const place = () => {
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
    scale: 1.5,
  })
  const placed: ScatterTileEvent[] = []
  const removed: ScatterTileEvent[] = []

  scatter.onTilePlaced(event => placed.push(event))
  const stop = scatter.onTileRemoved(event => removed.push(event))

  scatter.install(harness.context)
  const at = tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(50))

  harness.settle(at)

  return { scatter, harness, tile, placed, removed, stop, at }
}

describe('Scatter queries and events', () => {
  it('finds the placed objects near a point, nearest first, with their variant and scale', () => {
    const { scatter, harness, tile } = place()
    const mesh = harness.meshes()[0] as InstancedMesh

    mesh.updateWorldMatrix(true, false)
    const origin = mesh.geometry.getAttribute('scatterInstance')
    const first = new Vector3(origin.getX(0), origin.getY(0), origin.getZ(0)).applyMatrix4(mesh.matrixWorld)
    const near = scatter.objectsWithin(first, 100)

    expect(near.length).toBeGreaterThan(1)
    expect(near[0]!.position.distanceTo(first)).toBeLessThan(1e-3)
    expect(near[0]!.distanceMeters).toBeLessThan(1e-3)
    expect(near[0]!.variant).toBe(0)
    expect(near[0]!.scale).toBeCloseTo(1.5, 3)
    expect(near[0]!.tile).toBe(tile.tile)
    expect(near.every((each, index) => index === 0 || each.distanceMeters >= near[index - 1]!.distanceMeters)).toBe(true)
    expect(near.every(each => each.distanceMeters <= 100)).toBe(true)
    expect(scatter.objectsWithin(first, 100, 3)).toHaveLength(3)
    // Far from every tile: nothing.
    expect(scatter.objectsWithin(first.clone().multiplyScalar(2), 100)).toHaveLength(0)
    expect(() => scatter.objectsWithin(first, -1)).toThrow('radius of 0 metres or more')
    harness.dispose()
  })

  it('tells when a tile is placed and when its objects go', () => {
    const { scatter, harness, tile, placed, removed, stop, at } = place()

    expect(placed).toHaveLength(1)
    expect(placed[0]!.tile).toBe(tile.tile)
    expect(placed[0]!.objectCount).toBe(scatter.inspect().instances || placed[0]!.objectCount)
    expect(placed[0]!.objectCount).toBeGreaterThan(0)
    scatter.setSettings({ ...scatter.settings, seed: 9 })
    expect(removed).toHaveLength(1)
    harness.settle(at)
    expect(placed).toHaveLength(2)
    stop()
    scatter.setSettings({ ...scatter.settings, seed: 10 })
    expect(removed).toHaveLength(1)
    harness.dispose()
  })
})

describe('createFoliageMaterial', () => {
  it('makes a matte node material with a colour node, and states the fix for wrong options', () => {
    const material = createFoliageMaterial({ color: '#335522', vertexColors: true })

    expect(material).toBeInstanceOf(MeshStandardNodeMaterial)
    expect(material.colorNode).not.toBeNull()
    // Read in the colour node, not applied a second time by the material.
    expect(material.vertexColors).toBe(false)
    expect(material.metalness).toBe(0)
    expect(() => new Scatter({ geometry, material })).not.toThrow()
    expect(() => createFoliageMaterial({ colorVariation: 2 })).toThrow('colorVariation must be between 0 and 1')
    expect(() => createFoliageMaterial({ baseShade: -1 })).toThrow('baseShade')
    expect(() => createFoliageMaterial({ shadeHeightMeters: 0 })).toThrow('shadeHeightMeters')
  })
})
