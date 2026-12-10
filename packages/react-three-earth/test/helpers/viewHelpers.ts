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

import { setCameraView } from '../../src/core/camera.js'
import { getFlatRegionBox } from '../../src/tiles/EarthTilesRenderer.js'
import { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, FlatMapPlugin, HEIGHT_OFFSET_ATTRIBUTE, toInstancedGeometry } from '../../src/tiles/FlatMapPlugin.js'
import { sampleTerrainHeight } from '../../src/tiles/terrainHeights.js'
import { TERRAIN_SURFACE_ATTRIBUTE } from '../../src/tiles/terrainSurface.js'
import { ViewMorph } from '../../src/view/ViewMorph.js'
import { earthCenteredToGeodetic } from '../../src/core/geodesy.js'
import {
  latitudeToMercatorY,
  longitudeToMercatorX,
  mercatorScaleFactor,
  mercatorYToLatitude,
  unwrapLongitude,
  wrapMercatorXNear,
  WEB_MERCATOR_HALF_EXTENT_METERS,
  WEB_MERCATOR_MAX_LATITUDE_RADIANS,
} from '../../src/view/webMercator.js'

export const degrees = MathUtils.degToRad
export const FUJI = { longitude: degrees(138.7274), latitude: degrees(35.3606) }

/** A one-vertex mesh at a position, with its normal tilted from the local up by `slopeDegrees` towards `aspectDegrees` (downhill). */
export const surfaceOf = (
  latitudeDegrees: number,
  longitudeDegrees: number,
  heightMeters: number,
  slopeDegrees: number,
  aspectDegrees: number,
  meshToEarth = new Matrix4(),
) => {
  const east = new Vector3()
  const north = new Vector3()
  const up = new Vector3()

  WGS84_ELLIPSOID.getEastNorthUpAxes(degrees(latitudeDegrees), degrees(longitudeDegrees), east, north, up)
  const slope = degrees(slopeDegrees)
  const aspect = degrees(aspectDegrees)
  const normalEarth = up
    .clone()
    .multiplyScalar(Math.cos(slope))
    .add(east.multiplyScalar(Math.sin(slope) * Math.sin(aspect)))
    .add(north.multiplyScalar(Math.sin(slope) * Math.cos(aspect)))
  const positionEarth = WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitudeDegrees), degrees(longitudeDegrees), heightMeters, new Vector3())
  const earthToMesh = meshToEarth.clone().invert()
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positionEarth.clone().applyMatrix4(earthToMesh).toArray()), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normalEarth.clone().transformDirection(earthToMesh).toArray()), 3))
  computeFlatPositions(geometry, meshToEarth, null)
  const surface = geometry.getAttribute(TERRAIN_SURFACE_ATTRIBUTE)
  const normalEast = surface.getY(0)
  const normalNorth = surface.getZ(0)
  const normalUp = Math.sqrt(Math.max(0, 1 - normalEast ** 2 - normalNorth ** 2))
  const aspectOut = (MathUtils.radToDeg(Math.atan2(normalEast, normalNorth)) + 360) % 360

  return { elevation: surface.getX(0), slope: MathUtils.radToDeg(Math.atan2(Math.hypot(normalEast, normalNorth), normalUp)), aspect: aspectOut }
}

/** A one-triangle tile around Fuji's summit (3776 m), with the plugin's attributes. */
export const summitTile = () => {
  const points = [
    [138.72, 35.35],
    [138.74, 35.35],
    [138.73, 35.37],
  ].map(([longitude, latitude]) => WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitude!), degrees(longitude!), 3776, new Vector3()))
  const origin = points[0]!.clone()
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(points.flatMap(point => point.clone().sub(origin).toArray())), 3))
  geometry.setIndex([0, 1, 2])
  computeFlatPositions(geometry, new Matrix4().makeTranslation(origin), null)
  const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }))

  mesh.position.copy(origin)
  mesh.updateMatrixWorld()
  const scene = new Group()

  scene.add(mesh)

  return scene
}

/** Height above the ellipsoid where a ray straight down at the triangle's centre hits it. */
export const hitHeight = (plugin: FlatMapPlugin, scene: Group): number | null => {
  const up = new Vector3()

  WGS84_ELLIPSOID.getEastNorthUpAxes(degrees(35.357), degrees(138.73), new Vector3(), new Vector3(), up)
  const origin = WGS84_ELLIPSOID.getCartographicToPosition(degrees(35.357), degrees(138.73), 50_000, new Vector3())
  const raycaster = new Raycaster(origin, up.clone().negate())
  const hits: Intersection[] = []

  if (!plugin.raycastTile({} as never, scene, raycaster, hits)) raycaster.intersectObject(scene, true, hits)

  if (hits.length === 0) return null

  const cartographic = { lat: 0, lon: 0, height: 0 }

  WGS84_ELLIPSOID.getPositionToCartographic(hits[0]!.point, cartographic)

  return cartographic.height
}

export const flatMapCamera = (longitudeDegrees: number, latitudeDegrees: number, distanceMeters: number) => {
  const view = new ViewMorph()
  const camera = new PerspectiveCamera(60, 2, 1, 1e9)

  setCameraView(camera, { center: [longitudeDegrees, latitudeDegrees], distanceMeters, pitchDegrees: -90 })
  view.setMode('2d', { durationSeconds: 0 })
  view.update(camera, 0)

  return { view, camera }
}
