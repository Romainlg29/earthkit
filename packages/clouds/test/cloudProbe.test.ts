import { Vector3 } from 'three'
import type { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { CloudProbe } from '../src/index.js'
import { Clouds } from '../src/index.js'
import type { CloudProbeSource } from '../src/cloudProbe.js'
import { atmosphereUnder, install } from './installClouds.js'

interface OpenProbe {
  source: CloudProbeSource
  pass: { atmosphere: null; quad: { render: () => void }; material: { dispose: () => void }; target: { dispose: () => void }; ready: boolean } | null
}

const pixels = (extinction: number, sun: number, green: number, written = 2): Float32Array => new Float32Array([extinction, sun, 0, 0, 0, green, 0, written])

/** A probe over a pass and a renderer that draw nothing: each read-back answers when the test says. */
const open = () => {
  const clouds = new Clouds()
  const probe = clouds.createProbe()
  const inner = probe as unknown as OpenProbe
  const requestFrame = vi.fn()
  const disposed = vi.fn()
  const answers: ((pixels: Float32Array) => void)[] = []

  inner.source = { ...inner.source, requestFrame }
  inner.pass = { atmosphere: null, quad: { render: () => {} }, material: { dispose: disposed }, target: { dispose: disposed }, ready: true }
  const renderer = {
    initialized: true,
    readRenderTargetPixelsAsync: () =>
      new Promise<Float32Array>(resolve => {
        answers.push(resolve)
      }),
    getRenderTarget: () => null as RenderTarget | null,
    getMRT: () => null,
    getRenderObjectFunction: () => null,
    getClearColor: (color: unknown) => color,
    getClearAlpha: () => 1,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getPixelRatio: () => 1,
    getScissor: (box: unknown) => box,
    getViewport: (box: unknown) => box,
    getScissorTest: () => false,
    setClearColor: () => {},
    setRenderTarget: () => {},
    setMRT: () => {},
    setRenderObjectFunction: () => {},
    setPixelRatio: () => {},
    setScissorTest: () => {},
    setScissor: () => {},
    setViewport: () => {},
  } as unknown as WebGPURenderer
  const settle = (): Promise<void> =>
    new Promise(resolve => {
      setTimeout(resolve, 0)
    })
  const update = (isDrawn = true): void => probe.update(renderer, null, 0, isDrawn)

  probe.position.set(6_380_000, 0, 0)

  return { clouds, probe, answers, requestFrame, disposed, settle, update }
}

const expectClear = (probe: CloudProbe): void => {
  expect(probe.isReady).toBe(false)
  expect(probe.reading).toEqual({ extinctionPerMeter: 0, sunTransmittance: 1, radiance: new Vector3() })
}

describe('a cloud probe', () => {
  it('reads clear air until its first reading lands, then the cloud', async () => {
    const { probe, answers, requestFrame, settle, update } = open()

    expectClear(probe)
    update()
    expectClear(probe)
    answers[0]!(pixels(0.25, 0.5, 0.125))
    await settle()

    expect(probe.isReady).toBe(true)
    expect(probe.reading).toEqual({ extinctionPerMeter: 0.25, sunTransmittance: 0.5, radiance: new Vector3(0, 0.125, 0) })
    expect(requestFrame).toHaveBeenCalledTimes(1)
  })

  it('keeps one reading in flight, and asks for the frame that reads what changed meanwhile', async () => {
    const { probe, answers, requestFrame, settle, update } = open()

    update()
    answers[0]!(pixels(0, 1, 0))
    await settle()
    requestFrame.mockClear()
    update()
    probe.position.x += 1
    update()
    expect(answers).toHaveLength(2)
    answers[1]!(pixels(0, 1, 0))
    await settle()
    expect(requestFrame).toHaveBeenCalledTimes(1)
    update()
    answers[2]!(pixels(0, 1, 0))
    await settle()

    expect(requestFrame).toHaveBeenCalledTimes(1)
  })

  it('asks for a frame when its clouds came back while a reading was in flight', async () => {
    const { probe, answers, requestFrame, settle, update } = open()

    update()
    probe.clear()
    probe.release()
    update()
    answers[0]!(pixels(0.25, 0.5, 0.125))
    await settle()

    expectClear(probe)
    expect(requestFrame).toHaveBeenCalledTimes(1)
  })

  it('asks for no frame once it stops changing', async () => {
    const { answers, requestFrame, settle, update } = open()

    update()
    answers[0]!(pixels(0.25, 0.5, 0.125))
    await settle()
    update()
    // Skipped with nothing changed: a frame asked for here would start the clouds' settling frames again, without end.
    update()
    answers[1]!(pixels(0.25, 0.5, 0.125))
    await settle()

    expect(requestFrame).toHaveBeenCalledTimes(1)
  })
})

describe('a cloud probe with nothing to read', () => {
  it('ignores a target the shader has not drawn yet', async () => {
    const { probe, answers, settle, update } = open()

    update()
    answers[0]!(pixels(0, 0, 0, 0))
    await settle()

    expectClear(probe)
  })

  it('goes back to clear air where no volume is drawn, whatever was in flight', async () => {
    const { probe, answers, settle, update } = open()

    update()
    answers[0]!(pixels(0.25, 0.5, 0.125))
    await settle()
    update()
    update(false)
    answers[1]!(pixels(0.25, 0.5, 0.125))
    await settle()

    expectClear(probe)
  })

  it('drops its first reading when the volume went away before it landed', async () => {
    const { probe, answers, requestFrame, settle, update } = open()

    update()
    update(false)
    answers[0]!(pixels(0.25, 0.5, 0.125))
    await settle()

    expectClear(probe)
    expect(requestFrame).not.toHaveBeenCalled()
  })

  it('reads nothing before it is given a position', () => {
    const { probe, answers, update } = open()

    probe.position.set(0, 0, 0)
    update()

    expect(answers).toHaveLength(0)
  })

  it('frees its GPU resources when it is disposed and when its clouds are uninstalled', () => {
    const first = open()

    first.probe.dispose()
    expect(first.disposed).toHaveBeenCalledTimes(2)
    first.update()
    expect(first.answers).toHaveLength(0)

    const second = open()

    install(second.clouds, atmosphereUnder()).dispose()
    expect(second.disposed).toHaveBeenCalledTimes(2)
    expectClear(second.probe)
  })
})
