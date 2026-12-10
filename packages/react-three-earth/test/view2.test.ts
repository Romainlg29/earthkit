import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Raycaster,
  Vector3,
  type Intersection,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { getFlatRegionBox } from '../src/tiles/EarthTilesRenderer.js'
import { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, FlatMapPlugin, HEIGHT_OFFSET_ATTRIBUTE, toInstancedGeometry } from '../src/tiles/FlatMapPlugin.js'
import { sampleTerrainHeight } from '../src/tiles/terrainHeights.js'
import { TERRAIN_SURFACE_ATTRIBUTE } from '../src/tiles/terrainSurface.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { earthCenteredToGeodetic } from '../src/core/geodesy.js'
import {
  latitudeToMercatorY,
  longitudeToMercatorX,
  mercatorScaleFactor,
  mercatorYToLatitude,
  unwrapLongitude,
  wrapMercatorXNear,
  WEB_MERCATOR_HALF_EXTENT_METERS,
  WEB_MERCATOR_MAX_LATITUDE_RADIANS,
} from '../src/view/webMercator.js'
import { degrees, flatMapCamera } from './helpers/viewHelpers.js'

describe('terrain height reads', () => {
  it('never reads a skirt wall on a tile edge', () => {
    // A 0.01° square at 3000 m, with a 1000 m skirt along its south edge whose bottom vertices sit a hair off the edge
    // (as float32 positions put them).
    const top = [
      [10, 20],
      [10.01, 20],
      [10.01, 20.01],
      [10, 20.01],
    ]
    const bottom = [
      [10 + 1e-9, 20 - 3e-9],
      [10.01 - 1e-9, 20 + 2e-9],
    ]
    const points = [...top.map(point => [...point, 3000]), ...bottom.map(point => [...point, 2000])].map(([longitude, latitude, height]) =>
      WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitude!), degrees(longitude!), height!, new Vector3()),
    )
    const origin = points[0]!.clone()
    const geometry = new BufferGeometry()

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(points.flatMap(point => point.clone().sub(origin).toArray())), 3))
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 4, 1, 1, 4, 5])
    const mesh = new Mesh(geometry, new MeshBasicMaterial())

    mesh.position.copy(origin)
    mesh.updateMatrixWorld()
    const scene = new Group()

    scene.add(mesh)
    const tile = { boundingVolume: { region: [degrees(10), degrees(20), degrees(10.01), degrees(20.01), 0, 3000] }, engineData: { scene } }

    for (let step = 1; step < 20; step++) {
      for (const offset of [0, -1e-12, 1e-12]) {
        const height = sampleTerrainHeight([tile], degrees(10 + step * 0.0005), degrees(20) + offset)

        expect(height === null || height > 2999).toBe(true)
      }
    }
  })
})

describe('flat map like MapLibre (1 of 2)', () => {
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

describe('flat map like MapLibre (2 of 2)', () => {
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

describe('Terrain.exaggeration', () => {
  it('checks its value and refits tile volumes, not regions', async () => {
    const { Terrain } = await import('../src/core/Terrain.js')
    const { QuantizedMeshSource } = await import('../src/core/sources.js')
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain' })], exaggeration: 1.5 })

    expect(terrain.exaggeration).toBe(1.5)
    expect(terrain.tiles.exaggeration).toBe(1.5)
    expect(() => (terrain.exaggeration = -1)).toThrow(/0 or more/)
    expect(() => (terrain.exaggeration = Number.NaN)).toThrow(/finite/)

    // A preprocessed tile's volume holds the exaggerated heights; its region keeps the data's.
    const setRegionData = vi.fn()
    const tile = { boundingVolume: { region: [0, 0, 0.1, 0.1, -10, 1000] }, engineData: { boundingVolume: { setRegionData } }, children: [] }

    Object.defineProperty(terrain.tiles, 'root', { value: tile })
    terrain.exaggeration = 2
    expect(setRegionData).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 0.1, 0.1, -20, 2000)
    expect(tile.boundingVolume.region[5]).toBe(1000)
    // Back to 1 restores them.
    terrain.exaggeration = 1
    expect(setRegionData).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 0.1, 0.1, -10, 1000)
    terrain.dispose()
  })
})
