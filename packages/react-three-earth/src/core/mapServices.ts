import { XYZImageryOverlay } from '../tiles/imagery/XYZImageryOverlay.js'
import { mercatorBoundingBox } from '../vector/worker/tileSources.js'
import { AttributionTracker } from './attribution.js'
import type { GeographicBounds } from './camera.js'
import type { ImagerySource } from './sources.js'

/** The grids map services are asked for: Web Mercator, or longitude and latitude in degrees. */
export type MapServiceProjection = 'EPSG:3857' | 'EPSG:4326'

/** What `WmsSource` and `WmtsSource` share. */
interface MapServiceOptions {
  /** Projection of the requests, one the service lists for the layer. Default: 'EPSG:3857'. */
  projection?: MapServiceProjection
  /** Image format, one the service lists. Default: 'image/png'. */
  format?: string
  /** Where the layer has data: no tile is requested outside. Default: the whole Earth. */
  bounds?: GeographicBounds
  /** Credit for the layer, same format as `RasterTileSource`'s. */
  attribution?: string | readonly string[]
}

/**
 * What a `WmsSource` asks for: the service's address, its layers, and how the map is cut into requests. The names are in the
 * service's capabilities document (`?service=WMS&request=GetCapabilities`).
 */
export interface WmsSourceOptions extends MapServiceOptions {
  /**
   * The service's address, without the WMS parameters. A query it already has (`?map=…`) is kept.
   * @example 'https://example.com/geoserver/wms'
   */
  url: string
  /** The layers to draw, by name, bottom first. */
  layers: string | readonly string[]
  /** One style per layer. Default: the service's own. */
  styles?: string | readonly string[]
  /** The protocol version. Default: '1.3.0'. */
  version?: '1.1.1' | '1.3.0'
  /** Asks for a transparent background, so the layers below show where this one is empty. Default: true. */
  transparent?: boolean
  /** Size of each requested picture in pixels: 512 makes a quarter of the requests of 256. Default: 256. */
  tileDimensionPixels?: number
  /** Number of zoom levels requested, 20 being about 0.3 m per pixel; closer in, the last one is stretched. Default: 20. */
  levels?: number
  /** More query parameters, for a dimension (`{ TIME: '2026-06-21' }`) or a vendor's options. */
  parameters?: Readonly<Record<string, string>>
}

/**
 * What a `WmtsSource` asks for: the service's address, a layer and one of its tile matrix sets. The names are in the service's
 * capabilities document (`?service=WMTS&request=GetCapabilities`).
 */
export interface WmtsSourceOptions extends MapServiceOptions {
  /**
   * Either the layer's `ResourceURL` template, with `{TileMatrix}`, `{TileRow}` and `{TileCol}`, or the address of a service
   * that answers key-value requests.
   * @example 'https://example.com/wmts/{Layer}/{Style}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png'
   */
  url: string
  /** The layer's identifier. */
  layer: string
  /** The tile matrix set's identifier. Its grid must be the standard one of `projection` (see `WmtsSource`). */
  tileMatrixSet: string
  /** The style's identifier. Default: 'default'. */
  style?: string
  /** Each level's `TileMatrix` identifier, from level 0, when they are not plain numbers (`EPSG:4326:0`…). Sets `levels`. */
  tileMatrixLabels?: readonly string[]
  /** Number of zoom levels the tile matrix set has. Default: 20, or the number of labels. */
  levels?: number
  /** Tile size in pixels. Default: 256. */
  tileDimensionPixels?: number
  /** Values of the layer's dimensions, such as `{ Time: '2026-06-21' }`: placeholders of the template, or query parameters. */
  dimensions?: Readonly<Record<string, string>>
}

const joined = (names: string | readonly string[] | undefined): string => (typeof names === 'string' ? names : (names ?? []).join(','))

/** `url` with `parameters` added to its query; one it already has, in any case, is replaced. */
const withQuery = (url: string, parameters: ReadonlyMap<string, string>): string => {
  const [address = '', query = ''] = url.split('?')
  const names = new Set([...parameters.keys()].map(name => name.toLowerCase()))
  const kept = query.split('&').filter(part => part !== '' && !names.has(part.split('=')[0]!.toLowerCase()))
  const added = [...parameters].map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)

  return `${address}?${[...kept, ...added].join('&')}`
}

/** A tile's west, south, east and north in the projection's own units, its row counted from the north. */
const tileBoundingBox = (projection: MapServiceProjection, x: number, y: number, level: number): number[] => {
  if (projection === 'EPSG:3857') return mercatorBoundingBox(x, y, level)

  const spanDegrees = 180 / 2 ** level

  return [x * spanDegrees - 180, 90 - (y + 1) * spanDegrees, (x + 1) * spanDegrees - 180, 90 - y * spanDegrees]
}

/**
 * Imagery from a Web Map Service (WMS 1.1.1 or 1.3.0), the protocol of most national mapping agencies and of GeoServer,
 * MapServer and QGIS Server. The map is cut into the tiles of a standard grid, and each is one `GetMap` request. Goes inside
 * `<Imagery>`. The service must send CORS headers.
 *
 * @example
 * ```ts
 * import { Imagery, WmsSource } from '@earthkit/globe'
 *
 * const imagery = new Imagery({
 *   sources: [new WmsSource({ url: 'https://example.com/geoserver/wms', layers: 'city:parcels', attribution: '© Example agency' })],
 * })
 * ```
 */
export class WmsSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  readonly options: Readonly<WmsSourceOptions>

  constructor(options: WmsSourceOptions) {
    super(options.attribution)
    if (joined(options.layers) === '') {
      throw new Error("WmsSource: pass at least one layer name in `layers`, as listed in the service's capabilities document.")
    }

    this.options = options
  }

  /** The `GetMap` request of a tile, its row counted from the north. */
  getTileUrl(x: number, y: number, level: number): string {
    const { url, layers, styles, version = '1.3.0', transparent = true, format = 'image/png', projection = 'EPSG:3857', parameters = {} } = this.options
    const { tileDimensionPixels = 256 } = this.options
    const [west, south, east, north] = tileBoundingBox(projection, x, y, level)
    const isCurrentVersion = version === '1.3.0'
    // WMS 1.3.0 follows the axis order of EPSG:4326, which puts latitude first.
    const boundingBox = isCurrentVersion && projection === 'EPSG:4326' ? [south, west, north, east] : [west, south, east, north]

    return withQuery(
      url,
      new Map([
        ['SERVICE', 'WMS'],
        ['VERSION', version],
        ['REQUEST', 'GetMap'],
        ['LAYERS', joined(layers)],
        ['STYLES', joined(styles)],
        [isCurrentVersion ? 'CRS' : 'SRS', projection],
        ['BBOX', boundingBox.join(',')],
        ['WIDTH', String(tileDimensionPixels)],
        ['HEIGHT', String(tileDimensionPixels)],
        ['FORMAT', format],
        ['TRANSPARENT', transparent ? 'TRUE' : 'FALSE'],
        ...Object.entries(parameters),
      ]),
    )
  }

  createOverlay({ opacity }: { opacity: number }): XYZImageryOverlay {
    return createServiceOverlay(this, { ...this.options, levels: this.options.levels ?? 20 }, opacity)
  }
}

/**
 * Imagery from a Web Map Tile Service (WMTS 1.0.0), by its `ResourceURL` template or by key-value requests. Goes inside
 * `<Imagery>`. The tile matrix set must be the standard grid of its projection: one 256-pixel tile for the world in Web Mercator
 * (`GoogleMapsCompatible`, `WebMercatorQuad`), or two side by side in EPSG:4326 (`WorldCRS84Quad`), halving at each level.
 *
 * @example
 * ```ts
 * import { Imagery, WmtsSource } from '@earthkit/globe'
 *
 * const imagery = new Imagery({
 *   sources: [
 *     new WmtsSource({
 *       url: 'https://example.com/wmts/{Layer}/{Style}/{Time}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.jpg',
 *       layer: 'daily',
 *       tileMatrixSet: 'GoogleMapsCompatible',
 *       dimensions: { Time: '2026-06-21' },
 *       levels: 10,
 *     }),
 *   ],
 * })
 * ```
 */
export class WmtsSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  readonly options: Readonly<WmtsSourceOptions>
  /** Whether `url` is a template, else the address of a key-value service. */
  protected readonly isTemplate: boolean

  constructor(options: WmtsSourceOptions) {
    super(options.attribution)
    const placeholders = [/{TileMatrix}/i, /{TileRow}/i, /{TileCol}/i].filter(placeholder => placeholder.test(options.url))

    if (placeholders.length > 0 && placeholders.length !== 3) {
      throw new Error(
        `WmtsSource: a template url needs {TileMatrix}, {TileRow} and {TileCol}, got "${options.url}". For a key-value service, pass its address alone.`,
      )
    }

    this.options = options
    this.isTemplate = placeholders.length === 3
  }

  /** The address of a tile, its row counted from the north. */
  getTileUrl(x: number, y: number, level: number): string {
    const { url, layer, tileMatrixSet, style = 'default', format = 'image/png', tileMatrixLabels, dimensions = {} } = this.options
    const parameters = new Map([
      ['Layer', layer],
      ['Style', style],
      ['Format', format],
      ['TileMatrixSet', tileMatrixSet],
      ['TileMatrix', tileMatrixLabels?.[level] ?? String(level)],
      ['TileRow', String(y)],
      ['TileCol', String(x)],
      ...Object.entries(dimensions),
    ])

    if (!this.isTemplate) return withQuery(url, new Map([['Service', 'WMTS'], ['Request', 'GetTile'], ['Version', '1.0.0'], ...parameters]))

    const values = new Map([...parameters].map(([name, value]) => [name.toLowerCase(), value]))

    return url.replaceAll(/{([^{}]+)}/g, (placeholder, name: string) => {
      const value = values.get(name.toLowerCase())

      return value === undefined ? placeholder : encodeURIComponent(value)
    })
  }

  createOverlay({ opacity }: { opacity: number }): XYZImageryOverlay {
    const { levels, tileMatrixLabels } = this.options

    return createServiceOverlay(this, { ...this.options, levels: tileMatrixLabels?.length ?? levels ?? 20 }, opacity)
  }
}

const createServiceOverlay = (
  source: { getTileUrl(x: number, y: number, level: number): string },
  { projection = 'EPSG:3857', tileDimensionPixels = 256, levels, bounds }: Pick<WmsSourceOptions, 'projection' | 'tileDimensionPixels' | 'levels' | 'bounds'>,
  opacity: number,
): XYZImageryOverlay => {
  return new XYZImageryOverlay({
    url: '',
    getTileUrl: (x, y, level) => source.getTileUrl(x, y, level),
    ...(levels !== undefined ? { levels } : {}),
    ...(bounds !== undefined ? { bounds } : {}),
    tileDimension: tileDimensionPixels,
    projection,
    opacity,
  })
}
