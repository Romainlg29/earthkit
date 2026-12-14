import type { InstancedMesh } from 'three'
import { BoxGeometry, type InstancedBufferAttribute } from 'three'
import { describe, expect, it } from 'vitest'

import { resolveScatterSettings, Scatter, scatterAttribute, scatterAttributeName, type ScatterOptions } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const place = (options: Partial<ScatterOptions>) => {
  const tile = createTile(300, 0)
  const harness = createHarness([tile])
  const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 20, ...options })

  scatter.install(harness.context)
  harness.settle(tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200)))

  return { scatter, harness, meshes: harness.meshes() as InstancedMesh[] }
}

const values = (mesh: InstancedMesh, name: string) => [
  ...((mesh.geometry.getAttribute(scatterAttributeName(name)) as InstancedBufferAttribute).array as Float32Array),
]

describe('Scatter attributes', () => {
  it('gives the material numbers per object, from expressions, in each variant', () => {
    const box = new BoxGeometry(1, 2, 1).translate(0, 1, 0)
    const { meshes, harness } = place({
      geometry: [geometry, box],
      variant: ['step', ['random', 1], 0, 0.5, 1],
      attributes: { height: ['elevation'], kind: ['step', ['random', 1], 0, 0.5, 1], hue: ['random'] },
    })

    expect(meshes).toHaveLength(2)
    for (const [variant, mesh] of meshes.entries()) {
      const heights = values(mesh, 'height')

      expect(heights).toHaveLength(mesh.instanceMatrix.count)
      expect(heights.every(height => Math.abs(height - 300) < 1)).toBe(true)
      // The same random number picks the variant and gives `kind`: each mesh holds only its own.
      expect(values(mesh, 'kind').every(kind => kind === variant)).toBe(true)
      const hues = values(mesh, 'hue')

      expect(hues.every(hue => hue >= 0 && hue < 1)).toBe(true)
      expect(new Set(hues).size).toBeGreaterThan(hues.length / 2)
    }

    harness.dispose()
  })

  it('names the attribute a material reads, and checks the attributes when set', () => {
    expect(scatterAttributeName('hue')).toBe('scatterHue')
    expect(scatterAttribute('hue')).toBeDefined()
    expect(() => resolveScatterSettings({ attributes: { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 } })).toThrow('at most 4')
    expect(() => resolveScatterSettings({ attributes: { 'wind-phase': 1 } })).toThrow('letters and digits')
    expect(() => resolveScatterSettings({ attributes: { Hue: 1 } })).toThrow('starting with a lower-case letter')
    expect(() => resolveScatterSettings({ attributes: { instance: 1 } })).toThrow("the scatter's own")
    expect(() => resolveScatterSettings({ attributes: { hue: ['colour'] } })).toThrow('`attributes.hue`')
    expect(resolveScatterSettings({}).attributes).toEqual({})
  })
})
