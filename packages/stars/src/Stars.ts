import type { Atmosphere } from '@earthkit/globe'
import { SUN_APPARENT_MAGNITUDE, type StarField, type StarFieldInputs } from '@earthkit/globe/atmosphere'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { DataTexture, FloatType, Matrix3, RGBAFormat, RGFormat, Vector3 } from 'three'
import { abs, atan, Break, clamp, exp, float, floor, Fn, If, int, ivec2, Loop, min, select, textureLoad, uniform, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { getCelestialToTerrestrialMatrix, getEarthVelocity, getJulianEpoch } from './astrometry.js'
import type { StarCatalogue } from './StarCatalogue.js'
import { writeStarColor } from './starColor.js'
import { buildStarGrid, type StarGrid } from './starGrid.js'

/** Cells along each face of the lookup cube: 0.7° cells, under 0.1 star each for the Bright Star Catalogue's 9 096. */
const CELLS_PER_FACE = 128
/** How far beyond its cell a star's image may reach: under half a cell, which `buildStarGrid` needs. */
const MARGIN_RADIANS = (0.2 * Math.PI) / 180
/** A star's image, a Gaussian this many pixels wide (standard deviation): about a pixel, so it neither vanishes nor blurs. */
const STAR_WIDTH_PIXELS = 0.6
/** The widest image, radians: three widths inside the margin. Past about 0.1° per pixel (a wide view on a phone) stars get sharper than a pixel. */
const LARGEST_STAR_WIDTH_RADIANS = MARGIN_RADIANS / 3
/** The most stars one pixel adds up, a bound for the shader's loop (the densest cells hold a few dozen). */
const LARGEST_CELL_RECORDS = 64
/** Texels per record in the records' texture. */
const TEXELS_PER_RECORD = 3
/** Texels across the records' texture: a multiple of three, so a record's texels share a row. */
const RECORD_TEXTURE_WIDTH = 2046
/** Milliarcseconds to radians. */
const MILLIARCSECONDS_TO_RADIANS = Math.PI / (180 * 3600 * 1000)

/** A magnitude fainter than any catalogue's stars: `faintestMagnitude`'s default draws them all. */
export const ALL_STARS_MAGNITUDE = 100

/** Options of `Stars`. */
export interface StarsOptions {
  /** The stars to draw (`loadStarCatalogue(url)` for a file the app serves, or `StarCatalogue.fromStars`). Read once. */
  catalogue: StarCatalogue
  /** The faintest star drawn, V magnitude: 6.5 is the naked eye's limit at a dark site. Changeable at run time. Default: every star of the catalogue. */
  faintestMagnitude?: number
  /** UT1 − UTC, seconds, from IERS Bulletin A: up to 0.9 s, which turns the sky by up to 13.5″. Changeable at run time. Default: 0. */
  ut1MinusUtcSeconds?: number
  /** The plugin's name, unique on an earth. Default: '@earthkit/stars'. */
  name?: string
}

const velocityScratch = /*#__PURE__*/ new Vector3()

/**
 * The stars of a catalogue in the atmosphere's night sky, in place of its procedural ones: each at its apparent place of
 * date (proper motion, precession, nutation, the Earth's rotation and annual aberration: within 0.1″ of ERFA with
 * `ut1MinusUtcSeconds`, the real sky to about 1″), lifted by the air's refraction, at its V magnitude in its colour from B − V, dimmed by the air
 * and faded out by day. Install it as a plugin on an earth with an atmosphere; `<AtmosphereStars>` (or
 * `atmosphere.starIntensity`) sets how bright the stars are drawn. Costs a cell lookup and a few stars per sky pixel, at night only.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { loadStarCatalogue, Stars } from '@earthkit/stars'
 *
 * declare const earth: Earth
 *
 * const stars = new Stars({ catalogue: await loadStarCatalogue('/stars.bin.gz'), faintestMagnitude: 6.5 })
 *
 * earth.addPlugin(stars)
 * ```
 */
export class Stars implements EarthPlugin, StarField {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly catalogue: StarCatalogue
  /** The faintest star drawn, V magnitude (see `StarsOptions.faintestMagnitude`). A uniform. */
  readonly faintestMagnitude: UniformNode<'float', number>
  /** UT1 − UTC, seconds (see `StarsOptions.ut1MinusUtcSeconds`). */
  ut1MinusUtcSeconds: number
  /** The rotation from the celestial frame (GCRS) to ECEF at the last `update`. */
  readonly celestialToTerrestrial = new Matrix3()
  /** The Earth's velocity, GCRS axes, over the speed of light, at the last `update`. */
  readonly earthVelocity = new Vector3()
  /** The Julian epoch of the last `update`. */
  epoch = 2000
  /** Years from the catalogue's epoch to the last `update`'s, for the proper motions in the shader. */
  protected readonly years: UniformNode<'float', number> = uniform(0)
  /** The other way, for the shader: ECEF to GCRS. */
  protected readonly terrestrialToCelestial: UniformNode<'mat3', Matrix3> = uniform(new Matrix3())
  protected readonly velocity: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly grid: StarGrid
  /** Per cell: its first record and how many. */
  protected readonly cellTexture: DataTexture
  /** Per record, three texels: (direction at the catalogue's epoch, magnitude), (proper motion, radians a year, share of sunlight) and (colour relative to the sun). */
  protected readonly recordTexture: DataTexture
  /** The date and UT1 − UTC of the last `update`, to skip a frame on the same date. */
  protected updatedTime = Number.NaN
  protected updatedUt1MinusUtcSeconds = Number.NaN
  /** The fastest star's proper motion, radians a year: past the margin's worth of years, it slips out of its cells. */
  protected readonly fastestMotionRadiansPerYear: number
  protected driftWarned = false
  /** The atmosphere whose stars these are, while installed. */
  protected atmosphere: Atmosphere | null = null

  constructor({ catalogue, faintestMagnitude = ALL_STARS_MAGNITUDE, ut1MinusUtcSeconds = 0, name = '@earthkit/stars' }: StarsOptions) {
    this.name = name
    this.catalogue = catalogue
    this.faintestMagnitude = uniform(faintestMagnitude)
    this.ut1MinusUtcSeconds = ut1MinusUtcSeconds
    // Brightest first in every cell, so the shader stops at the first star too faint.
    const brightestFirst = new Uint32Array(catalogue.count)

    for (let star = 0; star < catalogue.count; star++) brightestFirst[star] = star

    brightestFirst.sort((left, right) => catalogue.magnitudes[left]! - catalogue.magnitudes[right]!)
    this.grid = buildStarGrid(catalogue.directions, CELLS_PER_FACE, MARGIN_RADIANS, brightestFirst)
    if (this.grid.largestCount > LARGEST_CELL_RECORDS) {
      console.warn(
        `${this.name}: a cell of the sky holds ${this.grid.largestCount} stars and only the brightest ${LARGEST_CELL_RECORDS} are drawn; pass a catalogue without its faintest stars.`,
      )
    }

    this.cellTexture = this.createCellTexture()
    this.recordTexture = this.createRecordTexture()
    this.fastestMotionRadiansPerYear = getFastestMotion(catalogue)
  }

  install(context: PluginContext): void {
    context.onUpdate(({ earth }) => {
      this.update(earth.date)
      this.follow(earth.atmosphere)
    })
    context.onDispose(() => {
      this.follow(null)
    })
  }

  uninstall(): void {
    this.follow(null)
  }

  /** What `earth.inspect().plugins` shows. */
  inspect(): unknown {
    return {
      stars: this.catalogue.count,
      records: this.grid.records.length,
      largestCell: this.grid.largestCount,
      faintestMagnitude: this.faintestMagnitude.value,
    }
  }

  /**
   * Turns the sky to a date: the Earth's orientation and velocity, and the stars' proper motions. The plugin calls it every
   * frame with `earth.date`. Cheap, and nothing on a frame whose date has not moved.
   *
   * @hot
   */
  update(date: Date): void {
    const time = date.getTime()

    if (time === this.updatedTime && this.ut1MinusUtcSeconds === this.updatedUt1MinusUtcSeconds) return

    this.updatedTime = time
    this.updatedUt1MinusUtcSeconds = this.ut1MinusUtcSeconds
    getCelestialToTerrestrialMatrix(date, this.celestialToTerrestrial, this)
    this.terrestrialToCelestial.value.copy(this.celestialToTerrestrial).transpose()
    this.velocity.value.copy(getEarthVelocity(date, velocityScratch))
    this.earthVelocity.copy(this.velocity.value)
    this.epoch = getJulianEpoch(date)
    this.years.value = this.epoch - this.catalogue.epoch
    if (!this.driftWarned && Math.abs(this.years.value) * this.fastestMotionRadiansPerYear > MARGIN_RADIANS) this.warnDrift()
  }

  /** Warns once that the date is too far from the catalogue's epoch for its fastest stars. */
  protected warnDrift(): void {
    this.driftWarned = true
    console.warn(
      `${this.name}: ${this.epoch.toFixed(0)} is too far from the catalogue's epoch (${this.catalogue.epoch}) and its fastest stars slip out of the sky's lookup cells; make a catalogue at an epoch nearer the date.`,
    )
  }

  /**
   * A star's apparent direction at the last `update`, ECEF, as the sky draws it before the air's refraction: for a label
   * or a marker at the star. Writes into `target`.
   *
   * @hot
   */
  getApparentDirection(index: number, target: Vector3): Vector3 {
    const direction = this.catalogue.getDirection(index, this.epoch, target)
    const velocity = this.earthVelocity
    const along = direction.dot(velocity)

    return direction
      .set(direction.x + velocity.x - along * direction.x, direction.y + velocity.y - along * direction.y, direction.z + velocity.z - along * direction.z)
      .normalize()
      .applyMatrix3(this.celestialToTerrestrial)
  }

  /** The stars' radiance along a view ray, as a share of sunlight per steradian (see `StarField`). */
  getRadiance({ direction, pixelAngleRadians }: StarFieldInputs): Node<'vec3'> {
    return Fn(() => {
      const seen = this.terrestrialToCelestial.mul(direction).toConst()
      // Undo the aberration (to first order) to look the ray up among the catalogue's places.
      const velocity = this.velocity
      const place = seen
        .sub(velocity)
        .add(seen.mul(seen.dot(velocity)))
        .normalize()
        .toConst()
      const cell = this.cellOf(place)
      const range = textureLoad(this.cellTexture, ivec2(cell.x, cell.y), 0).toConst()
      const width = clamp(pixelAngleRadians.mul(STAR_WIDTH_PIXELS), 1e-9, LARGEST_STAR_WIDTH_RADIANS).toConst()
      const spread = width.mul(width).mul(-2).toConst()
      const normalization = float(1)
        .div(width.mul(width).mul(2 * Math.PI))
        .toConst()
      const radiance = vec3(0).toVar()
      const first = int(range.x).toConst()

      Loop({ start: int(0), end: int(min(range.y, LARGEST_CELL_RECORDS)), type: 'int', condition: '<' }, ({ i }) => {
        const texel = first.add(i).mul(TEXELS_PER_RECORD).toConst()
        const x = texel.mod(RECORD_TEXTURE_WIDTH).toConst()
        const y = texel.div(RECORD_TEXTURE_WIDTH).toConst()
        const position = textureLoad(this.recordTexture, ivec2(x, y), 0).toConst()

        // A cell's stars come brightest first: the rest are fainter still.
        If(position.w.greaterThan(this.faintestMagnitude), () => {
          Break()
        })

        const motion = textureLoad(this.recordTexture, ivec2(x.add(1), y), 0).toConst()
        const color = textureLoad(this.recordTexture, ivec2(x.add(2), y), 0)
        const star = position.xyz.add(motion.xyz.mul(this.years)).normalize()
        // The angle from the cross product's length: precise at the tiny angles involved.
        const angle = place.cross(star).length()

        radiance.addAssign(color.rgb.mul(motion.w.mul(exp(angle.mul(angle).div(spread)).mul(normalization))))
      })

      return radiance
    })() as Node<'vec3'>
  }

  /** The texel of a unit direction's cell in `cellTexture`, as `getStarCell` finds it. */
  protected cellOf(direction: Node<'vec3'>): Node<'ivec2'> {
    const absolute = abs(direction).toConst()
    const onX = absolute.x.greaterThanEqual(absolute.y).and(absolute.x.greaterThanEqual(absolute.z)).toConst()
    const onY = onX.not().and(absolute.y.greaterThanEqual(absolute.z)).toConst()
    const face = select(
      onX,
      select(direction.x.greaterThanEqual(0), float(0), float(1)),
      select(onY, select(direction.y.greaterThanEqual(0), float(2), float(3)), select(direction.z.greaterThanEqual(0), float(4), float(5))),
    )
    const major = select(onX, absolute.x, select(onY, absolute.y, absolute.z)).toConst()
    const across = select(onX, direction.y, direction.x)
    const down = select(onX.or(onY), direction.z, direction.y)
    const toCell = (tangent: Node<'float'>): Node<'float'> =>
      clamp(
        floor(
          atan(tangent.div(major))
            .mul(2 / Math.PI)
            .add(0.5)
            .mul(CELLS_PER_FACE),
        ),
        0,
        CELLS_PER_FACE - 1,
      )

    return ivec2(int(toCell(across)), int(face.mul(CELLS_PER_FACE).add(toCell(down))))
  }

  /** Sets these stars on `atmosphere`'s sky, and takes them off the one before. */
  protected follow(atmosphere: Atmosphere | null): void {
    if (atmosphere === this.atmosphere) return

    const previous = this.atmosphere?.context.nightSky

    if (previous?.starField === this) previous.starField = null

    this.atmosphere = atmosphere
    if (atmosphere === null) return

    const nightSky = atmosphere.context.nightSky

    if (nightSky.starField !== null && nightSky.starField !== this) {
      console.warn(`${this.name}: the atmosphere already draws another star field; these stars replace it. Install one star plugin per earth.`)
    }

    nightSky.starField = this
  }

  protected createCellTexture(): DataTexture {
    const { starts, counts } = this.grid
    const data = new Float32Array(starts.length * 2)

    for (let cell = 0; cell < starts.length; cell++) {
      data[cell * 2] = starts[cell]!
      data[cell * 2 + 1] = counts[cell]!
    }

    // Faces stacked: cell (face, row, column) is texel (column, face × n + row).
    const texture = new DataTexture(data, CELLS_PER_FACE, 6 * CELLS_PER_FACE, RGFormat, FloatType)

    texture.needsUpdate = true

    return texture
  }

  /** The records, written once: proper motion is applied in the shader, so a new date uploads nothing. */
  protected createRecordTexture(): DataTexture {
    const { catalogue, grid } = this
    const records = grid.records
    const rows = Math.max(Math.ceil((records.length * TEXELS_PER_RECORD) / RECORD_TEXTURE_WIDTH), 1)
    const data = new Float32Array(RECORD_TEXTURE_WIDTH * rows * 4)
    // Once per star, not per record: a star sits in two or three cells.
    const colors = new Float32Array(catalogue.count * 3)

    for (let star = 0; star < catalogue.count; star++) writeStarColor(catalogue.colorIndices[star]!, colors, star * 3)

    for (let record = 0; record < records.length; record++) {
      const star = records[record]!
      const offset = record * TEXELS_PER_RECORD * 4
      const magnitude = catalogue.magnitudes[star]!

      data[offset] = catalogue.directions[star * 3]!
      data[offset + 1] = catalogue.directions[star * 3 + 1]!
      data[offset + 2] = catalogue.directions[star * 3 + 2]!
      data[offset + 3] = magnitude
      writeProperMotion(catalogue, star, data, offset + 4)
      data[offset + 7] = 10 ** (-0.4 * (magnitude - SUN_APPARENT_MAGNITUDE))
      data[offset + 8] = colors[star * 3]!
      data[offset + 9] = colors[star * 3 + 1]!
      data[offset + 10] = colors[star * 3 + 2]!
    }

    const texture = new DataTexture(data, RECORD_TEXTURE_WIDTH, rows, RGBAFormat, FloatType)

    texture.needsUpdate = true

    return texture
  }

  /** Frees the textures. The plugin can't be installed again after. */
  dispose(): void {
    this.follow(null)
    this.cellTexture.dispose()
    this.recordTexture.dispose()
  }
}

/** The largest proper motion of a catalogue's stars, radians a year. */
const getFastestMotion = (catalogue: StarCatalogue): number => {
  let fastest = 0

  for (let star = 0; star < catalogue.count; star++) {
    const eastward = catalogue.properMotions[star * 2]!
    const northward = catalogue.properMotions[star * 2 + 1]!

    fastest = Math.max(fastest, Math.sqrt(eastward * eastward + northward * northward))
  }

  return fastest * MILLIARCSECONDS_TO_RADIANS
}

/** A star's proper motion as a vector of radians a year, as `StarCatalogue.getDirection` moves it (east and north at its place). */
const writeProperMotion = (catalogue: StarCatalogue, star: number, target: Float32Array, offset: number): void => {
  const x = catalogue.directions[star * 3]!
  const y = catalogue.directions[star * 3 + 1]!
  const z = catalogue.directions[star * 3 + 2]!
  const eastward = catalogue.properMotions[star * 2]! * MILLIARCSECONDS_TO_RADIANS
  const northward = catalogue.properMotions[star * 2 + 1]! * MILLIARCSECONDS_TO_RADIANS
  const horizontal = Math.sqrt(x * x + y * y)

  if (horizontal < 1e-9) {
    target[offset] = eastward
    target[offset + 1] = northward
    target[offset + 2] = 0

    return
  }

  const cosineAscension = x / horizontal
  const sineAscension = y / horizontal

  target[offset] = -eastward * sineAscension - northward * z * cosineAscension
  target[offset + 1] = eastward * cosineAscension - northward * z * sineAscension
  target[offset + 2] = northward * horizontal
}
