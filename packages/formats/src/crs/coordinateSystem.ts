/** A coordinate system a file names, as an app's `projection` receives it. */
export interface CoordinateSystem {
  /** The system's name in the file, or an empty string. */
  name: string
  /** `EPSG:2154`, say, when the file gives a code. */
  code: string | null
  /** The file's definition, WKT or PROJJSON, to pass to proj4. Null when it has none. */
  definition: string | object | null
}

/** What turns a file's x and y into longitude and latitude: a proj4 converter is one. */
export interface FeatureProjection {
  inverse(xy: [number, number]): number[]
}

/**
 * Longitude and latitude in degrees, Web Mercator meters, a geographic system in grads or another angle (which proj4
 * takes for degrees), or anything else.
 * @internal
 */
export type SystemKind = 'angular' | 'degrees' | 'foreign' | 'mercator'

/** The parts of a PROJJSON definition that say what it is.
 * @internal */
export interface ProjJson {
  type?: string
  name?: string
  id?: { authority: string; code: number | string }
  ids?: { authority: string; code: number | string }[]
  datum?: { name?: string; prime_meridian?: { longitude?: number } }
  datum_ensemble?: { name?: string }
  coordinate_system?: { axis?: { unit?: unknown; direction?: string }[] }
  /** The parts of a compound system, horizontal first. */
  components?: ProjJson[]
  /** What a bound system transforms from. */
  source_crs?: ProjJson
}

/** WGS 84, as Esri and OGC name it once `D_` and underscores are gone. */
const WGS84 = /^(?:WGS ?(?:19)?84|World Geodetic System 1984)/i
/** Datums within a few meters of WGS 84. */
const NEAR_WGS84 =
  /^(?:WGS ?(?:19)?84|World Geodetic System 1984|North American(?: Datum)?(?: of)? ?1983(?: \(?(?:HARN|CSRS|2011|NSRS2007)\)?)?$|NAD ?83(?!\d)|NAD ?1983|ETRS ?(?:19)?89|European Terrestrial Reference System 1989|GDA ?(?:19)?(?:94|2020)|Geocentric Datum of Australia|NZGD ?2000|New Zealand Geodetic Datum 2000|SIRGAS|Sistema de Referencia Geocentrico|JGD ?20(?:00|11)|Japanese Geodetic Datum 20|China 2000|RGF ?(?:19)?93|Reseau Geodesique Francais 1993)/i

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

// PROJ writes a degree as an object when the system came from Esri WKT
const isDegree = (unit: unknown): boolean => {
  if (unit === undefined || unit === 'degree') return true

  const { conversion_factor: factor } = unit as { conversion_factor?: number }

  return factor !== undefined && Math.abs(factor - Math.PI / 180) < 1e-9
}

const isInDegrees = ({ coordinate_system: axes }: ProjJson): boolean => (axes?.axis ?? []).every(axis => axis.direction === 'up' || isDegree(axis.unit))

// A geographic system from Greenwich, in degrees, on a datum near WGS 84
const isGeographicProjJson = (crs: ProjJson): boolean => {
  const { type, datum, datum_ensemble: ensemble } = crs
  const name = (datum ?? ensemble)?.name ?? ''
  // A meridian is written only when it is not Greenwich
  const meridian = datum?.prime_meridian?.longitude ?? 0

  return type?.startsWith('Geographic') === true && meridian === 0 && isInDegrees(crs) && NEAR_WGS84.test(name.replaceAll('_', ' '))
}

// An angle unit other than degrees, which a converter would not be told about
const isAngular = (crs: ProjJson): boolean => {
  const horizontal = crs.components?.[0] ?? crs.source_crs

  if (horizontal !== undefined) return isAngular(horizontal)

  return crs.type?.startsWith('Geographic') === true && !isInDegrees(crs)
}

const kindOfProjJson = (crs: ProjJson, code: string | null): SystemKind => {
  if (isAngular(crs)) return 'angular'

  if (isGeographicProjJson(crs) || code === 'OGC:CRS84' || code === 'OGC:CRS83') return 'degrees'

  return code === 'EPSG:3857' ? 'mercator' : 'foreign'
}

/** The system of a PROJJSON definition, as GeoParquet files hold. Positions come longitude or easting first.
 * @internal */
export const systemOfProjJson = (crs: ProjJson): CoordinateSystem & { kind: SystemKind } => {
  const id = crs.id ?? crs.ids?.[0]
  const code = id === undefined ? null : `${id.authority}:${id.code}`

  return { name: crs.name ?? '', code, definition: crs, kind: kindOfProjJson(crs, code) }
}

const kindOfWkt = (wkt: string): SystemKind => {
  if (/^\s*GEOG(?:CS|CRS)/i.test(wkt) && /UNIT\[\s*"(?:grad|gon|radian)/i.test(wkt)) return 'angular'

  if (isGeographicDefinition(wkt)) return 'degrees'

  return isWebMercator(wkt) ? 'mercator' : 'foreign'
}

/** The system of a WKT definition, as `.prj` files hold.
 * @internal */
export const systemOfWkt = (wkt: string): CoordinateSystem & { kind: SystemKind } => {
  const definition = wkt.trim()
  const name = /^\w+\[\s*"([^"]*)"/.exec(definition)?.[1] ?? ''
  // The last authority is the whole system's; earlier ones belong to its parts
  const authority = /AUTHORITY\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$/i.exec(definition)?.[1]

  return { name, code: authority === undefined ? null : `EPSG:${authority}`, definition, kind: kindOfWkt(definition) }
}
