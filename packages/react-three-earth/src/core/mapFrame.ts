import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three'

import type { ViewMorph } from '../view/ViewMorph.js'
import { mercatorScaleFactor, wrapMercatorXNear } from '../view/webMercator.js'

/** Where a small rigid thing stands in the scene: what `placeOnMap` writes. */
export interface MapFrame {
  position: Vector3
  quaternion: Quaternion
  /** Scene metres per metre of the thing: 1 on the globe, the map's enlargement at its latitude on the flat map. */
  scale: number
}

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const basis = new Matrix4()
const flatPosition = new Vector3()
const flatQuaternion = new Quaternion()

/**
 * The east-north-up frame of a geodetic position (radians, metres) as the map draws it: on the globe at `morph` 0, on
 * the flat map at 1 (the copy of the world nearest the camera), blended between as the terrain blends its vertices.
 *
 * @internal
 */
export const placeOnMap = (
  { longitudeRadians, latitudeRadians, heightMeters }: Readonly<{ longitudeRadians: number; latitudeRadians: number; heightMeters: number }>,
  view: ViewMorph | null,
  morph: number,
  target: MapFrame,
): MapFrame => {
  const { position, quaternion } = target

  WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, heightMeters, position)
  WGS84_ELLIPSOID.getEastNorthUpAxes(latitudeRadians, longitudeRadians, east, north, up)
  quaternion.setFromRotationMatrix(basis.makeBasis(east, north, up))
  target.scale = 1
  if (view === null || morph === 0) return target

  view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, flatPosition)
  flatPosition.x = wrapMercatorXNear(flatPosition.x, view.worldCopyReferenceXMeters)
  flatPosition.applyMatrix4(view.flatToEarth)
  flatQuaternion.setFromRotationMatrix(view.anchorFrame)
  position.lerp(flatPosition, morph)
  quaternion.slerp(flatQuaternion, morph)
  target.scale = MathUtils.lerp(1, view.scale * mercatorScaleFactor(latitudeRadians), morph)

  return target
}
