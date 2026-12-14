import type { GeoJSON, Geometry } from 'geojson'

import type { GeographicBounds } from './camera.js'
import { wrapLongitudeDegrees } from './projection.js'

/**
 * What `geographicBoundsOf` and `earth.camera.fitBounds` take: GeoJSON (a feature collection, a feature or a
 * geometry), or a list of positions (`[longitude, latitude]`),
 * features and geometries, mixed freely.
 */
export type BoundsInput = AnyGeoJSON | readonly (readonly number[] | AnyGeoJSON)[]

/** GeoJSON with any properties, features without geometry included. */
type AnyGeoJSON = GeoJSON<Geometry | null, unknown>

/**
 * The smallest longitude-latitude box around GeoJSON or a list of positions. Longitudes take the short way
 * round: points on both sides of the antimeridian (Fiji, the Bering Strait) give a box across it, with
 * `westDegrees` greater than `eastDegrees`. One point gives a box of no size (`fitBounds` then zooms to
 * `maximumZoom`). Null when there is no finite coordinate.
 * @example
 * ```ts
 * import { geographicBoundsOf, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const flights: { lon: number; lat: number }[]
 *
 * earth.camera.fitBounds(geographicBoundsOf(flights.map(flight => [flight.lon, flight.lat]))!)
 * ```
 */
export const geographicBoundsOf = (input: BoundsInput): GeographicBounds | null => {
  const longitudes: number[] = []
  let south = Infinity
  let north = -Infinity
  const add = (longitudeDegrees: unknown, latitudeDegrees: unknown) => {
    if (typeof longitudeDegrees !== 'number' || typeof latitudeDegrees !== 'number') return

    if (!Number.isFinite(longitudeDegrees) || !Number.isFinite(latitudeDegrees)) return

    // Wrapped only when outside, so longitudes come back exactly as given.
    longitudes.push(longitudeDegrees >= -180 && longitudeDegrees < 180 ? longitudeDegrees : wrapLongitudeDegrees(longitudeDegrees))
    south = Math.min(south, latitudeDegrees)
    north = Math.max(north, latitudeDegrees)
  }
  const visitCoordinates = (coordinates: unknown): void => {
    if (!Array.isArray(coordinates)) return

    if (typeof coordinates[0] === 'number') add(coordinates[0], coordinates[1])
    else for (const child of coordinates) visitCoordinates(child)
  }
  const visitGeometry = (geometry: Geometry | null | undefined): void => {
    if (geometry === null || geometry === undefined) return

    if (geometry.type === 'GeometryCollection') for (const child of geometry.geometries) visitGeometry(child)
    else visitCoordinates(geometry.coordinates)
  }
  const visit = (item: unknown): void => {
    if (item === null || typeof item !== 'object') return

    if (Array.isArray(item)) {
      if (typeof item[0] === 'number') add(item[0], item[1])
      else for (const child of item) visit(child)

      return
    }

    const object = item as { type?: unknown }

    if (object.type === 'FeatureCollection') for (const feature of (item as { features: unknown[] }).features) visit(feature)
    else if (object.type === 'Feature') visitGeometry((item as { geometry: Geometry | null }).geometry)
    else if (typeof object.type === 'string') visitGeometry(item as Geometry)
  }

  visit(input)
  if (longitudes.length === 0) return null

  const { westDegrees, eastDegrees } = shortestLongitudeRange(longitudes)

  return { westDegrees, southDegrees: south, eastDegrees, northDegrees: north }
}

/**
 * The shortest longitude range holding every longitude (each in [-180, 180)): the circle minus its widest gap
 * between neighbours. West is greater than east when the range crosses the antimeridian.
 */
const shortestLongitudeRange = (longitudes: number[]): { westDegrees: number; eastDegrees: number } => {
  longitudes.sort((left, right) => left - right)
  const first = longitudes[0]!
  const last = longitudes.at(-1)!
  // The gap across the antimeridian, from the last longitude round to the first.
  let widestGap = first + 360 - last
  let westDegrees = first
  let eastDegrees = last

  for (let index = 1; index < longitudes.length; index++) {
    const gap = longitudes[index]! - longitudes[index - 1]!

    if (gap > widestGap) {
      widestGap = gap
      westDegrees = longitudes[index]!
      eastDegrees = longitudes[index - 1]!
    }
  }

  return { westDegrees, eastDegrees }
}

/**
 * True for a `GeographicBounds` box, as opposed to the GeoJSON or positions `geographicBoundsOf` reads.
 * @internal
 */
export const isGeographicBounds = (input: unknown): input is GeographicBounds => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false

  const box = input as Partial<GeographicBounds>

  return (
    typeof box.westDegrees === 'number' && typeof box.southDegrees === 'number' && typeof box.eastDegrees === 'number' && typeof box.northDegrees === 'number'
  )
}
