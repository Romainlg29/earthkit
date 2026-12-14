import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Box3, BufferAttribute, BufferGeometry, MathUtils, Matrix4, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { getFlatRegionBox } from '../src/tiles/EarthTilesRenderer.js'
import { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, HEIGHT_OFFSET_ATTRIBUTE } from '../src/tiles/FlatMapPlugin.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { latitudeToMercatorY, longitudeToMercatorX, mercatorScaleFactor } from '../src/view/webMercator.js'
import { degrees, FUJI } from './helpers/viewFixtures.js'

describe('ViewMorph frames, the map tangent at the anchor', () => {
  it('lays the map tangent at the anchor, true to scale there', () => {
    const view = new ViewMorph()

    view.setAnchor(FUJI.longitude, FUJI.latitude)
    const anchorFlat = view.geodeticToFlat(FUJI.longitude, FUJI.latitude, 0)

    expect(anchorFlat.clone().applyMatrix4(view.flatToEarth).distanceTo(view.anchorPosition)).toBeLessThan(1e-6)

    // 1 km east and north of the anchor on the globe and on the map, measured in the world
    for (const [dLongitude, dLatitude] of [
      [1, 0],
      [0, 1],
    ] as const) {
      const globeA = new Vector3()
      const globeB = new Vector3()
      const step = 1e-4

      WGS84_ELLIPSOID.getCartographicToPosition(FUJI.latitude, FUJI.longitude, 0, globeA)
      WGS84_ELLIPSOID.getCartographicToPosition(FUJI.latitude + dLatitude * step, FUJI.longitude + dLongitude * step, 0, globeB)
      const flatB = view.geodeticToFlat(FUJI.longitude + dLongitude * step, FUJI.latitude + dLatitude * step, 0).applyMatrix4(view.flatToEarth)
      const globeDistance = globeA.distanceTo(globeB)
      const mapDistance = view.anchorPosition.distanceTo(flatB)

      // Spherical Web Mercator on the ellipsoid: within 0.7 % of the ground at the anchor
      expect(Math.abs(mapDistance / globeDistance - 1)).toBeLessThan(0.007)
    }

    // Heights stand along the ellipsoid normal, at true size at the anchor
    const summit = view.geodeticToFlat(FUJI.longitude, FUJI.latitude, 3776).applyMatrix4(view.flatToEarth)

    expect(summit.sub(view.anchorPosition).dot(view.anchorUp)).toBeCloseTo(3776, 6)
  })
})

describe('ViewMorph frames, turning top-down while unrolling', () => {
  it('turns top-down while the map unrolls, anchored where the camera looks, ending where it started', () => {
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(60, 1, 1, 1e8)

    setCameraView(camera, { center: [138.7274, 35.3606], distanceMeters: 60_000, headingDegrees: -40, pitchDegrees: -25 })
    view.setMode('2d', { durationSeconds: 1 })
    expect(view.transitioning).toBe(true)
    view.update(camera, 0.3)
    expect(view.morph).toBeGreaterThan(0)
    expect(view.morph).toBeLessThan(1)
    expect(MathUtils.radToDeg(view.anchorLongitudeRadians)).toBeCloseTo(138.7274, 4)
    expect(MathUtils.radToDeg(view.anchorLatitudeRadians)).toBeCloseTo(35.3606, 4)
    // Only the slight pull-back halfway
    expect(camera.position.distanceTo(view.anchorPosition)).toBeLessThan(60_000 * 1.07)
    view.update(camera, 0.75)
    expect(view.morph).toBe(1)
    expect(view.transitioning).toBe(false)

    // Ends looking straight down at the anchor, from the same distance
    const forward = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion)

    expect(forward.dot(view.anchorUp)).toBeCloseTo(-1, 9)
    expect(camera.position.distanceTo(view.anchorPosition)).toBeCloseTo(60_000, 3)
  })
})

describe('ViewMorph frames, easing down from orbit', () => {
  it('from orbit, eases down to where the whole map fits, and plays backwards when reversed', () => {
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(60, 1, 1, 1e9)

    setCameraView(camera, { center: [2.35, 48.85], distanceMeters: 40_000_000, pitchDegrees: -90 })
    view.setMode('2d', { durationSeconds: 10 })
    view.update(camera, 0)
    const distance = () => camera.position.distanceTo(view.anchorPosition)
    let previous = distance()

    for (let step = 0; step < 10; step++) {
      view.update(camera, 1)
      // No jumps: at most the slight pull-back halfway, then down to the map's height limit
      expect(distance()).toBeLessThanOrEqual(previous * 1.07)
      previous = distance()
    }

    view.update(camera, 0.1)
    expect(view.transitioning).toBe(false)
    expect(view.morph).toBe(1)
    // Capped where the whole map height fills the screen (the pole slide adds a little)
    expect(distance()).toBeGreaterThanOrEqual(view.maximumFlatCameraHeightMeters(camera) - 1)

    // Reversed halfway back, it plays backwards to the map
    view.setMode('3d', { durationSeconds: 10 })
    view.update(camera, 0)
    view.update(camera, 5)
    expect(view.morph).toBeLessThan(1)
    view.setMode('2d')
    view.update(camera, 6)
    expect(view.morph).toBe(1)
  })
})

describe('ViewMorph frames, re-anchoring on the way back', () => {
  it('re-anchors under the screen centre on the way back, without moving the view', () => {
    const view = new ViewMorph()
    const camera = new PerspectiveCamera(60, 1, 1, 1e8)

    setCameraView(camera, { center: [2.35, 48.85], distanceMeters: 100_000, pitchDegrees: -90 })
    view.setMode('2d', { durationSeconds: 0 })
    view.update(camera, 0)

    // Pan 1500 km east on the map, then go back to 3D
    const eastward = new Vector3(1, 0, 0).transformDirection(view.anchorFrame)

    camera.position.addScaledVector(eastward, 1_500_000)
    camera.updateMatrixWorld()
    const before = view.earthToFlat.clone()
    const cameraFlatBefore = camera.position.clone().applyMatrix4(before)

    view.setMode('3d', { durationSeconds: 1 })
    view.update(camera, 0)

    // The camera sits over the same place of the map, and the new anchor is under it
    const cameraFlatAfter = camera.position.clone().applyMatrix4(view.earthToFlat)

    expect(cameraFlatAfter.x).toBeCloseTo(cameraFlatBefore.x, 3)
    expect(cameraFlatAfter.y).toBeCloseTo(cameraFlatBefore.y, 3)
    const anchorFlat = view.geodeticToFlat(view.anchorLongitudeRadians, view.anchorLatitudeRadians, 0)

    expect(Math.hypot(anchorFlat.x - cameraFlatAfter.x, anchorFlat.y - cameraFlatAfter.y)).toBeLessThan(1e-3)
    expect(view.inspect().mode).toBe('3d')
  })
})

describe('flat tile bounds', () => {
  it('places a tile region on the map plane around the anchor', () => {
    const view = new ViewMorph()

    view.setAnchor(FUJI.longitude, FUJI.latitude)
    const region = [degrees(138), degrees(35), degrees(139), degrees(36), -100, 3800]
    const box = new Box3()
    const scaleFactor = getFlatRegionBox(region, view, box)

    expect(scaleFactor).toBeCloseTo(mercatorScaleFactor(degrees(36)), 12)
    // About 91 km of longitude at 35.4°
    expect(box.max.x - box.min.x).toBeCloseTo(view.scale * longitudeToMercatorX(degrees(1)), 6)
    expect(box.containsPoint(new Vector3(0, 0, 0))).toBe(true)
    expect(box.max.z).toBeGreaterThan(3776)
  })

  it('scales the heights with the exaggeration', () => {
    const view = new ViewMorph()

    view.setAnchor(FUJI.longitude, FUJI.latitude)
    const region = [degrees(138), degrees(35), degrees(139), degrees(36), -100, 3800]
    const plain = new Box3()
    const exaggerated = new Box3()

    getFlatRegionBox(region, view, plain)
    getFlatRegionBox(region, view, exaggerated, 2)
    expect(exaggerated.max.z).toBeCloseTo(plain.max.z * 2, 6)
    expect(exaggerated.min.z).toBeCloseTo(plain.min.z * 2, 6)
    expect(exaggerated.max.x).toBe(plain.max.x)
  })
})

describe('computeFlatPositions', () => {
  it('stores Web Mercator positions relative to the mesh centre', () => {
    const geometry = new BufferGeometry()
    const points = [
      [138.7, 35.3, 0],
      [138.8, 35.3, 100],
      [138.7, 35.4, 3776],
    ].map(([longitude, latitude, height]) => WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitude!), degrees(longitude!), height!, new Vector3()))
    const origin = points[0]!.clone()

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(points.flatMap(point => point.clone().sub(origin).toArray())), 3))
    const center = computeFlatPositions(geometry, new Matrix4().makeTranslation(origin), null)
    const flat = geometry.getAttribute(FLAT_POSITION_ATTRIBUTE)

    expect(flat.count).toBe(3)
    const expectedX = longitudeToMercatorX(degrees(138.8))

    // Float32 vertex positions relative to the tile origin keep the result within centimetres
    expect(Math.abs(flat.getX(1) + center[0] - expectedX)).toBeLessThan(0.05)
    expect(Math.abs(flat.getY(2) + center[1] - latitudeToMercatorY(degrees(35.4)))).toBeLessThan(0.05)
    expect(Math.abs(flat.getZ(2) + center[2] - 3776 * mercatorScaleFactor(degrees(35.4)))).toBeLessThan(0.05)
    // Each vertex's height along the ellipsoid normal, in the mesh frame.
    const offsets = geometry.getAttribute(HEIGHT_OFFSET_ATTRIBUTE)
    const summit = new Vector3().fromBufferAttribute(offsets, 2)

    expect(summit.length()).toBeCloseTo(3776, 1)
    const up = new Vector3()

    WGS84_ELLIPSOID.getEastNorthUpAxes(degrees(35.4), degrees(138.7), new Vector3(), new Vector3(), up)
    expect(summit.clone().normalize().dot(up)).toBeCloseTo(1, 6)
    expect(new Vector3().fromBufferAttribute(offsets, 0).length()).toBeCloseTo(0, 3)
  })
})
