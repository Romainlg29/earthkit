import { Earth } from '@earthkit/globe'
import { EarthRenderPipeline } from '@earthkit/globe/rendering'
import { PerspectiveCamera } from 'three'
import { float, screenUV, sin, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { LensDroplets, Lightning } from '../src/effects/index.js'
import { generateFragmentShader } from '../../react-three-earth/test/helpers/generateFragmentShader.js'
import { lightningBrightness, LightningSchedule, resolveWeatherState, lensDropletsSettingsForWeather, LENS_WETNESS_IN_DOWNPOUR, Weather } from '../src/index.js'

const attachedPipeline = (earth: Earth) => {
  const renderPipeline = { renderer: {}, outputNode: null, outputColorTransform: true, needsUpdate: false } as unknown as RenderPipeline
  const color = vec4(1, 1, 1, 1) as unknown as Node
  const scenePass = { getTextureNode: (name: string) => (name === 'output' ? color : float(0.5)) } as unknown as PassNode
  const pipeline = new EarthRenderPipeline(earth)

  pipeline.attach(renderPipeline, scenePass, new PerspectiveCamera())

  return pipeline
}

describe('LightningSchedule', () => {
  it('repeats the same storm from the same seed, at about the rate asked', () => {
    const times = (seed: number) => {
      const schedule = new LightningSchedule(6, seed)

      return Array.from({ length: 600 }, () => schedule.next().startSeconds)
    }

    expect(times(3)).toEqual(times(3))
    expect(times(3)).not.toEqual(times(4))
    const all = times(3)

    expect(all.every((time, index) => index === 0 || time > all[index - 1]!)).toBe(true)
    // 600 flashes at 6 a minute: about 100 minutes.
    expect(all.at(-1)! / 60).toBeGreaterThan(80)
    expect(all.at(-1)! / 60).toBeLessThan(120)
  })

  it('keeps flashes a second apart and still holds the rate at 60 a minute', () => {
    const schedule = new LightningSchedule(60, 2)
    const starts = Array.from({ length: 600 }, () => schedule.next().startSeconds)

    expect(starts.every((time, index) => index === 0 || time - starts[index - 1]! >= 1 - 1e-9)).toBe(true)
    expect(starts.at(-1)! / 60).toBeCloseTo(10, 0)
  })

  it('flickers: two to four strokes within half a second, each fading fast', () => {
    const flash = new LightningSchedule(6, 1).next()

    expect(flash.strokeSeconds.length).toBeGreaterThanOrEqual(2)
    expect(flash.strokeSeconds.length).toBeLessThanOrEqual(4)
    expect(flash.strokeSeconds.at(-1)!).toBeLessThan(0.7)
    expect(lightningBrightness(flash, 0)).toBe(1)
    expect(lightningBrightness(flash, -0.1)).toBe(0)
    expect(lightningBrightness(flash, 3)).toBeLessThan(1e-6)
  })
})

describe('Lightning and LensDroplets', () => {
  it('stand by at a rate or amount of 0: the same passes stay, drawing nothing, and the lens texture stops rendering', () => {
    const earth = new Earth()
    const lightning = new Lightning()
    const lens = new LensDroplets()

    earth.addPlugin(lightning)
    earth.addPlugin(lens)
    const pipeline = attachedPipeline(earth)
    const lightningPass = earth.renderPasses.get('lightning')
    const lensPass = earth.renderPasses.get('lens-droplets')
    const texture = () => (lens as unknown as { sceneTexture: { autoUpdate: boolean } }).sceneTexture

    expect(texture().autoUpdate).toBe(true)
    lightning.setSettings({ flashesPerMinute: 0 })
    lens.setSettings({ amount: 0 })
    expect(earth.renderPasses.get('lightning')).toBe(lightningPass)
    expect(earth.renderPasses.get('lens-droplets')).toBe(lensPass)
    expect(lightning.inspect()).toMatchObject({ active: true, drawing: false })
    expect(lens.inspect()).toMatchObject({ active: true, drawing: false })
    expect(texture().autoUpdate).toBe(false)
    lightning.setSettings({ flashesPerMinute: 6 })
    lens.setSettings({ amount: 0.5 })
    expect(earth.renderPasses.get('lightning')).toBe(lightningPass)
    expect(lightning.inspect()).toMatchObject({ active: true, drawing: true })
    expect(texture().autoUpdate).toBe(true)
    pipeline.dispose()
  })

  it('evaluate the stage outside the drops, which read their own texture of it: the sky is not drawn twice a pixel', () => {
    const earth = new Earth()

    earth.addPlugin(new LensDroplets({ amount: 0.5 }))
    const color = vec4(sin(screenUV.x.mul(0.1234))) as unknown as Node
    const { outputNode } = new EarthRenderPipeline(earth).buildOutput({ color, depth: float(0.5) as never, camera: new PerspectiveCamera() })
    const evaluations = generateFragmentShader(outputNode)
      .split('\n')
      .filter(line => line.includes('0.1234'))

    // Once standing by, once removed: each in a branch (indented), never on the way to the drops.
    expect(evaluations).toHaveLength(2)
    for (const line of evaluations) expect(line).toMatch(/^\t\t+/)
  })

  it('register fused and target passes in the radiance stage, and keep them standing by at a rate or amount of 0', () => {
    const earth = new Earth()
    const lightning = new Lightning()
    const lens = new LensDroplets()

    earth.addPlugin(lightning)
    earth.addPlugin(lens)
    const pipeline = attachedPipeline(earth)
    const report = pipeline.inspect()

    expect(report).toContainEqual(expect.objectContaining({ name: 'lightning', stage: 'radiance', active: true, timing: 'fused' }))
    expect(report).toContainEqual(expect.objectContaining({ name: 'lens-droplets', stage: 'radiance', active: true, timing: 'unavailable' }))
    lightning.setSettings({ flashesPerMinute: 0 })
    lens.setSettings({ amount: 0 })
    expect(earth.renderPasses.has('lightning')).toBe(true)
    expect(lightning.inspect().drawing).toBe(false)
    expect(lens.inspect().drawing).toBe(false)
    pipeline.dispose()
  })
})

describe('Lightning and LensDroplets, registration and settings', () => {
  it('reject values out of range, stating the fix', () => {
    expect(() => new Lightning({ flashesPerMinute: 100 })).toThrow(/between 0 \(none\) and 60/)
    expect(() => new Lightning({ boltShare: 1.5 })).toThrow(/between 0 \(no bolts\) and 1/)
    expect(() => new Lightning({ cloudBaseMeters: 0 })).toThrow(/cloudBaseMeters must be over 0/)
    expect(() => new Lightning({ farthestBoltMeters: 1000 })).toThrow(/farthestBoltMeters must be 2500 or more/)
    expect(() => new LensDroplets({ amount: 2 })).toThrow(/between 0 \(dry\) and 1/)
  })

  it('follow a weather: lightning in the storm, a wet lens in rain, dry in snow', () => {
    const earth = new Earth()
    const lightning = new Lightning()
    const lens = new LensDroplets()

    earth.addPlugin(lightning)
    earth.addPlugin(lens)
    const weather = new Weather({ preset: 'storm' })

    weather.driveLightning(lightning)
    weather.driveLensDroplets(lens)
    expect(lightning.settings.flashesPerMinute).toBe(6)
    expect(lightning.settings.cloudBaseMeters).toBe(weather.state.cloudAltitudeMeters)
    // Within the storm's haze, where a bolt still shows.
    expect(lightning.settings.farthestBoltMeters).toBeCloseTo(0.8 * weather.state.visibilityMeters)
    expect(lens.settings.amount).toBeCloseTo(LENS_WETNESS_IN_DOWNPOUR * 0.8)
    expect(lens.settings.ceilingMeters).toBe(800)
    weather.setSettings({ preset: 'snow' })
    expect(lightning.settings.flashesPerMinute).toBe(0)
    expect(lens.settings.amount).toBe(0)
    expect(lightning.inspect().drawing).toBe(false)
    expect(lens.inspect().drawing).toBe(false)
    expect(lensDropletsSettingsForWeather(resolveWeatherState({ preset: 'clear' })).amount).toBe(0)
  })
})
