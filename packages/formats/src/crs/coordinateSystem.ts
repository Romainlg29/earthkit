/** A coordinate system a file names, as an app's `projection` receives it. */
export interface CoordinateSystem {
  /** The system's name in the file, or an empty string. */
  name: string
  /** `EPSG:2154`, say, when the file gives a code. */
  code: string | null
  /** The file's definition (WKT), to pass to proj4. Null when it has none. */
  definition: string | null
}

/** What turns a file's x and y into longitude and latitude: a proj4 converter is one. */
export interface FeatureProjection {
  inverse(xy: [number, number]): number[]
}

/** Longitude and latitude in degrees, Web Mercator meters, or anything else.
 * @internal */
export type SystemKind = 'degrees' | 'mercator' | 'foreign'

/** WGS 84, as Esri and OGC name it once `D_` and underscores are gone. */
const WGS84 = /^(?:WGS ?(?:19)?84|World Geodetic System 1984)/i
/** Datums within a few meters of WGS 84. */
const NEAR_WGS84 =
  /^(?:WGS ?(?:19)?84|World Geodetic System 1984|(?:North American(?: Datum)?(?: of)?|NAD) ?1983(?: \(?(?:HARN|CSRS|2011|NSRS2007)\)?)?$|ETRS ?(?:19)?89|European Terrestrial Reference System 1989|GDA ?(?:19)?(?:94|2020)|Geocentric Datum of Australia|NZGD ?2000|New Zealand Geodetic Datum 2000|SIRGAS|Sistema de Referencia Geocentrico|JGD ?20(?:00|11)|Japanese Geodetic Datum 20|China 2000|RGF ?(?:19)?93|Reseau Geodesique Francais 1993)/i

const datumOf = (wkt: string): string => (/(?:DATUM|ENSEMBLE)\[\s*"([^"]*)"/i.exec(wkt)?.[1] ?? '').replace(/^D_/i, '').replaceAll('_', ' ')

/** A geographic definition from Greenwich, in degrees, on a datum `datums` accepts. */
const isGeographicDefinition = (wkt: string, datums: RegExp = NEAR_WGS84): boolean => {
  if (!/^\s*GEOG(?:CS|CRS)/i.test(wkt) || /BASEGEOGCRS|DERIVINGCONVERSION/i.test(wkt)) return false

  const meridian = /PRIMEM\[\s*"[^"]*"\s*,\s*([^,\]]+)/i.exec(wkt)?.[1]

  return Number(meridian ?? 0) === 0 && !/UNIT\[\s*"(?:grad|gon|radian)/i.test(wkt) && datums.test(datumOf(wkt))
}

/** WGS 84 itself, for the formats whose specification asks for it.
 * @internal */
export const isWgs84Definition = (wkt: string): boolean => isGeographicDefinition(wkt, WGS84)

const isWebMercator = (definition: string): boolean => {
  // A vertical system after it has units of its own
  const wkt = definition.split(/,\s*VERT(?:CS|_CS)\[/i)[0]!

  if (!/^\s*PROJCS/i.test(wkt) || !/Mercator_Auxiliary_Sphere|Pseudo[-_ ]?Mercator|Popular[_ ]Visualisation/i.test(wkt)) return false

  const parameters = wkt.matchAll(/PARAMETER\[\s*"(Central_Meridian|False_Easting|False_Northing|Standard_Parallel_1|Scale_Factor)"\s*,\s*([^,\]]+)/gi)

  if (Array.from(parameters).some(([, name, value]) => Number(value) !== (name!.toLowerCase() === 'scale_factor' ? 1 : 0))) return false

  return /UNIT\[\s*"met(?:er|re)"/i.test(wkt) && WGS84.test(datumOf(wkt))
}

/** The system of a WKT definition, as `.prj` files hold.
 * @internal */
export const systemOfWkt = (wkt: string): CoordinateSystem & { kind: SystemKind } => {
  const definition = wkt.trim()
  const name = /^\w+\[\s*"([^"]*)"/.exec(definition)?.[1] ?? ''
  // The last authority is the whole system's; earlier ones belong to its parts
  const authority = /AUTHORITY\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$/i.exec(definition)?.[1]
  const kind = isGeographicDefinition(definition) ? 'degrees' : isWebMercator(definition) ? 'mercator' : 'foreign'

  return { name, code: authority === undefined ? null : `EPSG:${authority}`, definition, kind }
}
