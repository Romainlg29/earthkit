import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { expect, it } from 'vitest'

import { placeOnMap, type MapFrame } from '../src/core/mapFrame.js'

it('places and turns things on the globe as the ellipsoid does', () => {
  const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 0 }
  const east = new Vector3()
  const north = new Vector3()
  const up = new Vector3()
  const position = new Vector3()

  for (const latitudeRadians of [-1.57, -1.1, -0.3, 0, 0.4, 0.8, 1.57]) {
    for (const longitudeRadians of [-3.14, -2, -0.5, 0, 0.1, 1.6, 3.14]) {
      for (const heightMeters of [-400, 0, 8849, 4e5]) {
        placeOnMap({ longitudeRadians, latitudeRadians, heightMeters }, null, 0, frame)
        WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, heightMeters, position)
        WGS84_ELLIPSOID.getEastNorthUpAxes(latitudeRadians, longitudeRadians, east, north, up)
        const quaternion = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(east, north, up))

        expect(frame.position.distanceTo(position)).toBeLessThan(1e-6)
        expect(frame.quaternion.angleTo(quaternion)).toBeLessThan(1e-6)
        expect(frame.scale).toBe(1)
      }
    }
  }
})

it('stands things upright at the poles', () => {
  const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 0 }

  placeOnMap({ longitudeRadians: 0, latitudeRadians: Math.PI / 2, heightMeters: 10 }, null, 0, frame)
  expect(frame.position.z).toBeCloseTo(WGS84_ELLIPSOID.radius.z + 10, 6)
  expect(new Vector3(0, 0, 1).applyQuaternion(frame.quaternion).z).toBeCloseTo(1, 9)
  expect(new Vector3(1, 0, 0).applyQuaternion(frame.quaternion).y).toBeCloseTo(1, 9)
})
