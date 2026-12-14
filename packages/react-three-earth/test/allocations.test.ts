import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Frustum, Matrix4, PerspectiveCamera, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { setCameraView, toCartesian } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import { CameraMotionDetector, EarthEventTracker } from '../src/core/events.js'
import { isOccludedByEllipsoid } from '../src/core/projection.js'
import { ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import { sortInPlace } from '../src/vector/symbols/sortInPlace.js'
import { SymbolPlacement, type PlacementCandidate } from '../src/vector/symbols/SymbolPlacement.js'
import { expectNoAllocations } from './helpers/expectNoAllocations.js'

const WIDTH_PIXELS = 800
const HEIGHT_PIXELS = 600
const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(WIDTH_PIXELS, HEIGHT_PIXELS) } as unknown as WebGPURenderer
const restingCamera = () => {
  const earth = new Earth({ view: '3d' })
  const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)

  earth.camera.setCamera(camera)
  earth.camera.setViewportSize(WIDTH_PIXELS, HEIGHT_PIXELS)
  setCameraView(camera, { center: [8, 47], distanceMeters: 50_000, headingDegrees: 30, pitchDegrees: -45 })
  earth.camera.setLimits({ minimumZoom: 2, maximumZoom: 18 })
  earth.update(camera, renderer, 1 / 60)

  return { earth, camera }
}

describe('expectNoAllocations', () => {
  it('passes for a function that allocates nothing', () => {
    let sum = 0

    expectNoAllocations(() => {
      sum += 1
    })
    expect(sum).toBeGreaterThan(0)
  })

  it('fails for a function that allocates an object per call', () => {
    const kept: unknown[] = []

    expect(() =>
      expectNoAllocations(() => {
        kept.length = 0
        kept.push({ count: 1, values: [1, 2, 3] })
      }),
    ).toThrow('expected no allocations')
  })
})

// Known gap: a whole `Earth.update` still allocates about 50 bytes a frame at rest: boxed doubles (`performance.now()` and
// the timestamps and deltas kept in fields), found with V8's sampling heap profiler. Change this test to `expectNoAllocations`
// alone once it does not: it then fails to say so. https://github.com/romainlg29/earthkit/issues/346
describe('allocation-free hot paths, the camera, culling and imagery', () => {
  it('the camera: the steps of a frame with the camera at rest', () => {
    const { earth, camera } = restingCamera()
    const motion = new CameraMotionDetector()
    const events = new EarthEventTracker()
    const state = { cameraMoved: false, busy: false }

    expectNoAllocations(() => {
      earth.camera.advanceAnimation(0)
      earth.camera.applyLimits()
      earth.view.update(camera, 0)
      state.cameraMoved = motion.update(camera, WIDTH_PIXELS, HEIGHT_PIXELS)
      events.update(state)
    }, 2_000)
  })

  it('the camera: a whole `earth.update` at rest still allocates', () => {
    const { earth, camera } = restingCamera()

    expect(() => expectNoAllocations(() => void earth.update(camera, renderer, 1 / 60), 2_000)).toThrow('expected no allocations')
  })

  it('culling: the ellipsoid occlusion test and the frustum point test', () => {
    const cameraPosition = toCartesian([0, 0, 400_000], new Vector3())
    const points = Array.from({ length: 64 }, (_value, index) => toCartesian([index * 5.6 - 180, index - 32, 0], new Vector3()))
    const camera = new PerspectiveCamera(60, 4 / 3, 1, 1e8)

    camera.position.copy(cameraPosition)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))

    expectNoAllocations(() => {
      for (const point of points) if (!isOccludedByEllipsoid(cameraPosition, point)) frustum.containsPoint(point)
    }, 2_000)
    expect(WGS84_ELLIPSOID.radius.x).toBeGreaterThan(0)
  })

  it('the imagery scheduler: an idle compositor each frame', () => {
    const compositor = new ImageryCompositor()
    const target = compositor.createTarget(4)
    const task = () => {}

    expectNoAllocations(() => {
      compositor.runBeforeNextRender(task)
      compositor.render(renderer)
      compositor.prioritize(target)
    }, 10_000)
  })
})

describe('allocation-free hot paths, label collision', () => {
  it('label collision: placing and fading a screen of labels', () => {
    const placement = new SymbolPlacement()
    const candidates = Array.from({ length: 200 }, (_value, index): PlacementCandidate => {
      const x = (index % 20) * 38 + 10
      const y = Math.floor(index / 20) * 50 + 10

      return {
        key: `label-${index % 150}`,
        xPixels: x,
        yPixels: y,
        minimumXPixels: x - 30,
        minimumYPixels: y - 8,
        maximumXPixels: x + 30,
        maximumYPixels: y + 8,
        boxes: null,
        anchorShifts: null,
        anchorScale: 1,
        anchorIndex: 0,
        anchorBoxStart: 0,
        hidden: false,
        layerIndex: index % 3,
        sortKey: 0,
        allowOverlap: false,
        ignorePlacement: false,
        order: index,
        fade: null,
        placed: false,
        match: null,
      }
    })

    expectNoAllocations(() => {
      placement.place(candidates, WIDTH_PIXELS, HEIGHT_PIXELS)
      // No time passes: V8 boxes a fractional number in the call and the division (16 bytes a frame, inherent), so only
      // the walk over every fade state is measured.
      placement.fade(0)
    }, 500)
  })
})

describe('sortInPlace', () => {
  it('orders like Array.sort for a comparator with no ties', () => {
    for (let trial = 0; trial < 200; trial++) {
      const items = Array.from({ length: trial }, (_value, index) => ({ key: Math.floor(Math.random() * 20), index }))
      const compare = (left: { key: number; index: number }, right: { key: number; index: number }) => left.key - right.key || left.index - right.index
      const expected = [...items].sort(compare)

      sortInPlace(items, compare)
      expect(items).toEqual(expected)
    }
  })
})
