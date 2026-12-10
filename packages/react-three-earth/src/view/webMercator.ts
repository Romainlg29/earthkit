/**
 * Web Mercator (EPSG:3857) and WGS84 helpers for the flat map, in double precision.
 *
 * The flat map uses spherical Web Mercator on geodetic latitudes, the projection XYZ raster servers use, so
 * a tile of OpenStreetMap is a square on the map. Heights are scaled by the projection's local scale
 * factor, `1 / cos(latitude)`, like horizontal distances: the map is conformal in three dimensions and
 * mountains keep their shape at every latitude.
 */

/** Radius of the Web Mercator sphere: WGS84's semi-major axis. */
export const WEB_MERCATOR_RADIUS_METERS = 6_378_137

/** The latitude where the Web Mercator square ends, about 85.0511°. */
export const WEB_MERCATOR_MAX_LATITUDE_RADIANS = 2 * Math.atan(Math.exp(Math.PI)) - Math.PI / 2

/** Half the width of the Web Mercator square: about 20,037 km. */
export const WEB_MERCATOR_HALF_EXTENT_METERS = Math.PI * WEB_MERCATOR_RADIUS_METERS

export const clampLatitudeToWebMercator = (latitudeRadians: number): number => {
  return Math.min(Math.max(latitudeRadians, -WEB_MERCATOR_MAX_LATITUDE_RADIANS), WEB_MERCATOR_MAX_LATITUDE_RADIANS)
}

/** Web Mercator y in metres. Latitudes beyond about ±85.05° are clamped to the edge of the square. */
export const latitudeToMercatorY = (latitudeRadians: number): number => {
  const latitude = clampLatitudeToWebMercator(latitudeRadians)
  return WEB_MERCATOR_RADIUS_METERS * Math.log(Math.tan(Math.PI / 4 + latitude / 2))
}

export const mercatorYToLatitude = (yMeters: number): number => {
  return 2 * Math.atan(Math.exp(yMeters / WEB_MERCATOR_RADIUS_METERS)) - Math.PI / 2
}

export const longitudeToMercatorX = (longitudeRadians: number): number => {
  return WEB_MERCATOR_RADIUS_METERS * longitudeRadians
}

export const mercatorXToLongitude = (xMeters: number): number => {
  return xMeters / WEB_MERCATOR_RADIUS_METERS
}

/**
 * How much Web Mercator enlarges lengths at a latitude: `1 / cos(latitude)`, clamped at the edge of the
 * square.
 */
export const mercatorScaleFactor = (latitudeRadians: number): number => {
  return 1 / Math.cos(clampLatitudeToWebMercator(latitudeRadians))
}

/** Brings a longitude within half a turn of a reference longitude, so a tile never straddles ±180° on the map. */
export const unwrapLongitude = (longitudeRadians: number, referenceRadians: number): number => {
  let longitude = longitudeRadians
  while (longitude - referenceRadians > Math.PI) longitude -= 2 * Math.PI
  while (longitude - referenceRadians < -Math.PI) longitude += 2 * Math.PI
  return longitude
}

const WEB_MERCATOR_WORLD_WIDTH_METERS = 2 * WEB_MERCATOR_HALF_EXTENT_METERS

/** Shifts a Web Mercator x by whole world widths to within half a world of a reference x. */
export const wrapMercatorXNear = (xMeters: number, referenceXMeters: number): number => {
  return xMeters - Math.round((xMeters - referenceXMeters) / WEB_MERCATOR_WORLD_WIDTH_METERS) * WEB_MERCATOR_WORLD_WIDTH_METERS
}
