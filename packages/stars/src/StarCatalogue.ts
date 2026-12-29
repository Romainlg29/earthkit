import type { Vector3 } from 'three'

/** The first four bytes of a star catalogue file, 'EKST'. */
const MAGIC = 0x5453_4b45
const FORMAT_VERSION = 1
const HEADER_BYTES = 16
/** Bytes per star in the file: direction (3 × 4), proper motion (2 × 4), catalogue number (4), magnitude and B − V (2 × 2). */
const BYTES_PER_STAR = 28
/** The Int16 that stands for an unknown B − V in the file. */
const UNKNOWN_COLOR_INDEX = -32_768
const MILLIARCSECONDS_TO_RADIANS = Math.PI / (180 * 3600 * 1000)

/** One star, to build a catalogue of the app's own (`StarCatalogue.fromStars`). */
export interface StarEntry {
  /** Right ascension in the ICRS at the catalogue's epoch, degrees. */
  rightAscensionDegrees: number
  /** Declination in the ICRS at the catalogue's epoch, degrees. */
  declinationDegrees: number
  /** Apparent visual magnitude (Johnson V). */
  magnitude: number
  /** B − V colour index, magnitudes. Default: unknown (drawn as a sun-like star). */
  colorIndex?: number
  /** Proper motion in right ascension, times the cosine of the declination, milliarcseconds per year. Default: 0. */
  properMotionRightAscensionMilliarcsecondsPerYear?: number
  /** Proper motion in declination, milliarcseconds per year. Default: 0. */
  properMotionDeclinationMilliarcsecondsPerYear?: number
  /** The star's number in its catalogue (the HR number in the shipped one), or 0. Default: 0. */
  number?: number
}

/** The arrays of a `StarCatalogue`, as its fields describe them. */
export interface StarCatalogueData {
  epoch: number
  directions: Float32Array
  properMotions: Float32Array
  magnitudes: Float32Array
  colorIndices: Float32Array
  catalogueNumbers: Uint32Array
}

/**
 * A star catalogue in memory: each star's direction in the celestial reference frame (ICRS) at the catalogue's epoch, its
 * proper motion, V magnitude and B − V colour. Load the one this package ships with `loadStarCatalogue`, or make one with
 * `fromStars`. Stars are sorted brightest first.
 *
 * @example
 * ```ts
 * import { StarCatalogue } from '@earthkit/stars'
 *
 * const catalogue = StarCatalogue.fromStars([
 *   { rightAscensionDegrees: 101.287, declinationDegrees: -16.716, magnitude: -1.46, colorIndex: 0, number: 32349 },
 *   { rightAscensionDegrees: 279.235, declinationDegrees: 38.784, magnitude: 0.03, colorIndex: 0, number: 91262 },
 * ])
 * const sirius = catalogue.findNumber(32349) // 0
 * ```
 */
export class StarCatalogue {
  /** Number of stars. */
  readonly count: number
  /** The Julian epoch (Terrestrial Time) of the directions: 2000 for J2000.0. */
  readonly epoch: number
  /** Unit directions, ICRS, at `epoch`: x, y, z per star. */
  readonly directions: Float32Array
  /** Proper motions, milliarcseconds per year: in right ascension (times the cosine of the declination), then in declination. */
  readonly properMotions: Float32Array
  /** Apparent V magnitudes. */
  readonly magnitudes: Float32Array
  /** B − V colour indices; NaN where unknown. */
  readonly colorIndices: Float32Array
  /** Each star's number in its catalogue (the Harvard Revised number in the shipped one); 0 for a star without one. */
  readonly catalogueNumbers: Uint32Array
  protected byNumber: Map<number, number> | null = null

  constructor({ epoch, directions, properMotions, magnitudes, colorIndices, catalogueNumbers }: StarCatalogueData) {
    const count = magnitudes.length

    if (directions.length !== count * 3 || properMotions.length !== count * 2 || colorIndices.length !== count || catalogueNumbers.length !== count) {
      throw new Error('StarCatalogue: give 3 direction values and 2 proper motions per star, and one magnitude, colour index and catalogue number each.')
    }

    this.count = count
    this.epoch = epoch
    this.directions = directions
    this.properMotions = properMotions
    this.magnitudes = magnitudes
    this.colorIndices = colorIndices
    this.catalogueNumbers = catalogueNumbers
  }

  /**
   * A catalogue from the app's own stars, at `epoch` (default 2000: J2000.0), sorted brightest first.
   *
   * @example
   * ```ts
   * import { StarCatalogue } from '@earthkit/stars'
   *
   * const polaris = StarCatalogue.fromStars([{ rightAscensionDegrees: 37.955, declinationDegrees: 89.264, magnitude: 1.97, colorIndex: 0.64 }])
   * ```
   */
  static fromStars(stars: readonly StarEntry[], epoch = 2000): StarCatalogue {
    const sorted = [...stars].sort((left, right) => left.magnitude - right.magnitude)
    const count = sorted.length
    const directions = new Float32Array(count * 3)
    const properMotions = new Float32Array(count * 2)
    const magnitudes = new Float32Array(count)
    const colorIndices = new Float32Array(count)
    const catalogueNumbers = new Uint32Array(count)

    for (let index = 0; index < count; index++) {
      const star = sorted[index]!
      const rightAscension = (star.rightAscensionDegrees * Math.PI) / 180
      const declination = (star.declinationDegrees * Math.PI) / 180

      directions[index * 3] = Math.cos(declination) * Math.cos(rightAscension)
      directions[index * 3 + 1] = Math.cos(declination) * Math.sin(rightAscension)
      directions[index * 3 + 2] = Math.sin(declination)
      properMotions[index * 2] = star.properMotionRightAscensionMilliarcsecondsPerYear ?? 0
      properMotions[index * 2 + 1] = star.properMotionDeclinationMilliarcsecondsPerYear ?? 0
      magnitudes[index] = star.magnitude
      colorIndices[index] = star.colorIndex ?? Number.NaN
      catalogueNumbers[index] = star.number ?? 0
    }

    return new StarCatalogue({ epoch, directions, properMotions, magnitudes, colorIndices, catalogueNumbers })
  }

  /**
   * Reads a catalogue file (the format `scripts/build-catalogue.mjs` writes, uncompressed). Throws, stating the fix, on
   * anything else.
   *
   * @example
   * ```ts
   * import { StarCatalogue } from '@earthkit/stars'
   *
   * declare const bytes: ArrayBuffer
   *
   * const catalogue = StarCatalogue.parse(bytes)
   * ```
   */
  static parse(buffer: ArrayBuffer): StarCatalogue {
    const view = new DataView(buffer)

    if (buffer.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC) {
      throw new Error(
        'StarCatalogue.parse: this is not a star catalogue file. Pass the bytes of stars.bin.gz from @earthkit/stars, decompressed (loadStarCatalogue does it).',
      )
    }

    const version = view.getUint32(4, true)

    if (version !== FORMAT_VERSION) {
      throw new Error(
        `StarCatalogue.parse: the file is in format ${version}, this @earthkit/stars reads ${FORMAT_VERSION}. Use the stars.bin.gz of the same version.`,
      )
    }

    const count = view.getUint32(8, true)
    const epoch = view.getFloat32(12, true)

    if (buffer.byteLength < HEADER_BYTES + count * BYTES_PER_STAR) {
      throw new Error(`StarCatalogue.parse: the file holds fewer bytes than its ${count} stars need; it was cut short. Download it again.`)
    }

    let offset = HEADER_BYTES
    const directions = new Float32Array(count * 3)
    const properMotions = new Float32Array(count * 2)
    const magnitudes = new Float32Array(count)
    const colorIndices = new Float32Array(count)
    const catalogueNumbers = new Uint32Array(count)

    for (let index = 0; index < count * 3; index++, offset += 4) directions[index] = view.getFloat32(offset, true)

    for (let index = 0; index < count * 2; index++, offset += 4) properMotions[index] = view.getFloat32(offset, true)

    for (let index = 0; index < count; index++, offset += 4) catalogueNumbers[index] = view.getUint32(offset, true)

    for (let index = 0; index < count; index++, offset += 2) magnitudes[index] = view.getInt16(offset, true) / 1000

    for (let index = 0; index < count; index++, offset += 2) {
      const value = view.getInt16(offset, true)

      colorIndices[index] = value === UNKNOWN_COLOR_INDEX ? Number.NaN : value / 1000
    }

    return new StarCatalogue({ epoch, directions, properMotions, magnitudes, colorIndices, catalogueNumbers })
  }

  /**
   * The catalogue in the file format `parse` reads, with magnitudes and colours rounded to a thousandth.
   *
   * @example
   * ```ts
   * import { StarCatalogue } from '@earthkit/stars'
   *
   * declare const catalogue: StarCatalogue
   *
   * const copy = StarCatalogue.parse(catalogue.serialize())
   * ```
   */
  serialize(): ArrayBuffer {
    const count = this.count
    const buffer = new ArrayBuffer(HEADER_BYTES + count * BYTES_PER_STAR)
    const view = new DataView(buffer)
    let offset = HEADER_BYTES

    view.setUint32(0, MAGIC, true)
    view.setUint32(4, FORMAT_VERSION, true)
    view.setUint32(8, count, true)
    view.setFloat32(12, this.epoch, true)
    for (let index = 0; index < count * 3; index++, offset += 4) view.setFloat32(offset, this.directions[index]!, true)

    for (let index = 0; index < count * 2; index++, offset += 4) view.setFloat32(offset, this.properMotions[index]!, true)

    for (let index = 0; index < count; index++, offset += 4) view.setUint32(offset, this.catalogueNumbers[index]!, true)

    for (let index = 0; index < count; index++, offset += 2) view.setInt16(offset, Math.round(this.magnitudes[index]! * 1000), true)

    for (let index = 0; index < count; index++, offset += 2) {
      const value = this.colorIndices[index]!

      view.setInt16(offset, Number.isNaN(value) ? UNKNOWN_COLOR_INDEX : Math.round(value * 1000), true)
    }

    return buffer
  }

  /**
   * The index of the star with a catalogue number (its HR number in the shipped catalogue), or -1.
   *
   * @example
   * ```ts
   * import type { StarCatalogue } from '@earthkit/stars'
   *
   * declare const catalogue: StarCatalogue
   *
   * const vega = catalogue.findNumber(7001) // HR 7001
   * ```
   */
  findNumber(number: number): number {
    if (this.byNumber === null) {
      this.byNumber = new Map()
      for (let index = 0; index < this.count; index++) {
        if (this.catalogueNumbers[index]! !== 0) this.byNumber.set(this.catalogueNumbers[index]!, index)
      }
    }

    return this.byNumber.get(number) ?? -1
  }

  /**
   * A star's direction in the ICRS at a Julian epoch, its proper motion applied (to first order: within a milliarcsecond
   * for a century but for the fastest few stars). Writes into `target`.
   *
   * @example
   * ```ts
   * import { getJulianEpoch, type StarCatalogue } from '@earthkit/stars'
   * import type { Vector3 } from 'three'
   *
   * declare const catalogue: StarCatalogue
   *
   * const arcturus = catalogue.getDirection(catalogue.findNumber(5340), getJulianEpoch(new Date()), new Vector3())
   * ```
   *
   * @hot
   */
  getDirection(index: number, epoch: number, target: Vector3): Vector3 {
    const directions = this.directions
    const x = directions[index * 3]!
    const y = directions[index * 3 + 1]!
    const z = directions[index * 3 + 2]!
    const years = epoch - this.epoch
    const eastward = this.properMotions[index * 2]! * MILLIARCSECONDS_TO_RADIANS * years
    const northward = this.properMotions[index * 2 + 1]! * MILLIARCSECONDS_TO_RADIANS * years
    const horizontal = Math.sqrt(x * x + y * y)

    // East (−sin α, cos α, 0) and north (−sin δ cos α, −sin δ sin α, cos δ); at a pole, any frame will do.
    if (horizontal < 1e-9) return target.set(x + eastward, y + northward, z).normalize()

    const cosineAscension = x / horizontal
    const sineAscension = y / horizontal

    return target
      .set(
        x - eastward * sineAscension - northward * z * cosineAscension,
        y + eastward * cosineAscension - northward * z * sineAscension,
        z + northward * horizontal,
      )
      .normalize()
  }
}

const gzipMagic = (bytes: Uint8Array): boolean => bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b

/** Options of `loadStarCatalogue`. */
export interface LoadStarCatalogueOptions {
  /** Cancels the download. */
  signal?: AbortSignal
}

/**
 * Downloads and reads a star catalogue: the one this package ships (`starCatalogueUrl`, about 170 kB) or one of the app's
 * own in the same format (`scripts/build-catalogue.mjs`), gzipped or not (a server that sends it with `Content-Encoding: gzip` works too).
 *
 * @example
 * ```ts
 * import { loadStarCatalogue, starCatalogueUrl } from '@earthkit/stars'
 *
 * const catalogue = await loadStarCatalogue(starCatalogueUrl)
 * ```
 */
export const loadStarCatalogue = async (url: string | URL, { signal }: LoadStarCatalogueOptions = {}): Promise<StarCatalogue> => {
  const response = await fetch(url, { signal })

  if (!response.ok) throw new Error(`loadStarCatalogue: ${String(url)} answered ${response.status}. Check that the app serves the file at that URL.`)

  const bytes = new Uint8Array(await response.arrayBuffer())

  if (!gzipMagic(bytes)) return StarCatalogue.parse(bytes.buffer)

  const inflated = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()

  return StarCatalogue.parse(inflated)
}

/**
 * The URL of the star catalogue this package ships, `stars.bin.gz` at the package's root (about 170 kB): the 9 096 stars of
 * the Yale Bright Star Catalogue, 5th edition (Hoffleit & Warren 1991), every star to visual magnitude 6.5, at J2000.0.
 * The app's bundler resolves it (see the `show-stars` skill).
 *
 * @example
 * ```ts
 * import { loadStarCatalogue, starCatalogueUrl } from '@earthkit/stars'
 *
 * const catalogue = await loadStarCatalogue(starCatalogueUrl)
 * ```
 */
export const starCatalogueUrl: URL = new URL('../stars.bin.gz', import.meta.url)
