import { AttributionTracker, type GeographicBounds, type ImagerySource } from '@earthkit/globe'
import { XYZImageryOverlay } from '@earthkit/globe/tiles'
import { Color, SRGBColorSpace } from 'three'

import { GeoTiffClient } from './GeoTiffClient.js'
import { isGeographicCode, projectionOfCode, type GeoTiffProjection } from './projections.js'
import type { GeoTiffHeader, GeoTiffStyle } from './readerMessages.js'
import { TilePlanner } from './tilePlan.js'

const RAMP_ENTRIES = 256

/** A value of the band and the colour it is drawn in. A colour is any CSS one. */
export type GeoTiffColorStop = readonly [value: number, color: string]

/**
 * What a `GeoTiffSource` reads: the file, and how its values become colours.
 */
export interface GeoTiffSourceOptions {
  /**
   * The file's address. The server must answer range requests, and send CORS headers when it is on another origin. Pass this
   * or `data`.
   * @example 'https://example.com/orthophoto.tif'
   */
  url?: string
  /** The file itself, such as one the user dropped on the page. */
  data?: Blob
  /** Headers sent with each request, such as an authorization. */
  requestHeaders?: Readonly<Record<string, string>>
  /**
   * The file's coordinate system, for one that is not built in. Degrees, Web Mercator, UTM and the main national, continental
   * and polar grids are, by their EPSG code (the package's skill lists them). A proj4 converter is one: `proj4('EPSG:27700')`,
   * with that code defined.
   */
  projection?: GeoTiffProjection
  /** Bands drawn, from 0: three for red, green and blue, or one. Default: the file's colours, or its first band. */
  bands?: readonly number[]
  /** Values drawn darkest and brightest. Default: the whole range of the file's integers; needed for floating point values. */
  valueRange?: readonly [number, number]
  /** Colours of a single band by value, lowest first, blended in between. Sets `valueRange`. */
  colorStops?: readonly GeoTiffColorStop[]
  /**
   * The value that means "no data", drawn clear. Default: the one written in the file. Pictures stored as YCbCr (JPEG), CMYK
   * or CIELab have none: they leave parts out with a mask.
   */
  noDataValue?: number
  /** `nearest` keeps pixels sharp and classes unmixed (land cover). Default: 'linear'. */
  resampling?: 'linear' | 'nearest'
  /** Credit for the picture, same format as `RasterTileSource`'s. */
  attribution?: string | readonly string[]
  /**
   * Starts the worker that reads the file: pass a factory for a bundler that does not follow
   * `new Worker(new URL(…, import.meta.url))`, or null to read on the main thread. Default: the worker of the package.
   */
  createWorker?: (() => Worker) | null
}

/**
 * Starts the worker shipped with the package, which downloads, decodes and reprojects tiles.
 *
 * @example
 * ```ts
 * import { createGeoTiffWorker, GeoTiffSource } from '@earthkit/geotiff'
 *
 * const source = new GeoTiffSource({ url: 'https://example.com/orthophoto.tif', createWorker: createGeoTiffWorker })
 * ```
 */
export const createGeoTiffWorker = (): Worker => {
  // The published build points at the bundled worker instead (tsdown.config.ts).
  return new Worker(new URL('./geoTiffWorker.ts', import.meta.url), { type: 'module', name: 'earthkit geotiff' })
}

/** The colours of a ramp's entries, in sRGB as the picture is. */
const buildRamp = (stops: readonly GeoTiffColorStop[]): Uint8Array => {
  const ramp = new Uint8Array(RAMP_ENTRIES * 4)
  const colors = stops.map(([, color]) => new Color().setStyle(color, SRGBColorSpace).convertLinearToSRGB())
  const low = stops[0]![0]
  const high = stops.at(-1)![0]
  const color = new Color()
  let next = 1

  for (let entry = 0; entry < RAMP_ENTRIES; entry++) {
    const value = low + ((high - low) * entry) / (RAMP_ENTRIES - 1)

    while (next < stops.length - 1 && value > stops[next]![0]) next++

    const from = stops[next - 1]![0]

    color.lerpColors(colors[next - 1]!, colors[next]!, (value - from) / (stops[next]![0] - from))
    ramp.set([color.r * 255, color.g * 255, color.b * 255, 255], entry * 4)
  }

  return ramp
}

const styleOf = ({ bands = [], valueRange, colorStops, noDataValue, resampling = 'linear' }: GeoTiffSourceOptions): GeoTiffStyle => {
  const range = colorStops === undefined ? valueRange : ([colorStops[0]![0], colorStops.at(-1)![0]] as const)

  return {
    bands,
    valueRange: range ?? null,
    ramp: colorStops === undefined ? null : buildRamp(colorStops),
    noDataValue: noDataValue ?? null,
    resampling,
  }
}

const validate = ({ url, data, bands, valueRange, colorStops }: GeoTiffSourceOptions): void => {
  if ((url === undefined) === (data === undefined)) {
    throw new Error('GeoTiffSource: pass either `url` (the address of the file) or `data` (the file as a Blob).')
  }

  if (bands !== undefined && bands.length !== 1 && bands.length !== 3) {
    throw new Error(`GeoTiffSource: \`bands\` takes one band, or three for red, green and blue; got ${bands.length}.`)
  }

  if (valueRange !== undefined && valueRange[0] === valueRange[1]) throw new Error('GeoTiffSource: `valueRange` needs two different values.')

  if (colorStops === undefined) return

  if (bands?.length === 3) throw new Error('GeoTiffSource: `colorStops` colour a single band; pass one band in `bands`.')

  if (colorStops.length < 2 || colorStops.some(([value], index) => index > 0 && value <= colorStops[index - 1]![0])) {
    throw new Error('GeoTiffSource: `colorStops` needs at least two [value, color] pairs, their values growing.')
  }
}

/** Nothing to draw, for a file that could not be opened: an empty box in the world's corner, which no tile overlaps. */
const EMPTY = { levels: 1, bounds: { westDegrees: -180, southDegrees: -90, eastDegrees: -180, northDegrees: -90 } satisfies GeographicBounds }

/** One layer's hold on the file: its worker, ended with the overlay. */
class GeoTiffOverlay extends XYZImageryOverlay {
  protected readonly client: GeoTiffClient

  constructor(client: GeoTiffClient, options: ConstructorParameters<typeof XYZImageryOverlay>[0]) {
    super(options)
    this.client = client
  }

  /** `Imagery.dispose` calls it; the tiles themselves are let go of one by one, by the terrain. */
  dispose(): void {
    this.client.dispose()
  }
}

/**
 * A GeoTIFF draped on the terrain, read straight from a file server: a cloud-optimised one (COG) is tiled and holds smaller
 * copies of itself, so each view downloads only the parts it shows. A worker reads and reprojects it. Goes inside `<Imagery>`.
 *
 * @example
 * ```ts
 * import { Imagery } from '@earthkit/globe'
 * import { GeoTiffSource } from '@earthkit/geotiff'
 *
 * const orthophoto = new Imagery({ sources: [new GeoTiffSource({ url: 'https://example.com/orthophoto.tif', attribution: '© Example agency' })] })
 * ```
 */
export class GeoTiffSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  readonly options: Readonly<GeoTiffSourceOptions>
  protected readonly style: GeoTiffStyle
  /** Problems already logged: a file without overviews would repeat its own for every tile. */
  protected readonly reported = new Set<string>()

  constructor(options: GeoTiffSourceOptions) {
    super(options.attribution)
    validate(options)
    this.options = options
    this.style = styleOf(options)
  }

  createOverlay({ opacity }: { opacity: number }): XYZImageryOverlay {
    const { createWorker = createGeoTiffWorker } = this.options
    const client = new GeoTiffClient(createWorker)
    let planner: TilePlanner | null = null

    return new GeoTiffOverlay(client, {
      url: '',
      projection: 'EPSG:3857',
      opacity,
      prepare: async () => {
        try {
          planner = await this.openWith(client)

          return planner.footprint()
        } catch (error) {
          // Not thrown: the terrain waits for its imagery, so one unreadable file would leave the map empty.
          this.report(error)

          return EMPTY
        }
      },
      loadTile: async (x, y, level, signal) => {
        if (planner === null) return null

        try {
          return await client.readTile(planner.plan(x, y, level), signal)
        } catch (error) {
          signal.throwIfAborted()
          this.report(error)

          return null
        }
      },
    })
  }

  protected async openWith(client: GeoTiffClient): Promise<TilePlanner> {
    const { url, data, requestHeaders, projection } = this.options
    const location = {
      ...(url === undefined ? {} : { url: new URL(url, globalThis.location?.href).href }),
      ...(data && { data }),
      ...(requestHeaders && { requestHeaders }),
    }
    const header = await client.open(location, this.style)

    return new TilePlanner(header, projection ?? this.builtInProjection(header), projection === undefined && isGeographicCode(header.code))
  }

  protected builtInProjection({ code }: GeoTiffHeader): GeoTiffProjection {
    const projection = projectionOfCode(code)

    if (projection !== null) return projection

    throw new Error(
      `its coordinate system (${code === null ? 'not written as an EPSG code' : `EPSG:${code}`}) is not built in: pass \`projection\`, such as a proj4 converter, or reproject the file with \`gdalwarp -t_srs EPSG:3857\`.`,
    )
  }

  protected report(error: unknown): void {
    if (error instanceof DOMException && error.name === 'AbortError') return

    const message = `GeoTiffSource: cannot read ${this.options.url ?? 'the file'}: ${(error as Error).message}`

    if (this.reported.has(message)) return

    this.reported.add(message)
    console.error(message)
  }
}
