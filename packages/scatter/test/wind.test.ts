import { describe, expect, it } from 'vitest'

import { Scatter } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

describe('Scatter wind sway', () => {
  it('sets its uniforms from the settings, and asks for frames only while objects sway', () => {
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 1, density: 1, spacingMeters: 40, maximumDistanceMeters: 20_000 })

    scatter.install(harness.context)
    const at = tile.center.clone().add(up(0.1 + 1000 / 6_371_000, 0.7 + 1000 / 6_371_000).multiplyScalar(50))

    harness.settle(at)
    expect(scatter.inspect().instancesDrawn).toBeGreaterThan(0)
    expect(harness.run(at)).toBe(false)
    scatter.setSettings({ ...scatter.settings, windSwayDegrees: 6, windDirectionDegrees: 180, windSwayFrequencyHertz: 0.5 })
    const wind = (scatter as unknown as { wind: Record<string, { value: number }> }).wind

    expect(wind.lean!.value).toBeCloseTo((6 * Math.PI) / 180)
    expect(wind.north!.value).toBeCloseTo(-1)
    expect(wind.east!.value).toBeCloseTo(0)
    expect(wind.phase!.value).toBeGreaterThanOrEqual(0)
    // Not placed again: the sway is in the shader.
    expect(scatter.inspect().tiles).toBeGreaterThan(0)
    const before = wind.phase!.value

    expect(harness.run(at)).toBe(true)
    // Advanced by a frame (1/60 s) at 0.5 Hz.
    expect(wind.phase!.value - before).toBeCloseTo(Math.PI / 60)
    harness.dispose()
  })

  it('states the fix for wrong settings', () => {
    expect(() => new Scatter({ geometry, windSwayDegrees: 20 })).toThrow('windSwayDegrees must be between 0 and 15')
    expect(() => new Scatter({ geometry, windDirectionDegrees: Number.NaN })).toThrow('windDirectionDegrees')
    expect(() => new Scatter({ geometry, windSwayFrequencyHertz: 0 })).toThrow('windSwayFrequencyHertz')
  })
})
