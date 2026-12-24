// @vitest-environment happy-dom
import { Group, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnchorHtml, type AnchorHtmlOptions } from '../src/core/AnchorHtml.js'
import { anchoredTransform, anchorFraction, anchorRotation } from '../src/core/anchorLayout.js'
import { setCameraView } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import type { GroundedTuple } from '../src/core/geographicTuple.js'
import { ScreenOverlay } from '../src/core/ScreenOverlay.js'

const WIDTH_PIXELS = 800
const HEIGHT_PIXELS = 600
const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(WIDTH_PIXELS, HEIGHT_PIXELS) } as unknown as WebGPURenderer
/** An anchored `div` at a position. */
const anchorHtml = (position: GroundedTuple, options: Partial<AnchorHtmlOptions> = {}) =>
  new AnchorHtml({ element: document.createElement('div'), position, ...options })
const createMap = () => {
  const earth = new Earth()
  const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)
  const container = document.createElement('div')

  document.body.append(container)
  setCameraView(camera, { center: [0, 0], distanceMeters: 2_000_000, pitchDegrees: -90 })
  earth.update(camera, renderer, 0)

  return { earth, camera, container }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
/** A terrain with no tiles: raycasts find nothing, but elements following it still spend their budget. */
const withEmptyTerrain = (earth: Earth): void => {
  ;(earth as unknown as { terrain: object }).terrain = {
    object: new Group(),
    loading: false,
    raycast: () => Infinity,
    sampleElevation: () => null,
    update() {},
    dispose() {},
  }
}
/** Runs earth.update with the clock moved on by a 60 fps frame each time. */
const frames = (earth: Earth, camera: PerspectiveCamera, count: number, move: (frame: number) => void = () => {}) => {
  let now = performance.now()
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)

  for (let frame = 0; frame < count; frame++) {
    now += 1000 / 60
    move(frame)
    earth.update(camera, renderer, 1 / 60)
  }

  clock.mockRestore()
}

describe('anchors and offsets', () => {
  it('puts each anchor of the box on the point', () => {
    expect(anchorFraction('bottom')).toEqual({ x: 0.5, y: 1 })
    expect(anchorFraction('top-left')).toEqual({ x: 0, y: 0 })
    expect(anchorFraction('right')).toEqual({ x: 1, y: 0.5 })
    expect(anchorFraction('center')).toEqual({ x: 0.5, y: 0.5 })
  })

  it('writes a pixel-rounded transform that turns around the anchor', () => {
    expect(anchoredTransform({ xPixels: 10.4, yPixels: 20.6 }, { anchor: 'bottom' })).toBe('translate(10px, 21px) translate(-50%, -100%)')
    expect(
      anchoredTransform({ xPixels: 10, yPixels: 20 }, { anchor: 'top-left', offset: { xPixels: 5, yPixels: 5 }, rotationDegrees: 30, tiltDegrees: 40 }),
    ).toBe('translate(15px, 25px) translate(0%, 0%) rotateX(40deg) rotateZ(30deg)')
  })

  it('turns with the map and lays on the ground only when aligned to the map', () => {
    expect(anchorRotation({ rotationDegrees: 10, rotationAlignment: 'viewport', pitchAlignment: 'viewport' }, 30, -45)).toEqual({
      rotationDegrees: 10,
      tiltDegrees: 0,
    })
    expect(anchorRotation({ rotationDegrees: 10, rotationAlignment: 'map', pitchAlignment: 'viewport' }, 30, -45)).toEqual({
      rotationDegrees: -20,
      tiltDegrees: 0,
    })
    expect(anchorRotation({ rotationDegrees: 0, rotationAlignment: 'viewport', pitchAlignment: 'map' }, 30, -45)).toEqual({
      rotationDegrees: 0,
      tiltDegrees: 45,
    })
    expect(anchorRotation({ rotationDegrees: 0, rotationAlignment: 'map', pitchAlignment: 'auto' }, 0, -90)).toEqual({ rotationDegrees: 0, tiltDegrees: 0 })
    expect(anchorRotation({ rotationDegrees: 0, rotationAlignment: 'viewport', pitchAlignment: 'auto' }, 0, -10)).toEqual({
      rotationDegrees: 0,
      tiltDegrees: 0,
    })
    expect(anchorRotation({ rotationDegrees: 0, rotationAlignment: 'viewport', pitchAlignment: 'map' }, 0, 0).tiltDegrees).toBe(85)
  })
})

describe('AnchorHtml, following the camera and hiding', () => {
  it('lands on the point earth.camera.project gives, and follows the camera in the same update', () => {
    const { earth, camera, container } = createMap()
    const anchored = anchorHtml([2, 1, 0], { anchor: 'bottom' }).addTo(earth, container)
    const expected = earth.camera.project([2, 1])

    expect(anchored.visibility).toBe('visible')
    expect(anchored.screenPosition.xPixels).toBeCloseTo(expected.xPixels, 6)
    expect(anchored.screenPosition.yPixels).toBeCloseTo(expected.yPixels, 6)
    expect(anchored.element.style.transform).toBe(`translate(${Math.round(expected.xPixels)}px, ${Math.round(expected.yPixels)}px) translate(-50%, -100%)`)

    setCameraView(camera, { center: [1, 0.5], distanceMeters: 1_000_000, pitchDegrees: -60, headingDegrees: 20 })
    earth.update(camera, renderer, 0)
    const moved = earth.camera.project([2, 1])

    expect(Math.abs(anchored.screenPosition.xPixels - moved.xPixels)).toBeLessThan(1e-6)
    expect(Math.abs(anchored.screenPosition.yPixels - moved.yPixels)).toBeLessThan(1e-6)
  })

  it('hides behind the globe and behind the camera', () => {
    const { earth, camera, container } = createMap()
    const front = anchorHtml([0, 0, 0]).addTo(earth, container)
    const back = anchorHtml([180, 0, 0]).addTo(earth, container)
    // Just past the visible limb: inside the screen's direction but beyond the horizon.
    const limb = anchorHtml([80, 0, 0]).addTo(earth, container)

    setCameraView(camera, { center: [0, 0], distanceMeters: 20_000_000, pitchDegrees: -90 })
    earth.update(camera, renderer, 0)
    expect(front.visibility).toBe('visible')
    expect(back.visibility).toBe('hidden')
    expect(limb.visibility).toBe('hidden')
    expect(back.element.dataset.visibility).toBe('hidden')
    expect(earth.camera.project([80, 0]).visible).toBe(false)

    // A point above the camera, behind it when the camera looks down.
    const above = anchorHtml([0, 0, 30_000_000]).addTo(earth, container)

    expect(above.visibility).toBe('hidden')
  })

  it('places an element added between frames at once, and shares one layer per container', () => {
    const { earth, container } = createMap()
    const first = anchorHtml([0, 0]).addTo(earth, container)
    const second = anchorHtml([1, 0]).addTo(earth, container)

    expect(container.querySelectorAll('[data-earthkit-anchors]')).toHaveLength(1)
    expect(first.element.style.transform).not.toBe('')
    expect(container.style.position).toBe('relative')
    first.remove()
    expect(container.querySelectorAll('[data-earthkit-anchors]')).toHaveLength(1)
    second.remove()
    expect(container.querySelector('[data-earthkit-anchors]')).toBeNull()
    expect(container.style.position).toBe('')
  })
})

describe('AnchorHtml, attributes, styles and setPosition', () => {
  it('only places: an attribute to find it by, inline styles, and no stylesheet', () => {
    const { earth, container } = createMap()
    const placed = anchorHtml([0, 0]).addTo(earth, container)

    expect(placed.element.hasAttribute('data-earthkit-anchor')).toBe(true)
    expect(placed.element.className).toBe('')
    expect(placed.element.style.position).toBe('absolute')
    expect(container.querySelector('[data-earthkit-anchors]')).not.toBeNull()
    expect(document.head.querySelector('style')).toBeNull()
  })

  it('hides with inline styles and fades behind terrain', () => {
    const { earth, camera, container } = createMap()
    const front = anchorHtml([0, 0, 0], { occludedOpacity: 0.5 }).addTo(earth, container)
    const back = anchorHtml([180, 0, 0]).addTo(earth, container)

    setCameraView(camera, { center: [0, 0], distanceMeters: 20_000_000, pitchDegrees: -90 })
    earth.update(camera, renderer, 0)
    expect(front.element.style.visibility).toBe('')
    expect(back.element.style.visibility).toBe('hidden')
  })

  it('moves with setPosition, and reads a ground height it was given', () => {
    const { earth, container } = createMap()
    const placed = anchorHtml([0, 0]).addTo(earth, container)

    placed.setPosition([2, 1], 120)
    expect(placed.getPosition()).toEqual([2, 1, 120])
    expect(placed.getHeight()).toBe('terrain')
    placed.setPosition([2, 1, 50])
    expect(placed.getPosition()).toEqual([2, 1, 50])
    expect(placed.geographicPosition).toEqual([2, 1, 50])
  })

  it('follows the map heading when aligned to the map', () => {
    const { earth, camera, container } = createMap()
    const anchored = anchorHtml([0, 0, 0], { rotationAlignment: 'map', rotationDegrees: 10 }).addTo(earth, container)

    setCameraView(camera, { center: [0, 0], distanceMeters: 1_000_000, pitchDegrees: -90, headingDegrees: 40 })
    earth.update(camera, renderer, 0)
    // Pitch 'auto' follows the map alignment: looking straight down, no tilt.
    expect(anchored.element.style.transform).toMatch(/rotateZ\(-30(\.\d+)?deg\)$/)
  })
})

describe('terrain checks', () => {
  it('serve every element in turn, however many share the per-frame budget', () => {
    const { earth, camera, container } = createMap()

    withEmptyTerrain(earth)
    const elements = Array.from({ length: 100 }, (_value, index) =>
      anchorHtml([(index % 10) * 0.5 - 2.5, Math.floor(index / 10) * 0.5 - 2.5]).addTo(earth, container),
    )
    const checked = () =>
      elements.filter(anchored => (anchored as unknown as { occlusionCheck: { lastCheckSceneVersion: number } }).occlusionCheck.lastCheckSceneVersion !== -1)
        .length

    // 100 elements, 2 raycasts each, 4 a frame: 50 frames while the camera keeps moving.
    frames(earth, camera, 60, frame => setCameraView(camera, { center: [frame * 1e-4, 0], distanceMeters: 2_000_000, pitchDegrees: -90 }))
    expect(checked()).toBe(100)
  })

  it('ask for a later frame when a stale check had to wait, and stop once all are settled', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { earth, camera, container } = createMap()

    withEmptyTerrain(earth)
    for (let index = 0; index < 10; index++) anchorHtml([index * 0.1, 0]).addTo(earth, container)

    let requests = 0

    earth.addEventListener('framerequest', () => requests++)
    frames(earth, camera, 1)
    requests = 0
    vi.advanceTimersByTime(300)
    expect(requests).toBe(1)
    // Enough frames, spread over time, to check them all: no more requests after that.
    for (let round = 0; round < 10; round++) {
      frames(earth, camera, 16)
      vi.advanceTimersByTime(300)
    }

    requests = 0
    frames(earth, camera, 16)
    vi.advanceTimersByTime(300)
    expect(requests).toBe(0)
  })
})

describe('terrain checks while loading and hidden', () => {
  it('do not ask for frames while a download is pending and nothing changed', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { earth, camera, container } = createMap()

    ;(earth as unknown as { terrain: object }).terrain = {
      object: new Group(),
      loading: true,
      raycast: () => Infinity,
      sampleElevation: () => null,
      tiles: { stats: { loaded: 3 }, visibleTiles: new Set() },
      update() {},
      dispose() {},
    }
    for (let index = 0; index < 5; index++) anchorHtml([index * 0.1, 0]).addTo(earth, container)

    for (let round = 0; round < 5; round++) {
      frames(earth, camera, 16)
      vi.advanceTimersByTime(300)
    }

    let requests = 0

    earth.addEventListener('framerequest', () => requests++)
    frames(earth, camera, 16)
    vi.advanceTimersByTime(300)
    expect(requests).toBe(0)
  })

  it('keep reading the terrain under a hidden element until a height is found', () => {
    const { earth, camera, container } = createMap()

    withEmptyTerrain(earth)
    const anchored = anchorHtml([180, 0]).addTo(earth, container)
    const reads = vi.spyOn(earth.camera, 'queryTerrainElevation')

    frames(earth, camera, 40, frame => setCameraView(camera, { center: [frame * 1e-4, 0], distanceMeters: 2_000_000, pitchDegrees: -90 }))
    expect(anchored.visibility).toBe('hidden')
    // No tile there: read again at the interval (40 frames ≈ 0.67 s ≈ 3 reads), not once and never again.
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})

describe('ScreenOverlay', () => {
  it('updates through ScreenOverlay only while something is on the earth', () => {
    const { earth, container } = createMap()
    const anchored = anchorHtml([0, 0]).addTo(earth, container)

    expect(earth.hasEventListener('update', (ScreenOverlay.of(earth) as unknown as { onUpdate: () => void }).onUpdate)).toBe(true)
    anchored.remove()
    expect(earth.hasEventListener('update', (ScreenOverlay.of(earth) as unknown as { onUpdate: () => void }).onUpdate)).toBe(false)
  })
})
