import { createFeatureFilter, type FeatureFilterTest } from '@earthkit/globe/vector'
import { type MapStyleSource } from '@earthkit/globe'

import type { ScatterDensitySample } from './Scatter.js'
import { zoomForRegion } from './ScatterDensityMap.js'

const TO_DEGREES = 180 / Math.PI

/** A GeoJSON geometry, in longitude and latitude degrees: only polygons hold objects. */
export type ScatterFeatureGeometry =
  | { type: 'Point'; coordinates: number[] }
  | { type: 'MultiPoint'; coordinates: number[][] }
  | { type: 'LineString'; coordinates: number[][] }
  | { type: 'MultiLineString'; coordinates: number[][][] }
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] }
  | { type: 'GeometryCollection'; geometries: ScatterFeatureGeometry[] }

/** A GeoJSON feature: the app's own, or a `SourceFeature` read from a map style's source. */
export interface ScatterFeature {
  type: 'Feature'
  id?: string | number | null | undefined
  properties: Record<string, unknown> | null
  geometry: ScatterFeatureGeometry | null
}

/** GeoJSON the app gives: a FeatureCollection, a Feature, or a bare geometry. */
export type ScatterFeatureData = { type: 'FeatureCollection'; features: readonly ScatterFeature[] } | ScatterFeature | ScatterFeatureGeometry

/** A source of a MapLibre style to read the features of: vector tiles, PMTiles or GeoJSON. */
export interface ScatterFeatureSource {
  /** The `MapStyleSource` holding the style; an `Imagery` layer must use it (its worker reads the tiles). */
  mapStyleSource: MapStyleSource
  /** The style's source id (a key of the style's `sources`). */
  sourceId: string
  /** The source layer to read, such as `'landuse'` or `'landcover'`. Default: every source layer. */
  sourceLayer?: string
  /**
   * The deepest tile zoom read, near the camera: tiles far away read coarser levels, a few tiles each. Clamped to the
   * source's own zoom range. Default: 14.
   */
  maximumZoom?: number
}

/**
 * What a `ScatterFeatureMap` reads: the app's GeoJSON or a map style's source, a filter picking polygons, and their weights.
 */
export interface ScatterFeatureMapOptions {
  /** The app's GeoJSON. Pass this or `source`. */
  data?: ScatterFeatureData
  /** A map style's source, read near the camera. Pass this or `data`. */
  source?: ScatterFeatureSource
  /**
   * A MapLibre filter expression picking the features objects stand in, as in a style layer's `filter`, such as
   * `['==', ['get', 'landuse'], 'forest']`. Default: every polygon.
   */
  filter?: unknown
  /**
   * The weight inside the picked features, 0 to 1, which multiplies the scatter's `density`; or a function of each feature
   * (`feature => feature.properties?.class === 'wood' ? 1 : 0.3`). Where features overlap, the highest weighs. A weight
   * of 0 with `outsideWeight` 1 keeps objects out of the features instead (lakes, buildings). Default: 1.
   */
  weight?: number | ((feature: ScatterFeature) => number)
  /** The weight outside every picked feature, 0 to 1. Default: 0. */
  outsideWeight?: number
  /**
   * Numbers from each picked feature for the scatter's expressions, read there as `['get', name]`: a property's name (its
   * value as a number, 0 when it is not one), or a function of the feature. Where features overlap, the one with the
   * highest weight gives them (the last read when equal); outside every feature they are 0. For example
   * `{ height: 'height', broadleaf: feature => (feature.properties?.leaf_type === 'broadleaved' ? 1 : 0) }`. Default: none.
   */
  properties?: Record<string, string | ((feature: ScatterFeature) => number)>
}

/** `source.maximumZoom` by default. */
const DEFAULT_MAXIMUM_ZOOM = 14
/** The lowest zoom read for wide regions far away. */
const MINIMUM_ZOOM = 0
/** How long a reading of a source may wait (for the style, for an `Imagery` layer), in milliseconds. */
const READ_TIMEOUT_MILLISECONDS = 15_000

/** A picked polygon, with its weight and bounding box in degrees, ready to fill. */
interface WeightedPolygon {
  rings: readonly (readonly number[])[][]
  weight: number
  /** The feature's numbers, in the order of `properties`' names. */
  values: number[]
  west: number
  south: number
  east: number
  north: number
}

const validateSource = (source: ScatterFeatureSource): void => {
  if (typeof source.mapStyleSource?.querySourceFeatures !== 'function') {
    throw new Error('ScatterFeatureMap: `source.mapStyleSource` must be a MapStyleSource from @earthkit/globe.')
  }

  if (typeof source.sourceId !== 'string' || source.sourceId.length === 0) {
    throw new Error("ScatterFeatureMap: `source.sourceId` must name one of the style's sources.")
  }

  const maximumZoom = source.maximumZoom ?? DEFAULT_MAXIMUM_ZOOM

  if (!Number.isInteger(maximumZoom) || maximumZoom < 0 || maximumZoom > 24) {
    throw new Error(`ScatterFeatureMap: \`source.maximumZoom\` must be an integer from 0 to 24, got ${String(source.maximumZoom)}.`)
  }
}

/** Checks `weight`, `outsideWeight` and `properties`. */
const validateWeights = (options: ScatterFeatureMapOptions): void => {
  const { weight = 1, outsideWeight = 0 } = options

  if (typeof weight !== 'function' && !(weight >= 0 && weight <= 1)) {
    throw new Error(`ScatterFeatureMap: \`weight\` must be from 0 to 1, or a function of the feature, got ${String(weight)}.`)
  }

  if (!(outsideWeight >= 0 && outsideWeight <= 1)) throw new Error(`ScatterFeatureMap: \`outsideWeight\` must be from 0 to 1, got ${String(outsideWeight)}.`)

  for (const [name, property] of Object.entries(options.properties ?? {})) {
    if (typeof property !== 'string' && typeof property !== 'function') {
      throw new Error(`ScatterFeatureMap: \`properties.${name}\` must be a feature property's name or a function of the feature, got ${String(property)}.`)
    }
  }
}

/**
 * Checks the options, throwing an error that states the fix.
 * @example
 * import { validateScatterFeatureMapOptions } from '@earthkit/scatter'
 *
 * // Throws an error stating the fix when the options are wrong.
 * validateScatterFeatureMapOptions({ data: { type: 'FeatureCollection', features: [] }, weight: 0.8 })
 */
export const validateScatterFeatureMapOptions = (options: ScatterFeatureMapOptions): void => {
  const { data, source } = options

  if ((data === undefined) === (source === undefined)) {
    throw new Error("ScatterFeatureMap: pass either `data` (the app's GeoJSON) or `source` (a map style's source), not both or neither.")
  }

  if (data !== undefined && (typeof data !== 'object' || data === null || typeof (data as { type?: unknown }).type !== 'string')) {
    throw new Error('ScatterFeatureMap: `data` must be GeoJSON: a FeatureCollection, a Feature or a geometry, in longitude and latitude degrees.')
  }

  if (source !== undefined) validateSource(source)

  validateWeights(options)
}

/**
 * Where objects may stand, from map features picked with a MapLibre filter expression, for a `Scatter`: trees inside the
 * polygons tagged `landuse=forest` of a vector style, a PMTiles archive or the app's GeoJSON. Each terrain tile asks it for a
 * grid of weights over its region (`weight` inside the picked polygons, `outsideWeight` elsewhere), in place of the patches.
 * With a `source`, it reads the source's tiles over each terrain tile when one needs them; a reading that fails (the style
 * still loading, no `Imagery` layer within 15 s) rejects, and the scatter reads the tile again a little later.
 * `<ScatterFeatureSource>` makes one in React.
 * @example
 * import { Scatter, ScatterFeatureMap, type ScatterFeatureData } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 *
 * const meadow: ScatterFeatureData = {
 *   type: 'Feature',
 *   properties: { landuse: 'forest' },
 *   geometry: { type: 'Polygon', coordinates: [[[10, 50], [10.1, 50], [10.1, 50.1], [10, 50.1], [10, 50]]] },
 * }
 * const forest = new ScatterFeatureMap({ data: meadow, filter: ['==', ['get', 'landuse'], 'forest'] })
 * const trees = new Scatter({ geometry: new ConeGeometry(2, 8, 6).translate(0, 4, 0), densityMap: forest })
 * earth.addPlugin(trees)
 */
export class ScatterFeatureMap {
  readonly options: Readonly<ScatterFeatureMapOptions>
  protected readonly test: FeatureFilterTest | null
  /** The app's picked polygons, once (with `data`). */
  protected readonly polygons: WeightedPolygon[] | null
  protected disposed = false
  /** Aborted by `dispose()`: readings still out fail at once. */
  protected readonly abort = new AbortController()

  constructor(options: ScatterFeatureMapOptions) {
    validateScatterFeatureMapOptions(options)
    this.options = { ...options }
    this.test = options.filter === undefined ? null : createFeatureFilter(options.filter)
    this.polygons = options.data === undefined ? null : this.pick(toFeatures(options.data))
  }

  /**
   * The weights over a region (radians: west, south, east, north) on a `size` × `size` grid at cell centres, rows from
   * the south and columns from the west, 0 to 1; with the picked features' `properties` on the same grid.
   */
  async sample(region: readonly [number, number, number, number], size: number): Promise<ScatterDensitySample> {
    if (this.disposed) throw new Error('ScatterFeatureMap: sample() after dispose(); call scatter.setDensityMap(null) before featureMap.dispose().')

    const [west, south, east, north] = region.map(radians => radians * TO_DEGREES) as [number, number, number, number]
    const polygons = this.polygons ?? (await this.read(region))
    // Cells no polygon covers stay below 0 until they take the weight outside.
    const grid = new Float32Array(size * size).fill(-1)
    const names = Object.keys(this.options.properties ?? {})
    const properties = names.map(() => new Float32Array(size * size))
    const target: ScatterFillGrid = {
      weights: grid,
      size,
      westDegrees: west,
      southDegrees: south,
      eastDegrees: east,
      northDegrees: north,
      properties: names.length === 0 ? undefined : properties,
    }

    for (const polygon of polygons) {
      if (polygon.east < west || polygon.west > east || polygon.north < south || polygon.south > north) continue

      fillPolygon(target, polygon)
    }

    const outside = this.options.outsideWeight ?? 0

    for (let index = 0; index < grid.length; index++) if (grid[index]! < 0) grid[index] = outside

    return { weights: grid, properties: Object.fromEntries(names.map((name, index) => [name, properties[index]!])) }
  }

  /** Stops reading: readings still out fail at once. */
  dispose(): void {
    this.disposed = true
    this.abort.abort()
  }

  /** The source's picked polygons over a region (radians), read from its tiles at a zoom fitting the region. */
  protected async read(region: readonly [number, number, number, number]): Promise<WeightedPolygon[]> {
    const { mapStyleSource, sourceId, sourceLayer, maximumZoom = DEFAULT_MAXIMUM_ZOOM } = this.options.source!
    const [west, south, east, north] = region
    const zoom = zoomForRegion(region, maximumZoom, MINIMUM_ZOOM)
    const query = mapStyleSource.querySourceFeatures(sourceId, {
      ...(sourceLayer !== undefined ? { sourceLayer } : {}),
      ...(this.options.filter !== undefined ? { filter: this.options.filter } : {}),
      bounds: { westDegrees: west * TO_DEGREES, southDegrees: south * TO_DEGREES, eastDegrees: east * TO_DEGREES, northDegrees: north * TO_DEGREES },
      zoom,
    })
    let features: readonly ScatterFeature[]

    try {
      features = (await settleWithin(query, READ_TIMEOUT_MILLISECONDS, this.abort.signal, sourceId)) as ScatterFeature[]
    } catch (error) {
      // A source whose minimum zoom covers this wide region far away with too many tiles holds nothing to place here.
      if (error instanceof Error && error.message.includes('pass a lower `zoom`')) return []

      // Other failures may pass (a style still loading, a source being added): the scatter reads the tile again later.
      throw new Error(`ScatterFeatureMap: could not read "${sourceId}": ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }

    // The worker applied the filter (at the tile's zoom): only the weights are left to give.
    return this.pick(features, false)
  }

  /** The polygons of the features the filter keeps, with their weights. */
  protected pick(features: readonly ScatterFeature[], filter = true): WeightedPolygon[] {
    const polygons: WeightedPolygon[] = []
    const { weight = 1 } = this.options
    const properties = Object.values(this.options.properties ?? {})

    for (const feature of features) {
      if (feature.geometry === null) continue

      if (filter && this.test !== null && !this.test(feature)) continue

      const value = typeof weight === 'function' ? Math.min(1, Math.max(0, Number(weight(feature)) || 0)) : weight
      const values = properties.map(property => propertyValue(feature, property))

      for (const rings of polygonsOf(feature.geometry)) {
        const polygon = boundedPolygon(rings, value, values)

        if (polygon !== null) polygons.push(polygon)
      }
    }

    return polygons
  }
}

/** A feature's number for one of `properties`: a property's name or a function of the feature (0 when not a number). */
const propertyValue = (feature: ScatterFeature, property: string | ((feature: ScatterFeature) => unknown)): number => {
  const number = Number(typeof property === 'function' ? property(feature) : feature.properties?.[property])

  return Number.isFinite(number) ? number : 0
}

/** A polygon with its weight, numbers and bounds (degrees); null when it has no points. */
const boundedPolygon = (rings: number[][][], weight: number, values: number[]): WeightedPolygon | null => {
  let polygonWest = Infinity
  let polygonSouth = Infinity
  let polygonEast = -Infinity
  let polygonNorth = -Infinity

  for (const ring of rings) {
    for (const [longitude = 0, latitude = 0] of ring) {
      polygonWest = Math.min(polygonWest, longitude)
      polygonEast = Math.max(polygonEast, longitude)
      polygonSouth = Math.min(polygonSouth, latitude)
      polygonNorth = Math.max(polygonNorth, latitude)
    }
  }

  if (!(polygonWest <= polygonEast)) return null

  return { rings, weight, values, west: polygonWest, south: polygonSouth, east: polygonEast, north: polygonNorth }
}

/** A promise, or a rejection once `milliseconds` pass or `signal` aborts. */
const settleWithin = <Result>(promise: Promise<Result>, milliseconds: number, signal: AbortSignal, sourceId: string): Promise<Result> => {
  return new Promise<Result>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('the map was disposed'))

      return
    }

    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `no answer within ${milliseconds / 1000} s; put the MapStyleSource holding "${sourceId}" in an <Imagery> (its worker reads the tiles) and check that its style loads`,
          ),
        ),
      milliseconds,
    )
    const onAbort = () => reject(new Error('the map was disposed'))

    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    })
  })
}

/**
 * The features of GeoJSON: a collection's, a feature alone, or a geometry as a feature without properties.
 * @example
 * import { toFeatures } from '@earthkit/scatter'
 *
 * const features = toFeatures({ type: 'Polygon', coordinates: [[[10, 50], [10.1, 50], [10.1, 50.1], [10, 50]]] })
 * console.log(features.length) // 1
 */
export const toFeatures = (data: ScatterFeatureData): readonly ScatterFeature[] => {
  if (data.type === 'FeatureCollection') return (data as { features: readonly ScatterFeature[] }).features

  if (data.type === 'Feature') return [data as ScatterFeature]

  return [{ type: 'Feature', properties: {}, geometry: data as ScatterFeatureGeometry }]
}

/**
 * Each polygon of a geometry, as its rings (the outer ring, then its holes).
 * @example
 * import { polygonsOf } from '@earthkit/scatter'
 *
 * const polygons = polygonsOf({ type: 'Polygon', coordinates: [[[10, 50], [10.1, 50], [10.1, 50.1], [10, 50]]] })
 * console.log(polygons.length) // 1
 */
export const polygonsOf = (geometry: ScatterFeatureGeometry): number[][][][] => {
  switch (geometry.type) {
    case 'Polygon':
      return [geometry.coordinates]
    case 'MultiPolygon':
      return geometry.coordinates
    case 'GeometryCollection':
      return geometry.geometries.flatMap(each => polygonsOf(each))
    case 'Point':
    case 'MultiPoint':
    case 'LineString':
    case 'MultiLineString':
      return []
  }

  // GeoJSON from the app may hold a type its declaration does not.
  return []
}

/** The grid `fillPolygon` fills: a `size` × `size` grid of weights over a region in degrees, rows from the south and columns from the west. */
export interface ScatterFillGrid {
  weights: Float32Array
  size: number
  westDegrees: number
  southDegrees: number
  eastDegrees: number
  northDegrees: number
  /** Grids of the features' numbers, one per name, set where a polygon raises the weight. Default: none. */
  properties?: readonly Float32Array[] | undefined
}

/** A polygon for `fillPolygon`: its rings (longitude and latitude degrees), its weight, and its numbers for `properties`. */
export interface ScatterFillPolygon {
  rings: readonly (readonly (readonly number[])[])[]
  weight: number
  /** One number per grid of `properties`. */
  values?: readonly number[] | undefined
}

/**
 * Raises the cells of a grid whose centres lie inside a polygon to its weight, by scanlines with the even-odd rule
 * (holes stay out). A cell already weighing more keeps its weight and numbers.
 * @example
 * import { fillPolygon } from '@earthkit/scatter'
 *
 * // A 16 x 16 grid over 10 to 11 degrees east and 50 to 51 degrees north, with one square of weight 1 filled in.
 * const size = 16
 * const weights = new Float32Array(size * size)
 * const rings = [[[10.2, 50.2], [10.8, 50.2], [10.8, 50.8], [10.2, 50.8], [10.2, 50.2]]]
 * fillPolygon({ weights, size, westDegrees: 10, southDegrees: 50, eastDegrees: 11, northDegrees: 51 }, { rings, weight: 1 })
 */
export const fillPolygon = (grid: ScatterFillGrid, polygon: ScatterFillPolygon): void => {
  const { size } = grid
  const scanned = scanRings(polygon.rings, grid)
  const crossings: number[] = []
  const firstRow = Math.max(0, Math.ceil(scanned.lowest - 0.5))
  const lastRow = Math.min(size - 1, Math.floor(scanned.highest - 0.5))

  for (let row = firstRow; row <= lastRow; row++) {
    scanlineCrossings(scanned, row + 0.5, crossings)
    crossings.sort((left, right) => left - right)
    for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
      // Cells whose centre (column + 0.5) lies between the two crossings.
      const firstColumn = Math.max(0, Math.ceil(crossings[pair]! - 0.5))
      const lastColumn = Math.min(size - 1, Math.ceil(crossings[pair + 1]! - 0.5) - 1)

      for (let column = firstColumn; column <= lastColumn; column++) fillCell(grid, polygon, row * size + column)
    }
  }
}

/** A polygon's rings in grid rows and columns, each vertex's once (the scanlines revisit every edge), and the rows it reaches. */
interface ScannedRings {
  rowsOfRings: Float64Array[]
  columnsOfRings: Float64Array[]
  lowest: number
  highest: number
}

const scanRings = (rings: ScatterFillPolygon['rings'], grid: ScatterFillGrid): ScannedRings => {
  const { size, westDegrees, southDegrees } = grid
  const columnsPerDegree = size / (grid.eastDegrees - westDegrees)
  const rowsPerDegree = size / (grid.northDegrees - southDegrees)
  const scanned: ScannedRings = { rowsOfRings: [], columnsOfRings: [], lowest: Infinity, highest: -Infinity }

  for (const ring of rings) {
    const rowsOfRing = new Float64Array(ring.length)
    const columnsOfRing = new Float64Array(ring.length)

    for (let index = 0; index < ring.length; index++) {
      const point = ring[index]!
      const row = (point[1]! - southDegrees) * rowsPerDegree

      rowsOfRing[index] = row
      columnsOfRing[index] = (point[0]! - westDegrees) * columnsPerDegree
      scanned.lowest = Math.min(scanned.lowest, row)
      scanned.highest = Math.max(scanned.highest, row)
    }

    scanned.rowsOfRings.push(rowsOfRing)
    scanned.columnsOfRings.push(columnsOfRing)
  }

  return scanned
}

/** Where the rings' edges cross the scanline at `y` (in columns), into `crossings`. */
const scanlineCrossings = (scanned: ScannedRings, y: number, crossings: number[]): void => {
  crossings.length = 0
  for (let ringIndex = 0; ringIndex < scanned.rowsOfRings.length; ringIndex++) {
    const rowsOfRing = scanned.rowsOfRings[ringIndex]!
    const columnsOfRing = scanned.columnsOfRings[ringIndex]!
    let fromY = rowsOfRing.at(-1)!
    let fromX = columnsOfRing[rowsOfRing.length - 1]!

    for (let index = 0; index < rowsOfRing.length; index++) {
      const toY = rowsOfRing[index]!
      const toX = columnsOfRing[index]!

      // Half-open, so a vertex on the scanline counts once.
      if (fromY <= y !== toY <= y) crossings.push(fromX + ((y - fromY) / (toY - fromY)) * (toX - fromX))

      fromY = toY
      fromX = toX
    }
  }
}

/** Raises a cell to the weight, unless a feature weighing more holds it; the feature weighing most (the last at an equal weight) gives the numbers. */
const fillCell = (grid: ScatterFillGrid, polygon: ScatterFillPolygon, at: number): void => {
  const { weights, properties } = grid
  const { weight, values } = polygon

  if (weights[at]! > weight) return

  weights[at] = weight
  if (properties === undefined || values === undefined) return

  for (let index = 0; index < properties.length; index++) properties[index]![at] = values[index]!
}
