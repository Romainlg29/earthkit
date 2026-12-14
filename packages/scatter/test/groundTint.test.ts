import type { TerrainShadingDefinition } from '@earthkit/globe/plugin'
import { describe, expect, it } from 'vitest'

import { Scatter } from '../src/index.js'
import { createHarness, createTile, geometry } from './harness.js'

/** A harness whose context records terrain shadings. */
const harnessWithShadings = () => {
  const harness = createHarness([createTile(300, 0)])
  const shadings: TerrainShadingDefinition[] = []

  ;(harness.context as unknown as { registerTerrainShading(definition: TerrainShadingDefinition): () => void }).registerTerrainShading = definition => {
    shadings.push(definition)

    return () => shadings.splice(shadings.indexOf(definition), 1)
  }

  return { harness, shadings }
}

describe('Scatter ground tint', () => {
  it('registers a terrain shading only once a tint is set, and keeps it after (opacity 0 when off)', () => {
    const { harness, shadings } = harnessWithShadings()
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees' })

    scatter.install(harness.context)
    expect(shadings).toHaveLength(0)
    scatter.setSettings({ groundTint: '#1d3b22', groundTintOpacity: 0.5, maximumDistanceMeters: 8000 })
    expect(shadings.map(shading => shading.name)).toEqual(['trees:ground-tint'])
    const uniforms = (scatter as unknown as { groundTintUniforms: Record<string, { value: number }> }).groundTintUniforms

    expect(uniforms.opacity!.value).toBe(0.5)
    expect(uniforms.fadeStart!.value).toBe(4000)
    expect(uniforms.fadeEnd!.value).toBe(8000)
    // With a density map the tint has no patches to follow: off, without a rebuild.
    scatter.setDensityMap({ sample: () => Promise.resolve(new Float32Array(0)) })
    expect(uniforms.opacity!.value).toBe(0)
    scatter.setDensityMap(null)
    scatter.setSettings({})
    expect(uniforms.opacity!.value).toBe(0)
    expect(shadings).toHaveLength(1)
    harness.dispose()
  })

  it('registers at install when set from the start, and states the fix for a wrong colour', () => {
    const { harness, shadings } = harnessWithShadings()

    new Scatter({ geometry, createWorker: null, name: 'woods', groundTint: '#204020' }).install(harness.context)
    expect(shadings).toHaveLength(1)
    harness.dispose()
    expect(() => new Scatter({ geometry, groundTint: 3 as unknown as string })).toThrow('groundTint must be a CSS colour string or null')
  })
})
