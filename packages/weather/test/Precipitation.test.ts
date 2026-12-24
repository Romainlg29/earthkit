import { Earth } from '@earthkit/globe'
import { EarthRenderPipeline } from '@earthkit/globe/rendering'
import { type PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, type Vector2 } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { LensDroplets, Precipitation, PRECIPITATION_PASS_ORDER } from '../src/effects/index.js'
import { PRECIPITATION_DEFAULTS, precipitationDensity, Weather } from '../src/index.js'

const attachedPipeline = (earth: Earth) => {
  const renderPipeline = { renderer: {}, outputNode: null, outputColorTransform: true, needsUpdate: false } as unknown as RenderPipeline
  const color = vec4(1, 1, 1, 1) as unknown as Node
  const scenePass = { getTextureNode: (name: string) => (name === 'output' ? color : float(0.5)) } as unknown as PassNode
  const pipeline = new EarthRenderPipeline(earth)

  pipeline.attach(renderPipeline, scenePass, new PerspectiveCamera())

  return pipeline
}

/** A camera `heightMeters` over the equator at longitude 0, looking anywhere. */
const cameraAt = (heightMeters: number): PerspectiveCamera => {
  const camera = new PerspectiveCamera()

  camera.position.set(6_378_137 + heightMeters, 0, 0)

  return camera
}

/** Runs one frame of the effect's `onUpdate`, as `earth.update` would. */
const frame = (effect: Precipitation | LensDroplets, earth: Earth, camera: PerspectiveCamera): boolean => {
  const update = (effect as unknown as { update(frame: PluginFrame): boolean }).update.bind(effect)

  return update({ earth, camera, deltaSeconds: 1 / 60, morph: earth.view.morph, renderer: null as never })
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

  it('stands by while nothing falls: the same pass stays, drawing nothing, until it rains', () => {
    const earth = new Earth()
    const rain = new Precipitation({ millimetersPerHour: 0 })

    earth.addPlugin(rain)
    const pass = earth.renderPasses.get('precipitation')

    expect(pass).toBeDefined()
    expect(rain.inspect()).toMatchObject({ active: true, registered: true, drawing: false })
    rain.setSettings({ millimetersPerHour: 2 })
    expect(earth.renderPasses.get('precipitation')).toBe(pass)
    expect(rain.inspect()).toMatchObject({ active: true, drawing: true })
    rain.active = false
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
})

describe('Precipitation, following the weather', () => {
  it('follows a weather, and stops falling when it clears', () => {
    const earth = new Earth()
    const precipitation = new Precipitation()

    earth.addPlugin(precipitation)
    const weather = new Weather({ preset: 'snow', windSpeedMetersPerSecond: 3 })

    weather.drivePrecipitation(precipitation)
    expect(precipitation.settings).toMatchObject({ kind: 'snow', millimetersPerHour: 1.5, windSpeedMetersPerSecond: 3, ceilingMeters: 600, intensity: 1 })
    weather.setSettings({ preset: 'clear' })
    expect(precipitation.settings.millimetersPerHour).toBe(0)
    expect(precipitation.inspect().drawing).toBe(false)
  })

  it('does no per-frame work while its pass is off, and catches up with the camera when it comes back', () => {
    const earth = new Earth()
    const rain = new Precipitation({ millimetersPerHour: 0 })

    earth.addPlugin(rain)
    const camera = cameraAt(200)
    const updateMatrixWorld = vi.spyOn(camera, 'updateMatrixWorld')

    expect(frame(rain, earth, camera)).toBe(false)
    expect(frame(rain, earth, camera)).toBe(false)
    expect(updateMatrixWorld).not.toHaveBeenCalled()

    // The camera moved while it was off: the first frame drawn after it comes back already follows it.
    camera.position.set(6_378_137 + 50, 0, 0)
    rain.setSettings({ millimetersPerHour: 5 })
    const uniforms = rain as unknown as { cameraHeightMeters: { value: number }; visibility: { value: number }; toLocal: { value: { elements: number[] } } }

    expect(uniforms.cameraHeightMeters.value).toBeCloseTo(50, 3)
    expect(uniforms.visibility.value).toBe(1)
    // East-north-up at longitude 0 on the equator: up is +x, so the third row of the matrix (stored by columns) is (1, 0, 0).
    const [, , upX, , , upY, , , upZ] = uniforms.toLocal.value.elements

    expect([upX, upY, upZ].map(value => Math.round(value!))).toEqual([1, 0, 0])
    expect(frame(rain, earth, camera)).toBe(true)
  })

  it('reports the camera’s height and the visibility now while its pass is off', () => {
    const earth = new Earth()
    const rain = new Precipitation({ millimetersPerHour: 4, ceilingMeters: 1000 })

    earth.addPlugin(rain)
    const camera = cameraAt(300)

    frame(rain, earth, camera)
    rain.active = false
    camera.position.set(6_378_137 + 5000, 0, 0)
    frame(rain, earth, camera)
    expect(rain.inspect()).toMatchObject({ active: false, visibility: 0 })
    expect(rain.inspect().cameraHeightMeters).toBeCloseTo(5000, 3)
  })
})

describe('LensDroplets', () => {
  it('does no per-frame work while disabled, and wets again when turned back on', () => {
    const earth = new Earth()
    const lens = new LensDroplets({ amount: 0.5 })

    earth.addPlugin(lens)
    const camera = cameraAt(100)

    lens.active = false
    const updateMatrixWorld = vi.spyOn(camera, 'updateMatrixWorld')

    expect(frame(lens, earth, camera)).toBe(false)
    expect(updateMatrixWorld).not.toHaveBeenCalled()
    expect(lens.inspect()).toMatchObject({ active: false, wetness: 0 })
    lens.active = true
    expect(frame(lens, earth, camera)).toBe(true)
    expect(lens.inspect()).toMatchObject({ active: true, wetness: 0.5 })
  })

  it('runs its drops down the screen while wet, and not at all looking straight down', () => {
    const earth = new Earth()
    const lens = new LensDroplets({ amount: 0.5 })
    const { down, travel } = lens as unknown as { down: { value: Vector2 }; travel: { value: number } }
    const camera = cameraAt(100)

    earth.addPlugin(lens)
    // Upright, looking north: down is down the screen.
    camera.up.set(1, 0, 0)
    camera.lookAt(camera.position.x, 0, 1000)
    frame(lens, earth, camera)
    const upright = travel.value

    expect(upright).toBeGreaterThan(0)
    expect(down.value.x).toBeCloseTo(0)
    expect(down.value.y).toBeCloseTo(1)
    // Rolled onto either side, down is that side of the screen.
    camera.up.set(0, 1, 0)
    camera.lookAt(camera.position.x, 0, 1000)
    frame(lens, earth, camera)
    expect(down.value.x).toBeCloseTo(1)
    camera.up.set(0, -1, 0)
    camera.lookAt(camera.position.x, 0, 1000)
    frame(lens, earth, camera)
    expect(down.value.x).toBeCloseTo(-1)
    expect(travel.value).toBeCloseTo(3 * upright)
    const direction = down.value.clone()

    // Straight down, gravity pulls into the glass: the drops stay, and keep their direction.
    camera.up.set(0, 0, 1)
    camera.lookAt(0, 0, 0)
    frame(lens, earth, camera)
    expect(travel.value).toBeCloseTo(3 * upright)
    expect(down.value).toEqual(direction)
    // Dry, nothing runs.
    lens.setSettings({ amount: 0 })
    frame(lens, earth, camera)
    expect(travel.value).toBeCloseTo(3 * upright)
  })
})
