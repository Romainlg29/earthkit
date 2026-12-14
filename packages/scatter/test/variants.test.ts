import type { InstancedMesh } from 'three'
import { BoxGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { Scatter, type ScatterOptions } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const box = new BoxGeometry(1, 2, 1).translate(0, 1, 0)

/** The meshes a scatter draws on one tile, from 200 m above it. */
const place = (options: Partial<ScatterOptions>) => {
  const tile = createTile(300, 0)
  const harness = createHarness([tile])
  const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 20, ...options })

  scatter.install(harness.context)
  harness.settle(tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200)))
  const meshes = harness.meshes() as InstancedMesh[]

  return { scatter, harness, meshes }
}

describe('Scatter variants', () => {
  it('picks among several geometries at random by default, placing the same objects as one', () => {
    const one = place({})
    const total = one.scatter.inspect().instances

    one.harness.dispose()
    const two = place({ geometry: [geometry, box] })

    expect(two.meshes.map(mesh => mesh.geometry.getAttribute('position'))).toEqual([geometry.getAttribute('position'), box.getAttribute('position')])
    expect(two.scatter.inspect().instances).toBe(total)
    const [first, second] = two.meshes.map(mesh => mesh.count)

    expect(first! + second!).toBe(total)
    expect(Math.abs(first! - second!) / total).toBeLessThan(0.1)
    expect(two.scatter.inspect().instancesDrawn).toBe(total)
    two.harness.dispose()
  })

  it('picks by an expression, clamped to the geometries, each with its own material', () => {
    const leaves = new MeshStandardNodeMaterial()
    const bark = new MeshStandardNodeMaterial()
    const weighted = place({ geometry: [geometry, box], material: [leaves, bark], variant: ['step', ['random'], 0, 0.7, 1] })
    const [first, second] = weighted.meshes.map(mesh => mesh.count)

    expect(first! / (first! + second!)).toBeGreaterThan(0.65)
    expect(first! / (first! + second!)).toBeLessThan(0.75)
    // Clones of each material, not the app's own.
    expect(weighted.scatter.materials).toHaveLength(2)
    expect(weighted.meshes[0]!.material).toBe(weighted.scatter.materials[0])
    expect(weighted.meshes[1]!.material).toBe(weighted.scatter.materials[1])
    expect(weighted.scatter.materials[0]).not.toBe(leaves)
    weighted.harness.dispose()

    // Past the last variant: the last; only it is drawn.
    const last = place({ geometry: [geometry, box], variant: 5 })

    expect(last.meshes).toHaveLength(1)
    expect(last.meshes[0]!.geometry.getAttribute('position')).toBe(box.getAttribute('position'))
    // One material passed (or none) for every geometry: shared.
    expect(last.scatter.materials[0]).toBe(last.scatter.materials[1])
    last.harness.dispose()
  })

  it('states the fix for a wrong geometry, material or variant', () => {
    expect(() => new Scatter({ geometry: [] })).toThrow('or an array of them')
    expect(() => new Scatter({ geometry: [geometry, box], material: [new MeshStandardNodeMaterial()] })).toThrow('got 1 materials for 2 geometries')
    expect(() => new Scatter({ geometry, variant: ['kind'] })).toThrow('`variant`')
  })
})
