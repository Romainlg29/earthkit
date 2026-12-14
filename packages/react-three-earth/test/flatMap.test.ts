import { BufferAttribute, BufferGeometry, MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { toInstancedGeometry } from '../src/tiles/FlatMapPlugin.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { WEB_MERCATOR_HALF_EXTENT_METERS } from '../src/view/webMercator.js'
import { flatMapCamera } from './helpers/viewFixtures.js'

describe('flat map like MapLibre, north, zoom limits and world copies', () => {
  it('looks north when it starts from straight down', () => {
    const { view, camera } = flatMapCamera(138.7, 35.4, 100_000)
    const screenUp = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).transformDirection(view.earthToFlat)

    expect(screenUp.y).toBeCloseTo(1, 6)
  })

  it('stops zooming out where the whole map height fills the screen, and centres it', () => {
    const { view, camera } = flatMapCamera(138.7, 35.4, 40_000_000)

    view.constrainFlatCamera(camera)
    const flat = camera.position.clone().applyMatrix4(view.earthToFlat)

    // Visible half height on the map, in Web Mercator metres, equals the map's half height
    expect(flat.z * Math.tan(MathUtils.degToRad(30))).toBeCloseTo(WEB_MERCATOR_HALF_EXTENT_METERS, 0)
    expect(flat.y).toBeCloseTo(0, 3)
  })

  it('never shows past the poles', () => {
    const { view, camera } = flatMapCamera(0, 84, 1_000_000)

    view.constrainFlatCamera(camera)
    const flat = camera.position.clone().applyMatrix4(view.earthToFlat)
    const northHalfExtent = flat.z * Math.tan(MathUtils.degToRad(30))

    expect(flat.y + northHalfExtent).toBeLessThanOrEqual(WEB_MERCATOR_HALF_EXTENT_METERS + 1e-3)
  })

  it('repeats the world east and west when zoomed out, and wraps the camera back after a long pan', () => {
    const { view, camera } = flatMapCamera(0, 0, 40_000_000)

    view.constrainFlatCamera(camera)
    view.updateWorldCopies(camera)
    expect(view.firstWorldCopy).toBe(-1)
    expect(view.worldCopyCount).toBe(3)

    // Pan one and a quarter worlds east: the camera comes back to the middle copy, a quarter world east
    const east = new Vector3(1, 0, 0).transformDirection(view.anchorFrame)

    camera.position.addScaledVector(east, 2.5 * WEB_MERCATOR_HALF_EXTENT_METERS * view.scale)
    camera.updateMatrixWorld()
    view.constrainFlatCamera(camera)
    const flat = camera.position.clone().applyMatrix4(view.earthToFlat)

    expect(flat.x - view.anchorMercatorXMeters).toBeCloseTo(0.5 * WEB_MERCATOR_HALF_EXTENT_METERS, 0)
  })
})

describe('flat map like MapLibre, returning to the globe', () => {
  it('goes back to the globe across ±180° without throwing the camera a world away', () => {
    const { view, camera } = flatMapCamera(179, 10, 100_000)

    // Pan 300 km east, past the antimeridian
    camera.position.add(new Vector3(1, 0, 0).transformDirection(view.anchorFrame).multiplyScalar(300_000))
    camera.updateMatrixWorld()
    const before = camera.position.clone()

    view.setMode('3d')
    view.update(camera, 0)
    expect(view.inspect().anchorLongitudeDegrees).toBeLessThan(-177)
    // The map re-anchors under the camera (a few km as the tangent plane turns), not a world width away
    expect(camera.position.distanceTo(before)).toBeLessThan(20_000)
  })

  it('eases the pole clamp in when switching to the map near the ground', () => {
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(60, 2, 1, 1e9)

    setCameraView(camera, { center: [0, 84.9], distanceMeters: 150_000, pitchDegrees: -90 })
    const before = camera.position.clone()

    view.setMode('2d', { durationSeconds: 1 })
    view.update(camera, 0)
    expect(camera.position.distanceTo(before)).toBeLessThan(1)
  })

  it('draws one copy on the globe', () => {
    const view = new ViewMorph()

    view.updateWorldCopies(new PerspectiveCamera())
    expect([view.firstWorldCopy, view.worldCopyCount, view.worldCopyReferenceXMeters]).toEqual([0, 1, view.anchorMercatorXMeters])
  })
})

describe('world copies as instances', () => {
  it('draws the same geometry, sharing attributes added later', () => {
    const geometry = new BufferGeometry()

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3))
    geometry.setIndex([0, 1, 2])
    const instanced = toInstancedGeometry(geometry)

    expect(instanced.instanceCount).toBe(1)
    expect(instanced.getAttribute('position')).toBe(geometry.getAttribute('position'))
    expect(instanced.index).toBe(geometry.index)
    // An imagery plugin adding UVs to either one reaches both
    geometry.setAttribute('layer_uv_0', new BufferAttribute(new Float32Array(6), 2))
    expect(instanced.getAttribute('layer_uv_0')).toBe(geometry.getAttribute('layer_uv_0'))
    expect(toInstancedGeometry(instanced)).toBe(instanced)
  })
})
