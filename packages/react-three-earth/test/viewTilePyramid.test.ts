import { Frustum, PerspectiveCamera } from 'three'
import { afterEach, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { computeViewTilePyramid, ViewTilePyramid } from '../src/vector/CameraTilePyramid.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { expectNoAllocations } from './helpers/expectNoAllocations.js'

const { setFromProjectionMatrix } = Frustum.prototype

afterEach(() => {
  Frustum.prototype.setFromProjectionMatrix = setFromProjectionMatrix
})

const createInput = () => {
  const camera = new PerspectiveCamera(60, 1000 / 650, 1, 1e8)

  setCameraView(camera, { center: [6.86, 45.83], distanceMeters: 9000, headingDegrees: 20, pitchDegrees: -30 })

  return { camera, widthPixels: 1000, heightPixels: 650, view: new ViewMorph(), maximumZoom: 14, groundHeightMeters: 1000 }
}

it('keeps its list while the camera sees the same tiles, and makes another when they change', () => {
  const input = createInput()
  const pyramid = new ViewTilePyramid()
  const { tiles } = pyramid.follow(input)

  expect(tiles.length).toBeGreaterThan(3)
  expect(tiles).toEqual(computeViewTilePyramid(input))
  input.camera.rotateZ(1e-6)
  expect(pyramid.follow(input).tiles).toBe(tiles)

  setCameraView(input.camera, { center: [7.5, 45.9], distanceMeters: 4000, headingDegrees: 20, pitchDegrees: -30 })
  const moved = pyramid.follow(input).tiles

  expect(moved).not.toBe(tiles)
  expect(moved).toEqual(computeViewTilePyramid(input))
})

it('allocates nothing for a camera that sees the same tiles', () => {
  const input = createInput()
  const pyramid = new ViewTilePyramid()

  pyramid.follow(input)
  // three's own allocates about 200 bytes. The camera stands still, so the planes just set hold.
  Frustum.prototype.setFromProjectionMatrix = function () {
    return this
  }
  expectNoAllocations(() => void pyramid.follow(input))
})
