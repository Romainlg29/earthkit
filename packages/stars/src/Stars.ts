import type { Atmosphere, Earth } from '@earthkit/globe'
import { SUN_APPARENT_MAGNITUDE, type StarField, type StarFieldInputs } from '@earthkit/globe/atmosphere'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { DataTexture, FloatType, Matrix3, RGBAFormat, RGFormat, Vector3 } from 'three'
import { abs, atan, clamp, exp, float, floor, Fn, If, int, ivec2, Loop, min, select, textureLoad, uniform, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { getCelestialToTerrestrialMatrix, getEarthVelocity, getJulianEpoch } from './astrometry.js'
import type { StarCatalogue } from './StarCatalogue.js'
import { writeStarColor } from './starColor.js'
import { buildStarGrid, type StarGrid } from './starGrid.js'

/** Cells along each face of the lookup cube: 0.7° cells, under 0.1 star each for the shipped 9 096. */
const CELLS_PER_FACE = 128
/** How far beyond its cell a star's image may reach: under half a cell, which `buildStarGrid` needs. */
const MARGIN_RADIANS = (0.2 * Math.PI) / 180
/** A star's image, a Gaussian this many pixels wide (standard deviation): about a pixel, so it neither vanishes nor blurs. */
const STAR_WIDTH_PIXELS = 0.6
/** The widest image, radians: three widths inside the margin. Past about 0.1° per pixel (a wide view on a phone) stars get sharper than a pixel. */
const LARGEST_STAR_WIDTH_RADIANS = MARGIN_RADIANS / 3
/** The most stars one pixel adds up, a bound for the shader's loop (the densest cells hold a few dozen). */
const LARGEST_CELL_RECORDS = 64
/** Texels across the records' texture: two per record. */
const RECORD_TEXTURE_WIDTH = 2048
/** How far the date may move, in years, before the proper motions are applied again (Barnard's star moves 10″ a year). */
const PROPER_MOTION_REFRESH_YEARS = 0.01

/** A magnitude fainter than any catalogue's stars: `faintestMagnitude`'s default draws them all. */
export const ALL_STARS_MAGNITUDE = 100

/** Options of `Stars`. */
export interface StarsOptions {
  /** The stars to draw (`loadStarCatalogue(starCatalogueUrl)` for the shipped Bright Star Catalogue). Read once. */
  catalogue: StarCatalogue
  /** The faintest star drawn, V magnitude: 6.5 is the naked eye's limit at a dark site. Changeable at run time. Default: every star of the catalogue. */
  faintestMagnitude?: number
  /** UT1 − UTC, seconds, from IERS Bulletin A: up to 0.9 s, which turns the sky by up to 13.5″. Changeable at run time. Default: 0. */
  ut1MinusUtcSeconds?: number
  /** The plugin's name, unique on an earth. Default: '@earthkit/stars'. */
  name?: string
}

const velocityScratch = /*#__PURE__*/ new Vector3()
const directionScratch = /*#__PURE__*/ new Vector3()

/**
 * The stars of a catalogue in the atmosphere's night sky, in place of its procedural ones: each at its apparent place of
 * date (proper motion, precession, nutation, the Earth's rotation and annual aberration, to about 0.05″ with
 * `ut1MinusUtcSeconds`), lifted by the air's refraction, at its V magnitude in its colour from B − V, dimmed by the air
 * and faded out by day. Install it as a plugin on an earth with an atmosphere; `<AtmosphereStars>` (or
 * `atmosphere.starIntensity`) sets how bright the stars are drawn. Costs a cell lookup and a few stars per sky pixel, at night only.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { loadStarCatalogue, starCatalogueUrl, Stars } from '@earthkit/stars'
 *
 * declare const earth: Earth
 *
 * const stars = new Stars({ catalogue: await loadStarCatalogue(starCatalogueUrl), faintestMagnitude: 6.5 })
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
  /** The other way, for the shader: ECEF to GCRS. */
  protected readonly terrestrialToCelestial: UniformNode<'mat3', Matrix3> = uniform(new Matrix3())
  protected readonly velocity: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly grid: StarGrid
  /** Per cell: its first record and how many. */
  protected readonly cellTexture: DataTexture
  /** Per record, two texels: (direction, share of sunlight) and (colour relative to the sun, magnitude). */
  protected readonly recordTexture: DataTexture
  /** The epoch the records' directions are for. */
  protected recordEpoch = Number.NaN
  protected earth: Earth | null = null
  /** The atmosphere whose stars these are, while installed. */
  protected atmosphere: Atmosphere | null = null

  constructor({ catalogue, faintestMagnitude = ALL_STARS_MAGNITUDE, ut1MinusUtcSeconds = 0, name = '@earthkit/stars' }: StarsOptions) {
    this.name = name
    this.catalogue = catalogue
    this.faintestMagnitude = uniform(faintestMagnitude)
    this.ut1MinusUtcSeconds = ut1MinusUtcSeconds
    this.grid = buildStarGrid(catalogue.directions, CELLS_PER_FACE, MARGIN_RADIANS)
    this.cellTexture = this.createCellTexture()
    this.recordTexture = this.createRecordTexture()
    this.writeRecords(catalogue.epoch)
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    context.onUpdate(({ earth }) => {
      this.update(earth.date)
      this.follow(earth.atmosphere)
    })
    context.onDispose(() => {
      this.follow(null)
      this.earth = null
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
   * Turns the sky to a date: the Earth's orientation and velocity, and the stars' proper motions once the date has moved
   * by a few days. The plugin calls it every frame with `earth.date`. Cheap.
   *
   * @hot
   */
  update(date: Date): void {
    getCelestialToTerrestrialMatrix(date, this.celestialToTerrestrial, this)
    this.terrestrialToCelestial.value.copy(this.celestialToTerrestrial).transpose()
    this.velocity.value.copy(getEarthVelocity(date, velocityScratch))
    this.earthVelocity.copy(this.velocity.value)
    this.epoch = getJulianEpoch(date)
    if (!(Math.abs(this.epoch - this.recordEpoch) < PROPER_MOTION_REFRESH_YEARS)) this.writeRecords(this.epoch)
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
        const texel = first.add(i).mul(2).toConst()
        const x = texel.mod(RECORD_TEXTURE_WIDTH)
        const y = texel.div(RECORD_TEXTURE_WIDTH)
        const position = textureLoad(this.recordTexture, ivec2(x, y), 0)
        const light = textureLoad(this.recordTexture, ivec2(x.add(1), y), 0)
        // The angle from the cross product's length: precise at the tiny angles involved.
        const angle = place.cross(position.xyz).length()

        If(light.w.lessThanEqual(this.faintestMagnitude), () => {
          radiance.addAssign(light.rgb.mul(position.w.mul(exp(angle.mul(angle).div(spread)).mul(normalization))))
        })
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

  protected createRecordTexture(): DataTexture {
    const rows = Math.max(Math.ceil((this.grid.records.length * 2) / RECORD_TEXTURE_WIDTH), 1)
    const texture = new DataTexture(new Float32Array(RECORD_TEXTURE_WIDTH * rows * 4), RECORD_TEXTURE_WIDTH, rows, RGBAFormat, FloatType)

    texture.needsUpdate = true

    return texture
  }

  /** Fills the records for a Julian epoch: each star's direction moved by its proper motion, its light and colour. */
  protected writeRecords(epoch: number): void {
    const { catalogue, grid } = this
    const data = this.recordTexture.image.data as Float32Array
    const records = grid.records

    for (let record = 0; record < records.length; record++) {
      const star = records[record]!
      const offset = record * 8
      const direction = catalogue.getDirection(star, epoch, directionScratch)

      data[offset] = direction.x
      data[offset + 1] = direction.y
      data[offset + 2] = direction.z
      data[offset + 3] = 10 ** (-0.4 * (catalogue.magnitudes[star]! - SUN_APPARENT_MAGNITUDE))
      writeStarColor(catalogue.colorIndices[star]!, data, offset + 4)
      data[offset + 7] = catalogue.magnitudes[star]!
    }

    this.recordEpoch = epoch
    this.recordTexture.needsUpdate = true
  }

  /** Frees the textures. The plugin can't be installed again after. */
  dispose(): void {
    this.follow(null)
    this.cellTexture.dispose()
    this.recordTexture.dispose()
  }
}
