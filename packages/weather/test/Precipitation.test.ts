import { Earth, EarthRenderPipeline } from '@earthkit/globe'
import { PerspectiveCamera } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { Precipitation, PRECIPITATION_PASS_ORDER } from '../src/effects/index.js'
import { PRECIPITATION_DEFAULTS, precipitationDensity, Weather } from '../src/index.js'

function attachedPipeline(earth: Earth) {
  const renderPipeline = { outputNode: null, outputColorTransform: true, needsUpdate: false } as unknown as RenderPipeline
  const color = vec4(1, 1, 1, 1) as unknown as Node
  const scenePass = { getTextureNode: (name: string) => (name === 'output' ? color : float(0.5)) } as unknown as PassNode
  const pipeline = new EarthRenderPipeline(earth)
  pipeline.attach(renderPipeline, scenePass, new PerspectiveCamera())
  return pipeline
}

describe('Precipitation', () => {
  it('registers a fused radiance pass after the clouds, and builds its nodes', () => {
    const earth = new Earth()
    const rain = new Precipitation()
    earth.addPlugin(rain)
    expect(earth.renderPasses.get('precipitation')).toMatchObject({ stage: 'radiance', order: PRECIPITATION_PASS_ORDER })
    const pipeline = attachedPipeline(earth)
    expect(pipeline.inspect()).toContainEqual(expect.objectContaining({ name: 'precipitation', active: true, timing: 'fused' }))
    pipeline.dispose()
  })

  it('drops its pass while nothing falls, and adds it back', () => {
    const earth = new Earth()
    const rain = new Precipitation({ millimetersPerHour: 0 })
    earth.addPlugin(rain)
    expect(earth.renderPasses.has('precipitation')).toBe(false)
    expect(rain.inspect()).toMatchObject({ enabled: true, active: false })
    rain.setSettings({ millimetersPerHour: 2 })
    expect(earth.renderPasses.has('precipitation')).toBe(true)
    rain.enabled = false
    expect(earth.renderPasses.has('precipitation')).toBe(false)
  })

  it('changes kind without a new pass, and leaves settings it is not given', () => {
    const earth = new Earth()
    const rain = new Precipitation({ windSpeedMetersPerSecond: 9 })
    earth.addPlugin(rain)
    const pass = earth.renderPasses.get('precipitation')
    rain.setSettings({ kind: 'snow', millimetersPerHour: undefined })
    expect(rain.settings).toMatchObject({ kind: 'snow', windSpeedMetersPerSecond: 9, millimetersPerHour: PRECIPITATION_DEFAULTS.millimetersPerHour })
    expect(earth.renderPasses.get('precipitation')).toBe(pass)
  })

  it('rejects values out of range, stating the fix, and keeps its settings', () => {
    const rain = new Precipitation()
    expect(() => rain.setSettings({ millimetersPerHour: -1 })).toThrow(/between 0 \(none\) and 100/)
    expect(() => rain.setSettings({ kind: 'hail' as never })).toThrow(/'rain' or 'snow'/)
    expect(rain.settings).toEqual(PRECIPITATION_DEFAULTS)
  })

  it('grows denser with the rate, snow faster than rain', () => {
    expect(precipitationDensity('rain', 0)).toBe(0)
    expect(precipitationDensity('rain', 3)).toBeCloseTo(0.5)
    expect(precipitationDensity('rain', 12)).toBeGreaterThan(precipitationDensity('rain', 4))
    expect(precipitationDensity('snow', 1)).toBeGreaterThan(precipitationDensity('rain', 1))
  })

  it('follows a weather, and stops falling when it clears', () => {
    const earth = new Earth()
    const precipitation = new Precipitation()
    earth.addPlugin(precipitation)
    const weather = new Weather({ preset: 'snow', windSpeedMetersPerSecond: 3 })
    weather.drivePrecipitation(precipitation)
    expect(precipitation.settings).toMatchObject({ kind: 'snow', millimetersPerHour: 1.5, windSpeedMetersPerSecond: 3, ceilingMeters: 600, intensity: 1 })
    weather.setSettings({ preset: 'clear' })
    expect(precipitation.settings.millimetersPerHour).toBe(0)
    expect(earth.renderPasses.has('precipitation')).toBe(false)
  })
})
