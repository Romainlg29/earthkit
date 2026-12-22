import { Vector3, type Camera } from 'three'

import { latitudeToMercatorY, longitudeToMercatorX } from '../view/webMercator.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import { earthCenteredToGeodetic, type GeodeticRadians } from './geodesy.js'

/** How far the camera may go from an origin before positions are taken from a new one: float32 holds 2 mm at this distance. */
const MINIMUM_REACH_METERS = 20_000
/** From higher up the reach grows with the camera's height, as what a pixel covers does. */
const REACH_PER_HEIGHT = 2
/** On the flat map things are drawn on the copy of the world nearest the origin: a tenth of the world on, another may be. */
const MAXIMUM_FLAT_REACH_METERS = 4e6

const cameraPosition = new Vector3()
const cameraFlat = new Vector3()
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * The points positions are given to the GPU from, kept near the camera: float32 cannot hold earth-centred metres to
 * better than half a metre, but holds an offset from a nearby point exactly. One for the globe (earth-centred metres) and
 * one for the flat map (Web Mercator metres).
 *
 * @internal
 */
export class GeographicRebase {
  readonly globe = new Vector3(Infinity, 0, 0)
  readonly flat = new Vector3(Infinity, 0, 0)

  /**
   * Moves the origins to the camera when it has gone too far from them. True when they moved: take every position again.
   *
   * @hot
   */
  update(camera: Camera, view: ViewMorph): boolean {
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    earthCenteredToGeodetic(cameraPosition.x, cameraPosition.y, cameraPosition.z, geodetic)
    const morph = view.morph

    if (morph === 0) cameraFlat.set(longitudeToMercatorX(geodetic.longitude), latitudeToMercatorY(geodetic.latitude), 0)
    else cameraFlat.copy(cameraPosition).applyMatrix4(view.earthToFlat)

    // On the flat map the camera's height is above the map's plane, whatever it is above the ellipsoid.
    const heightMeters = morph === 0 ? geodetic.heightMeters : cameraFlat.z
    const reach = Math.max(MINIMUM_REACH_METERS, REACH_PER_HEIGHT * Math.abs(heightMeters))
    const globeHolds = morph === 1 || this.globe.distanceTo(cameraPosition) <= reach
    const flatX = this.flat.x - cameraFlat.x
    const flatY = this.flat.y - cameraFlat.y
    const flatHolds = morph === 0 || Math.sqrt(flatX * flatX + flatY * flatY) <= Math.min(reach, MAXIMUM_FLAT_REACH_METERS)

    if (globeHolds && flatHolds) return false

    this.globe.copy(cameraPosition)
    this.flat.set(cameraFlat.x, cameraFlat.y, 0)

    return true
  }

  /** Forgets the origins: the next `update` moves them. */
  invalidate(): void {
    this.globe.set(Infinity, 0, 0)
    this.flat.set(Infinity, 0, 0)
  }
}
