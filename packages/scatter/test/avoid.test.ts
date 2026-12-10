import type { InstancedMesh } from 'three'
import { BoxGeometry } from 'three'
import { describe, expect, it } from 'vitest'

import { Scatter, type ScatterOptions } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const rock = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
/** The trees' footprint (a 2 m box's corner: √2 m, at scale 1), a rock's (√0.5 m) and the gap (2 m). */
const CLEARANCE = Math.SQRT2 + Math.SQRT1_2 + 2
const common = { createWorker: null, patchCoverage: 1, density: 1, maximumDistanceMeters: 20_000, scale: 1 } as const

/** Trees and rocks on one tile; the rocks with `rocks` options. */
const place = (rocks: Partial<ScatterOptions>, order: 'trees first' | 'rocks first' = 'trees first') => {
  const tile = createTile(300, 0)
  const harness = createHarness([tile])
  const trees = new Scatter({ ...common, geometry, name: 'trees', spacingMeters: 60 })
  const stones = new Scatter({
    ...common,
    geometry: rock,
    name: 'rocks',
    spacingMeters: 15,
    seed: 5,
    ...rocks,
    avoid: (rocks.avoid as unknown as string) === 'trees' ? [{ scatter: trees, distanceMeters: 2 }] : rocks.avoid,
  })

  for (const scatter of order === 'trees first' ? [trees, stones] : [stones, trees]) scatter.install(harness.context)

  const at = tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(50))

  harness.settle(at)
  const positions = (name: string) => {
    const mesh = harness.meshes().find(each => each.name.startsWith(name)) as InstancedMesh
    const values = mesh.geometry.getAttribute('scatterInstance').array as Float32Array

    return Array.from({ length: values.length / 4 }, (_value, index) => [values[index * 4]!, values[index * 4 + 1]!, values[index * 4 + 2]!] as const)
  }

  return { trees, stones, harness, positions, at }
}

/** The closest a rock comes to a tree, centre to centre, in metres (the tile is not scaled). */
const closest = (trees: readonly (readonly number[])[], rocks: readonly (readonly number[])[]): number => {
  let nearest = Infinity

  for (const tree of trees) for (const stone of rocks) nearest = Math.min(nearest, Math.hypot(tree[0]! - stone[0]!, tree[1]! - stone[1]!, tree[2]! - stone[2]!))

  return nearest
}

describe('Scatter avoid', () => {
  it("leaves out the objects that would stand closer than the gap to the other scatter's", () => {
    const free = place({})
    const before = free.positions('rocks')
    const freeTrees = free.positions('trees')

    free.harness.dispose()
    expect(closest(freeTrees, before)).toBeLessThan(CLEARANCE)
    for (const order of ['trees first', 'rocks first'] as const) {
      const { harness, positions } = place({ avoid: 'trees' as never }, order)
      const after = positions('rocks')

      expect(after.length).toBeGreaterThan(0)
      expect(after.length).toBeLessThan(before.length)
      expect(closest(positions('trees'), after)).toBeGreaterThanOrEqual(CLEARANCE - 1e-3)
      harness.dispose()
    }
  })

  it('places its tiles again when the avoided scatter places its own again', () => {
    const { trees, stones, harness, positions, at } = place({ avoid: 'trees' as never })
    const first = positions('rocks').length

    trees.setSettings({ ...trees.settings, seed: 11 })
    harness.settle(at)
    expect(closest(positions('trees'), positions('rocks'))).toBeGreaterThanOrEqual(CLEARANCE - 1e-3)
    expect(positions('rocks').length).not.toBe(0)
    expect(stones.avoid).toHaveLength(1)
    expect(first).toBeGreaterThan(0)
    harness.dispose()
  })

  it('stays quick when its objects reach far past the avoided ones', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const grass = new Scatter({ ...common, geometry: new BoxGeometry(0.02, 0.1, 0.02), name: 'grass', spacingMeters: 15 })
    const trees = new Scatter({ ...common, geometry: new BoxGeometry(12, 8, 12), name: 'trees', spacingMeters: 40, avoid: [{ scatter: grass }] })

    grass.install(harness.context)
    trees.install(harness.context)
    const started = performance.now()

    harness.settle(tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(50)))
    expect(performance.now() - started).toBeLessThan(3000)
    expect(trees.inspect().tilesPending).toBe(0)
    harness.dispose()
  })

  it('changes nothing for the same scatters and gaps, and states the fix for wrong ones', () => {
    const { trees, stones, harness } = place({ avoid: 'trees' as never })
    const meshes = harness.meshes().filter(each => each.name.startsWith('rocks'))

    stones.setAvoid([{ scatter: trees, distanceMeters: 2 }])
    expect(harness.meshes().filter(each => each.name.startsWith('rocks'))).toEqual(meshes)
    expect(() => trees.setAvoid([{ scatter: stones }])).toThrow('only one of two scatters can avoid the other')
    expect(() => stones.setAvoid([{ scatter: stones }])).toThrow('cannot avoid itself')
    expect(() => stones.setAvoid([{ scatter: trees, distanceMeters: -1 }])).toThrow('0 or more')
    harness.dispose()
  })
})
