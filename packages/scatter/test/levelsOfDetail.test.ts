import type { InstancedMesh } from 'three'
import { BoxGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { Scatter, type ScatterOptions } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const low = new BoxGeometry(2, 8, 2, 1, 1, 1).translate(0, 4, 0)
const card = new BoxGeometry(2, 8, 0.01).translate(0, 4, 0)

/** A scatter on one tile about 2 km wide, seen from `heightMeters` above its centre. */
const place = (options: Partial<ScatterOptions>, heightMeters: number) => {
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
    ...options,
  })

  scatter.install(harness.context)
  const at = (height: number) => tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(height))

  harness.settle(at(heightMeters))

  return { scatter, harness, at, meshes: () => harness.meshes() as InstancedMesh[] }
}

describe('Scatter levels of detail', () => {
  it('draws a mesh per level, sharing the per-object attributes, only for the levels the tile reaches', () => {
    const levels = [
      { distanceMeters: 300, geometry: low },
      { distanceMeters: 5000, geometry: card },
    ]
    const { scatter, harness, at, meshes } = place({ levelsOfDetail: levels }, 50)

    expect(meshes()).toHaveLength(3)
    const [near, middle, far] = meshes()

    expect(near!.geometry.getAttribute('position')).toBe(geometry.getAttribute('position'))
    expect(middle!.geometry.getAttribute('position')).toBe(low.getAttribute('position'))
    expect(far!.geometry.getAttribute('position')).toBe(card.getAttribute('position'))
    expect(middle!.instanceMatrix).toBe(near!.instanceMatrix)
    expect(middle!.geometry.getAttribute('scatterInstance')).toBe(near!.geometry.getAttribute('scatterInstance'))
    // From 50 m over a 2 km tile: the nearest two levels, not the one from 5 km.
    expect(meshes().map(mesh => mesh.visible)).toEqual([true, true, false])
    expect(scatter.inspect().drawCalls).toBe(2)
    expect(scatter.inspect().instancesDrawn).toBe(near!.count)
    // From 8 km up: only the farthest level.
    harness.run(at(8000))
    expect(meshes().map(mesh => mesh.visible)).toEqual([false, false, true])
    expect(scatter.inspect().drawCalls).toBe(1)
    harness.dispose()
  })

  it('gives each level its own material, masked to its band, and the nearest level of each geometry as materials', () => {
    const cards = new MeshStandardNodeMaterial()
    const { scatter, harness, meshes } = place({ levelsOfDetail: [{ distanceMeters: 300, geometry: card, material: cards }] }, 50)
    const [near, far] = meshes()

    expect(near!.material).toBe(scatter.material)
    expect(far!.material).not.toBe(cards)
    expect((near!.material as MeshStandardNodeMaterial).maskNode).not.toBeNull()
    expect((far!.material as MeshStandardNodeMaterial).maskNode).not.toBeNull()
    harness.dispose()
    // Without levels: no mask, as before.
    const plain = place({}, 50)

    expect((plain.meshes()[0]!.material as MeshStandardNodeMaterial).maskNode).toBeNull()
    plain.harness.dispose()
  })
})

describe('Scatter levels of detail, per geometry', () => {
  it('takes an array per geometry, null for one without', () => {
    const box = new BoxGeometry(1, 2, 1).translate(0, 1, 0)
    const { harness, meshes } = place({ geometry: [geometry, box], levelsOfDetail: [[{ distanceMeters: 300, geometry: low }], null] }, 50)

    expect(meshes().map(mesh => mesh.geometry.getAttribute('position'))).toEqual([
      geometry.getAttribute('position'),
      low.getAttribute('position'),
      box.getAttribute('position'),
    ])
    harness.dispose()
  })

  it('states the fix for wrong levels', () => {
    expect(() => new Scatter({ geometry, levelsOfDetail: [{ distanceMeters: 0, geometry: low }] })).toThrow('above 0 and increasing')
    expect(
      () =>
        new Scatter({
          geometry,
          levelsOfDetail: [
            { distanceMeters: 200, geometry: low },
            { distanceMeters: 100, geometry: card },
          ],
        }),
    ).toThrow('increasing')
    expect(() => new Scatter({ geometry, levelsOfDetail: [[{ distanceMeters: 100, geometry: low }]] })).not.toThrow()
    expect(() => new Scatter({ geometry: [geometry, low], levelsOfDetail: [[{ distanceMeters: 100, geometry: low }]] })).toThrow('one entry per geometry')
    expect(() => new Scatter({ geometry: [geometry, low], levelsOfDetail: [{ distanceMeters: 100, geometry: low }] })).toThrow('not a flat array')
    expect(() => new Scatter({ geometry, levelOfDetailCrossfade: 2 })).toThrow('levelOfDetailCrossfade must be between 0 and 1')
  })
})
