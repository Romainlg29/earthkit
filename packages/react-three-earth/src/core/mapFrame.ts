import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three'

import type { ViewMorph } from '../view/ViewMorph.js'
import { mercatorScaleFactor, wrapMercatorXNear } from '../view/webMercator.js'
import { placeOnGlobe, type GeodeticPlace } from './placeOnGlobe.js'

/** Where a small rigid thing stands in the scene: what `placeOnMap` writes. */
export interface MapFrame {
  position: Vector3
  quaternion: Quaternion
  /** Scene metres per metre of the thing: 1 on the globe, the map's enlargement at its latitude on the flat map. */
  scale: number
}

const basis = new Matrix4()
const flatPosition = new Vector3()
const flatQuaternion = new Quaternion()
/** About z: its x and y stay 0. */
const headingRotation = new Quaternion()

/** Turns `target` to the east-north-up axes at a place on the globe. @hot */
const orientOnGlobe = ({ longitudeRadians, latitudeRadians }: Readonly<GeodeticPlace>, target: Quaternion): void => {
  const { elements } = basis
  const cosineLongitude = Math.cos(longitudeRadians)
  const sineLongitude = Math.sin(longitudeRadians)
  const cosineLatitude = Math.cos(latitudeRadians)
  const sineLatitude = Math.sin(latitudeRadians)

  // Written one by one: `makeBasis` passes them on as arguments, and V8 may allocate each.
  elements[0] = -sineLongitude
  elements[1] = cosineLongitude
  elements[4] = -sineLatitude * cosineLongitude
  elements[5] = -sineLatitude * sineLongitude
  elements[6] = cosineLatitude
  elements[8] = cosineLatitude * cosineLongitude
  elements[9] = cosineLatitude * sineLongitude
  elements[10] = sineLatitude
  target.setFromRotationMatrix(basis)
}

/**
 * The east-north-up frame of a geodetic position (radians, metres) as the map draws it: on the globe at `morph` 0, on
 * the flat map at 1 (the copy of the world nearest the camera), blended between as the terrain blends its vertices.
 *
 * @internal
 * @hot
 */
export const placeOnMap = (place: Readonly<GeodeticPlace>, view: ViewMorph | null, morph: number, target: MapFrame): MapFrame => {
  const { position, quaternion } = target

  placeOnGlobe(place, position)
  orientOnGlobe(place, quaternion)
  target.scale = 1
  if (view === null || morph === 0) return target

  const { longitudeRadians, latitudeRadians, heightMeters } = place

  view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, flatPosition)
  flatPosition.x = wrapMercatorXNear(flatPosition.x, view.worldCopyReferenceXMeters)
  flatPosition.applyMatrix4(view.flatToEarth)
  flatQuaternion.setFromRotationMatrix(view.anchorFrame)
  position.lerp(flatPosition, morph)
  quaternion.slerp(flatQuaternion, morph)
  target.scale = MathUtils.lerp(1, view.scale * mercatorScaleFactor(latitudeRadians), morph)

  return target
}

/**
 * Turns an east-north-up frame clockwise from north, seen from above, by the heading `holder` has: V8 may allocate a
 * fraction passed as an argument, as to `setFromAxisAngle`.
 *
 * @internal
 * @hot
 */
export const turnToHeading = (target: Quaternion, holder: Readonly<{ headingDegrees: number }>): Quaternion => {
  const halfRadians = -MathUtils.degToRad(holder.headingDegrees) / 2

  headingRotation.z = Math.sin(halfRadians)
  headingRotation.w = Math.cos(halfRadians)

  return target.multiply(headingRotation)
}
