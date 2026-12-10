import { Object3D, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { createFlightPath, cubicBezier, fitBoundsOnMap, flightDurationSeconds, mercatorDistancePixels, toViewPadding } from '../src/core/cameraAnimation.js'
import { Earth } from '../src/core/Earth.js'
import { EarthViewControls } from '../src/core/EarthViewControls.js'
import { CameraMotionDetector, EarthEventTracker, type EarthEventType } from '../src/core/events.js'
import { formatViewHash, parseViewHash } from '../src/core/viewHash.js'
import { createEarth, createElement } from './helpers/cameraAnimationHelpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pointer events (2 of 2)', () => {
  it('reports null on sky', () => {
    const { earth } = createEarth()

    earth.camera.jumpTo({ zoom: 12, pitchDegrees: 0 })
    const element = createElement()

    earth.attachPointerEvents(element as unknown as HTMLElement)
    let geographic: unknown = 'unset'

    earth.addEventListener('click', event => (geographic = event.geographic))
    element.fire('pointerdown', { clientX: 410, clientY: 30, isPrimary: true })
    element.fire('click', { clientX: 410, clientY: 30 })
    expect(geographic).toBeNull()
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
