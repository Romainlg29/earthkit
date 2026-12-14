import type { InstancedMesh } from 'three'
import { type BufferAttribute } from 'three'
import { describe, expect, it } from 'vitest'

import { Scatter } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

/** A scatter on one tile, seen from `heightMeters` above its centre. */
const place = (settings: Record<string, number>, heightMeters: number) => {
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
    ...settings,
  })

  scatter.install(harness.context)
  const at = (height: number) => tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(height))

  harness.settle(at(heightMeters))

  return { scatter, harness, at, meshes: () => harness.meshes() as InstancedMesh[] }
}

describe('Scatter contact shadows', () => {
  it('costs no mesh while off', () => {
    const { harness, meshes } = place({}, 50)

    expect(meshes().map(mesh => mesh.name)).toEqual(['trees tile'])
    harness.dispose()
  })

  it('draws a disc per object on the ground under it, near the camera only', () => {
    const { scatter, harness, at, meshes } = place({ contactShadowOpacity: 0.4, contactShadowDistanceMeters: 300 }, 50)
    const [trees, shadows] = meshes()

    expect(shadows!.name).toBe('trees tile, contact shadow')
    expect(shadows!.count).toBe(trees!.count)
    expect(shadows!.visible).toBe(true)
    expect(shadows!.geometry.getAttribute('scatterInstance')).toBe(trees!.geometry.getAttribute('scatterInstance'))
    const ground = shadows!.geometry.getAttribute('scatterGround')

    expect(ground.count).toBe(trees!.count)
    // A unit normal, and the object's scale.
    expect(Math.hypot(ground.getX(0), ground.getY(0), ground.getZ(0))).toBeCloseTo(1, 4)
    expect(ground.getW(0)).toBeGreaterThan(0)
    expect(scatter.inspect().drawCalls).toBe(2)
    // From 3 km up, past their distance: hidden.
    harness.run(at(3000))
    expect(shadows!.visible).toBe(false)
    harness.dispose()
  })

  it('adds or removes the discs when turned on or off', () => {
    const { scatter, harness, at, meshes } = place({}, 50)

    scatter.setSettings({ spacingMeters: 40, patchCoverage: 1, density: 1, maximumDistanceMeters: 20_000, contactShadowOpacity: 0.3 })
    harness.settle(at(50))
    expect(meshes().map(mesh => mesh.name)).toEqual(['trees tile', 'trees tile, contact shadow'])
    scatter.setSettings({ spacingMeters: 40, patchCoverage: 1, density: 1, maximumDistanceMeters: 20_000, contactShadowOpacity: 0 })
    harness.settle(at(50))
    expect(meshes().map(mesh => mesh.name)).toEqual(['trees tile'])
    harness.dispose()
  })

  it('keeps the shared disc quad when a tile goes', () => {
    const { scatter, harness, meshes } = place({ contactShadowOpacity: 0.4 }, 50)
    const quad = meshes()[1]!.geometry.getAttribute('position') as BufferAttribute
    let disposed = false

    quad.addEventListener('dispose', () => (disposed = true))
    scatter.setSettings({ ...scatter.settings, seed: 7 })
    expect(disposed).toBe(false)
    harness.dispose()
  })

  it('states the fix for wrong settings', () => {
    expect(() => new Scatter({ geometry, contactShadowOpacity: 2 })).toThrow('contactShadowOpacity must be between 0 and 1')
    expect(() => new Scatter({ geometry, contactShadowRadius: 0 })).toThrow('contactShadowRadius')
  })
})
