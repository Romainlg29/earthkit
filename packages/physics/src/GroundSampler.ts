import type { GeographicTuple } from '@earthkit/globe'
import { EARTH_MEAN_RADIUS_METERS, earthCenteredToGeodetic, eastNorthUpAxes, geodeticToEarthCentered, type GeodeticRadians } from '@earthkit/globe/geodesy'

/** Reads the ground's height above the WGS84 ellipsoid, metres, at a place in radians; null where none is loaded. */
export type SampleElevation = (longitudeRadians: number, latitudeRadians: number) => number | null

/** An error in the ground's height smaller than this is not worth another read, metres. */
const HEIGHT_TOLERANCE_METERS = 0.001
const MAXIMUM_READS = 4

/**
 * The ground's height in a local frame: x east, y north, z up from an origin on Earth, in metres (the frame of
 * `earth.createAnchor(origin)`). The Earth curves away under that flat frame, 8 cm at 1 km and 7.8 m at 10 km, and this
 * counts it, so a body stands on the ground as drawn.
 *
 * @example
 * ```ts
 * import type { Terrain } from '@earthkit/globe'
 * import { GroundSampler } from '@earthkit/physics'
 *
 * declare const terrain: Terrain
 *
 * const ground = new GroundSampler([6.87, 45.92, 1000], (longitude, latitude) => terrain.sampleElevation(longitude, latitude))
 * const upMeters = ground.upMeters(25, -10) // 25 m east, 10 m south; null where no tile is loaded
 * ```
 */
export class GroundSampler {
  protected readonly originEarthCentered = new Float64Array(3)
  /** The frame's east, north and up directions, one after the other. */
  protected readonly axes = new Float64Array(9)
  protected readonly place: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

  constructor(
    origin: Readonly<GeographicTuple>,
    protected readonly sampleElevation: SampleElevation,
  ) {
    const [longitudeDegrees, latitudeDegrees, heightMeters = 0] = origin

    if (![longitudeDegrees, latitudeDegrees, heightMeters].every(value => Number.isFinite(value))) {
      throw new Error(`GroundSampler: the origin must be [longitudeDegrees, latitudeDegrees, heightMeters], got [${origin.join(', ')}].`)
    }

    const longitude = (longitudeDegrees * Math.PI) / 180
    const latitude = (latitudeDegrees * Math.PI) / 180
    const { east, north, up } = eastNorthUpAxes(longitude, latitude)

    geodeticToEarthCentered(longitude, latitude, heightMeters, this.originEarthCentered)
    this.axes.set([...east, ...north, ...up])
  }

  /**
   * The ground's height in the frame, metres up from the origin, at a point `eastMeters` and `northMeters` from it; null
   * where the terrain is not loaded.
   *
   * @hot
   */
  upMeters(eastMeters: number, northMeters: number): number | null {
    const distanceSquared = eastMeters * eastMeters + northMeters * northMeters
    // How far a wrong height moves the point sideways on the ground, per metre: verticals spread by 1 / R.
    const drift = Math.sqrt(distanceSquared) / EARTH_MEAN_RADIUS_METERS
    let upMeters = -distanceSquared / (2 * EARTH_MEAN_RADIUS_METERS)

    for (let read = 0; read < MAXIMUM_READS; read++) {
      this.locate(eastMeters, northMeters, upMeters)
      const elevation = this.sampleElevation(this.place.longitude, this.place.latitude)

      if (elevation === null) return null

      const error = elevation - this.place.heightMeters

      upMeters += error
      if (Math.abs(error) * drift < HEIGHT_TOLERANCE_METERS) break
    }

    return upMeters
  }

  /** Writes the longitude, latitude and height of a point of the frame into `place`. @hot */
  protected locate(eastMeters: number, northMeters: number, upMeters: number): void {
    const { axes, originEarthCentered: origin } = this

    earthCenteredToGeodetic(
      origin[0]! + axes[0]! * eastMeters + axes[3]! * northMeters + axes[6]! * upMeters,
      origin[1]! + axes[1]! * eastMeters + axes[4]! * northMeters + axes[7]! * upMeters,
      origin[2]! + axes[2]! * eastMeters + axes[5]! * northMeters + axes[8]! * upMeters,
      this.place,
    )
  }
}
