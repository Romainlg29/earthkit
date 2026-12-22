import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three'

import type { GeographicTuple } from '../geographicTuple.js'
import { placeOnMap, type MapFrame } from '../mapFrame.js'

/** A tileset whose centre is nearer the Earth's centre than this is in coordinates of its own, not on the Earth. */
const GEOREFERENCED_DISTANCE_METERS = 1_000_000

const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 1 }
const Z_AXIS = new Vector3(0, 0, 1)
const unitScale = new Vector3(1, 1, 1)
const headingRotation = new Quaternion()
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** Where the app wants a tileset: `Tileset.position`, `headingDegrees` and `heightOffsetMeters`. */
export interface TilesetPlacementRequest {
  position: GeographicTuple | null
  headingDegrees: number
  heightOffsetMeters: number
}

/** Whether a tileset whose bounding sphere is centred here (its own coordinates) is on the Earth already. */
export const isGeoreferenced = (center: Vector3): boolean => {
  return center.length() > GEOREFERENCED_DISTANCE_METERS
}

/** The east-north-up frame at a position (radians, metres), turned clockwise from north, to ECEF. */
const groundFrame = (longitudeRadians: number, latitudeRadians: number, heightMeters: number, headingDegrees: number): Matrix4 => {
  placeOnMap({ longitudeRadians, latitudeRadians, heightMeters }, null, 0, frame)
  frame.quaternion.multiply(headingRotation.setFromAxisAngle(Z_AXIS, -MathUtils.degToRad(headingDegrees)))

  return new Matrix4().compose(frame.position, frame.quaternion, unitScale)
}

/**
 * The matrix from a tileset's coordinates to ECEF. One already on the Earth stays there, or moves so that the middle of
 * its foot stands at `position`; one in coordinates of its own (x east, y north, z up) has its origin put there.
 * `center`: the centre of its bounding sphere, in its own coordinates; `bottomMeters`: its lowest height on the Earth.
 */
export const tilesetMatrix = (center: Vector3, bottomMeters: number, { position, headingDegrees, heightOffsetMeters }: TilesetPlacementRequest): Matrix4 => {
  if (!isGeoreferenced(center)) {
    if (position === null) return new Matrix4()

    const [longitudeDegrees, latitudeDegrees, heightMeters = 0] = position

    return groundFrame(MathUtils.degToRad(longitudeDegrees), MathUtils.degToRad(latitudeDegrees), heightMeters + heightOffsetMeters, headingDegrees)
  }

  // Exactly where its author put it: no product of matrices to round.
  if (position === null && headingDegrees === 0 && heightOffsetMeters === 0) return new Matrix4()

  WGS84_ELLIPSOID.getPositionToCartographic(center, cartographic)
  const { lon: centerLongitude, lat: centerLatitude } = cartographic
  const [longitudeDegrees, latitudeDegrees, heightMeters = 0] = position ?? [
    MathUtils.radToDeg(centerLongitude),
    MathUtils.radToDeg(centerLatitude),
    bottomMeters,
  ]
  const from = groundFrame(centerLongitude, centerLatitude, bottomMeters, 0)

  return groundFrame(MathUtils.degToRad(longitudeDegrees), MathUtils.degToRad(latitudeDegrees), heightMeters + heightOffsetMeters, headingDegrees).multiply(
    from.invert(),
  )
}
