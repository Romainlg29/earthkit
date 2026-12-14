import { PerspectiveCamera } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { formatViewHash, parseViewHash } from '../src/core/viewHash.js'
import { createEarth, HEIGHT_PIXELS, PARIS, renderer, TOKYO, WIDTH_PIXELS } from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('initialView', () => {
  it('does not stop an animation called before the first frame; it starts from the initial view', async () => {
    const earth = new Earth({ initialView: { ...TOKYO, zoom: 9, pitchDegrees: -90 } })
    const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)
    const done = earth.camera.easeTo({ zoom: 11 }, { durationSeconds: 0.5 })

    earth.update(camera, renderer, 1 / 60)
    expect(earth.camera.getView().center[0]).toBeCloseTo(TOKYO.center[0], 6)
    let frames = 0

    while (earth.update(camera, renderer, 1 / 60) && frames < 1000) frames++

    await expect(done).resolves.toBe(true)
    expect(earth.camera.getView().zoom).toBeCloseTo(11, 6)
  })

  it("counts at most one frame of the host's idle time on the first step", () => {
    const { earth } = createEarth()

    void earth.camera.flyTo({ ...PARIS, zoom: 12 }, { durationSeconds: 2 })
    // A vanilla host rendering on demand, idle for 5 s before this frame.
    expect(earth.camera.advanceAnimation(5)).toBe(true)
  })

  it('applies on the first update, once the camera is known', () => {
    const earth = new Earth({ initialView: { ...PARIS, zoom: 9, pitchDegrees: -70 } })
    const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)

    earth.update(camera, renderer, 1 / 60)
    const view = earth.camera.getView()

    expect(view.center[0]).toBeCloseTo(PARIS.center[0], 6)
    expect(view.zoom).toBeCloseTo(9, 6)
    expect(view.pitchDegrees).toBeCloseTo(-70, 4)
  })
})

describe('view hash', () => {
  it('round-trips the view in MapLibre format', () => {
    const view = { zoom: 12.3456, center: [2.294_48, 48.858_37, 0] as [number, number, number], headingDegrees: -30.04, pitchDegrees: -40 }
    const hash = formatViewHash(view)

    expect(hash).toBe('#12.35/48.85837/2.29448/-30/50')
    expect(parseViewHash(hash)).toEqual({ zoom: 12.35, center: [2.294_48, 48.858_37], headingDegrees: -30, pitchDegrees: -40 })
  })

  it('leaves out heading and pitch when they are 0, and rejects other hashes', () => {
    expect(formatViewHash({ zoom: 3, center: [20, 10, 0], headingDegrees: 0, pitchDegrees: -90 })).toBe('#3/10/20')
    expect(parseViewHash('#3/10/20')).toEqual({ zoom: 3, center: [20, 10], headingDegrees: 0, pitchDegrees: -90 })
    expect(parseViewHash('#map')).toBeNull()
    expect(parseViewHash('#3/100/20')).toBeNull()
    expect(parseViewHash('')).toBeNull()
  })
})
