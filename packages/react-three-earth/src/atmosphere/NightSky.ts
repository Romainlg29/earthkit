import { Matrix3, RepeatWrapping, Vector3, type Texture } from 'three'
import {
  abs,
  asin,
  atan,
  clamp,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  log,
  max,
  min,
  mix,
  pow,
  select,
  sign,
  smoothstep,
  sqrt,
  tan,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { getGreenwichMeanSiderealTime, getMoonPositionECEF, MOON_RADIUS_KILOMETERS } from './ephemeris.js'

/**
 * The Moon's albedo in the Lommel-Seeliger law (radiance = irradiance × albedo × cos i / (cos i + cos e)), set so that
 * the full moon has the radiance of its geometric albedo, 0.12: a flat disk without limb darkening, as the real one.
 */
export const MOON_LOMMEL_SEELIGER_ALBEDO = (2 * 0.12) / Math.PI

/** The Moon's geometric albedo: the full moon's light is the sun's times this times (Moon radius / distance)². */
const MOON_GEOMETRIC_ALBEDO = 0.12
/**
 * How much brighter moonlight is drawn than its physical light (about 2.5 millionths of sunlight at full moon) once the
 * sun is well below the horizon, as an eye adapted to the dark sees it: the full moon then lights the ground at about 1%
 * of daylight, dim and clear at a daylight exposure. By day the eye is adapted to the light and the gain is 1.
 */
const MOONLIGHT_DARK_ADAPTATION_GAIN = 4e3
/** The sun's elevation below which the eye is fully adapted to the dark (from 0° at the horizon). */
const FULL_DARK_ADAPTATION_SUN_ELEVATION_RADIANS = (12 * Math.PI) / 180

/**
 * Below this share of sunlight (`NightSky.moonlight`) the moonlight is left out, and its lookups skipped: by day, and in
 * the light of dusk until the sun is about 6° below the horizon. It fades in over the next ×4 so that it never pops on.
 */
export const MOONLIGHT_MINIMUM_SHARE = 1e-4

/** Grid cells along each face of the cube the procedural stars are scattered over. */
const STAR_GRID_CELLS = 256
/** The angle a cell spans (a face spans 90°). */
const STAR_CELL_ANGLE_RADIANS = Math.PI / 2 / STAR_GRID_CELLS
/** Share of the cells that hold a star: about 9 400 stars over the sky, the naked eye's count. */
const STAR_DENSITY = 0.024
/** Magnitude of the faintest star drawn, and of the brightest (the count grows by about ×4 per magnitude). */
const FAINTEST_STAR_MAGNITUDE = 6.5
const BRIGHTEST_STAR_MAGNITUDE = -1.5

/** The sun's apparent V magnitude: a star's light is the sun's times 10^(-0.4 (m - this)). */
export const SUN_APPARENT_MAGNITUDE = -26.74
/**
 * How much brighter the stars are drawn than their physical light, so that they show at a daylight exposure (about
 * 10): the gain of an eye adapted to the dark, about four orders of magnitude.
 */
const STAR_DARK_ADAPTATION_GAIN = 4e4
/** Width of a star's image, in pixels (standard deviation of a Gaussian). */
const STAR_WIDTH_PIXELS = 0.6

/**
 * The airglow's surface brightness at the zenith seen from the ground, V magnitudes per square arcsecond: the night sky's
 * own light (oxygen at 557.7 nm, sodium, hydroxyl), the bulk of a moonless dark site's 21.9 to 22 (Leinert et al. 1998,
 * Benn & Ellison 1998). It varies by about ±0.5 with the solar cycle and through the night.
 */
const AIRGLOW_ZENITH_MAGNITUDE_PER_SQUARE_ARCSECOND = 22.3
/** Square arcseconds in a steradian. */
const SQUARE_ARCSECONDS_PER_STERADIAN = (180 / Math.PI) ** 2 * 3600 ** 2
/**
 * The airglow's zenith radiance as a share of the sun's irradiance above the atmosphere (per steradian), drawn with the
 * stars' dark-adapted gain so the two keep their real ratio.
 */
const AIRGLOW_ZENITH_SHARE =
  10 ** (-0.4 * (AIRGLOW_ZENITH_MAGNITUDE_PER_SQUARE_ARCSECOND - SUN_APPARENT_MAGNITUDE)) * SQUARE_ARCSECONDS_PER_STERADIAN * STAR_DARK_ADAPTATION_GAIN
/** The extinction in V of one air mass at a dark site, magnitudes (Krisciunas & Schaefer 1991). */
const AIRGLOW_EXTINCTION_MAGNITUDES_PER_AIR_MASS = 0.172
/** Minus the sine of the sun's elevation (12° below the horizon) under which the airglow shows fully. */
const AIRGLOW_FULL_DARKNESS_SUN_ELEVATION_SINE = -Math.sin((12 * Math.PI) / 180)
/** The emitting layer, kilometres above the ground: centred at 95 km (the 557.7 nm green line), 10 km thick. */
const AIRGLOW_ALTITUDE_KILOMETERS = 95
const AIRGLOW_THICKNESS_KILOMETERS = 10
/**
 * The airglow's colour, linear sRGB of luminance 1: the 557.7 nm green line with sodium's yellow and hydroxyl's red, as
 * long exposures show it (to the dark-adapted eye it is grey, but the stars here keep their colours too).
 */
const AIRGLOW_COLOR = [0.8 / 0.9358, 1 / 0.9358, 0.7 / 0.9358] as const

/** Sky luminance (scaled units) below which stars show fully, and above which they are gone. */
const STARS_FULLY_VISIBLE_BELOW = 3e-4
const STARS_HIDDEN_ABOVE = 6e-3

/** What a `StarField` shades: one view ray of a background pixel. */
export interface StarFieldInputs {
  /** Unit direction the light comes from before the air bent it, ECEF axes. */
  direction: Node<'vec3'>
  /** The angle a pixel covers, radians: draw a star about a pixel wide so that it neither vanishes nor blurs. */
  pixelAngleRadians: Node<'float'>
}

/**
 * Stars of a plugin drawn in place of the procedural ones or the star map (`NightSky.starField`): `@earthkit/stars` draws a
 * catalogue. `getRadiance` returns the stars' radiance along a view ray as a share of the sun's irradiance above the
 * atmosphere per steradian, colour relative to the sun's (a star of magnitude m, its light spread over its image,
 * integrates to 10^(-0.4 (m - SUN_APPARENT_MAGNITUDE))). The sky then dims it by the air, fades it against a bright sky and
 * draws it as a dark-adapted eye sees it.
 *
 * @example
 * ```ts
 * import type { StarField, StarFieldInputs } from '@earthkit/globe/atmosphere'
 * import { exp, float, vec3 } from 'three/tsl'
 *
 * // One star of magnitude 0 at the celestial pole of the earth's frame, a pixel wide.
 * const poleStar: StarField = {
 *   getRadiance: ({ direction, pixelAngleRadians }: StarFieldInputs) => {
 *     const angle = direction.cross(vec3(0, 0, 1)).length()
 *     const width = pixelAngleRadians.mul(0.6)
 *     const profile = exp(angle.mul(angle).div(width.mul(width).mul(-2))).div(width.mul(width).mul(2 * Math.PI))
 *
 *     return vec3(float(2e-11).mul(profile))
 *   },
 * }
 * ```
 */
export interface StarField {
  getRadiance(inputs: StarFieldInputs): Node<'vec3'>
}

/**
 * Where the Moon is, from a plugin (`NightSky.moonEphemeris`): `@earthkit/moon` gives it to a few arcseconds, where the
 * built-in ephemeris is good to about 0.3°. The Moon's disk, its phase and its light on the ground all follow it.
 *
 * @example
 * ```ts
 * import type { MoonEphemeris } from '@earthkit/globe/atmosphere'
 * import { getMoonPositionECEF } from '@earthkit/globe/atmosphere'
 *
 * // The built-in ephemeris, as a plugin would wrap its own.
 * const ephemeris: MoonEphemeris = { getPositionECEF: (date, target) => getMoonPositionECEF(date, target) }
 * ```
 */
export interface MoonEphemeris {
  /** The Moon's centre relative to the Earth's, ECEF, kilometres, for a date. Writes into `target`. Called every frame. */
  getPositionECEF(date: Date, target: Vector3): Vector3
}

/** What a `MoonSurface` shades: one point of the Moon's disk. All directions are unit vectors, ECEF axes. */
export interface MoonSurfaceInputs {
  /** The surface's normal: from the Moon's centre to the point seen. */
  normal: Node<'vec3'>
  /** Towards the sun. */
  sunDirection: Node<'vec3'>
  /** From the point towards the camera. */
  viewDirection: Node<'vec3'>
  /** The angle of the Moon's sphere, seen from its centre, that a pixel covers: for a map's level of detail. */
  footprintRadians: Node<'float'>
}

/**
 * The Moon's disk from a plugin (`NightSky.moonSurface`) in place of the built-in uniform grey: `@earthkit/moon` adds the
 * surface's map, the libration and earthshine. `getReflectance` returns the radiance a point sends to the camera over the
 * sun's irradiance above the atmosphere; the built-in one is Lommel-Seeliger, `MOON_LOMMEL_SEELIGER_ALBEDO × cos i /
 * (cos i + cos e)`, so keep its mean albedo to keep the disk as bright as the moonlight.
 *
 * @example
 * ```ts
 * import { MOON_LOMMEL_SEELIGER_ALBEDO, type MoonSurface } from '@earthkit/globe/atmosphere'
 * import { max, vec3 } from 'three/tsl'
 *
 * // The built-in grey Moon, as a plugin would start its own.
 * const greyMoon: MoonSurface = {
 *   getReflectance: ({ normal, sunDirection, viewDirection }) => {
 *     const incidence = max(normal.dot(sunDirection), 0)
 *     const emergence = max(normal.dot(viewDirection), 1e-3)
 *
 *     return vec3(incidence.div(incidence.add(emergence)).mul(MOON_LOMMEL_SEELIGER_ALBEDO))
 *   },
 * }
 * ```
 */
export interface MoonSurface {
  getReflectance(inputs: MoonSurfaceInputs): Node<'vec3'>
}

/**
 * What `NightSky` draws behind the atmosphere at night.
 *
 * @example
 * ```ts
 * import { NightSky, type NightSkyOptions } from '@earthkit/globe/atmosphere'
 *
 * const options: NightSkyOptions = { starIntensity: 1.5, airglowIntensity: 0.5, moonlightIntensity: 1 }
 * const nightSky = new NightSky(options)
 * ```
 */
export interface NightSkyOptions {
  /**
   * Brightness of the stars: 1 draws them as a dark-adapted eye sees them, 0 hides them. Default: 1. Changeable at run
   * time through `NightSky.starIntensity`.
   */
  starIntensity?: number
  /**
   * An equirectangular map of the stars to draw instead of the procedural ones, in celestial coordinates as published
   * star maps are (NASA's Deep Star Maps, for one): right ascension along the width with 0h at the centre, increasing
   * to the left; declination along the height, +90° at the top. Linear colour, where 1 is a magnitude 0 star's light
   * spread over one texel at the equator, at `starIntensity` 1. Read once, when the shaders are built: pass it loaded
   * (with React, mount `<Atmosphere>` once it is). Its horizontal wrapping is set to repeat. Default: null (procedural
   * stars).
   */
  starMap?: Texture | null
  /**
   * Brightness of the airglow, the faint light the upper air gives off at night: 1 (the default) as a dark-adapted eye sees
   * it next to the stars, a dim floor that brightens towards the horizon and, from orbit, a thin band along the limb. 0
   * turns it off. Changeable at run time through `NightSky.airglowIntensity`.
   */
  airglowIntensity?: number
  /**
   * Brightness of the moonlight on the sky, the haze and the ground: 1 as a dark-adapted eye sees it, 0 turns it off (and
   * skips its cost). Default: 1. Changeable at run time through `NightSky.moonlightIntensity`.
   */
  moonlightIntensity?: number
}

/**
 * The Moon's light at the Earth as a share of the sun's (both at the top of the atmosphere), from its phase angle (between
 * the sun and the observer, seen from the Moon) and its distance: the Lommel-Seeliger law integrated over the disk, so 1 at
 * full moon and 0 at new moon. The real Moon is a little brighter near full (the opposition surge) and darker at quarters.
 *
 * @example
 * ```ts
 * import { getMoonlightShare } from '@earthkit/globe/atmosphere'
 *
 * const fullMoon = getMoonlightShare(0, 384_400) // the Moon's brightest, by its phase
 * const quarter = getMoonlightShare(Math.PI / 2, 384_400)
 * ```
 */
export const getMoonlightShare = (phaseAngleRadians: number, moonDistanceKilometers: number): number => {
  const half = Math.min(Math.max(phaseAngleRadians, 0), Math.PI) / 2
  // 1 - sin(α/2) tan(α/2) ln(cot(α/4)): its limits are 1 at α = 0 and 0 at α = π.
  const phase = half < 1e-6 ? 1 : half > Math.PI / 2 - 1e-6 ? 0 : 1 - Math.sin(half) * Math.tan(half) * Math.log(1 / Math.tan(half / 2))

  return MOON_GEOMETRIC_ALBEDO * (MOON_RADIUS_KILOMETERS / moonDistanceKilometers) ** 2 * Math.max(phase, 0)
}

/** The view ray `NightSky.getMoonRadiance` shades, ECEF. */
export interface MoonRay {
  /** The camera's ECEF position in kilometres. */
  cameraPositionKilometers: Node<'vec3'>
  /** Unit view direction, ECEF axes. */
  worldDirection: Node<'vec3'>
  /** Unit vector towards the sun, ECEF. */
  sunDirection: Node<'vec3'>
  /** The sun's irradiance above the atmosphere, in scaled luminance units. */
  sunIrradiance: Node<'vec3'>
  /** The angle a pixel covers, for a one-pixel soft edge. */
  pixelAngleRadians: Node<'float'>
}

/** The view ray `NightSky.getAirglowRadiance` shades, in the model's frame (`toAtmosphereFrame`). */
export interface AirglowRay {
  /** The camera, in the model's frame, in kilometres. */
  position: Node<'vec3'>
  /** Unit view direction, in the model's frame. */
  direction: Node<'vec3'>
  /** The planet's radius in the model. */
  bottomRadiusKilometers: number
  /** The sun's irradiance above the atmosphere, in scaled luminance units. */
  sunIrradiance: Node<'vec3'>
  /** Unit vector towards the sun, in the model's frame. */
  sunDirection: Node<'vec3'>
  /** The air's transmittance along the ray, to the top of the atmosphere. */
  transmittance: Node<'vec3'>
}

/**
 * The length of a ray inside the airglow's emitting shell, kilometres, on the CPU (`NightSky.getAirglowRadiance` takes
 * the same in shaders): 10 km straight up from the ground, about 60 km towards the horizon, and up to about 700 km
 * grazing the shell from orbit. The part behind the planet is left out.
 *
 * @param position The camera, kilometres from the planet's centre.
 * @param direction Unit view direction.
 * @param bottomRadiusKilometers The planet's radius.
 *
 * @example
 * ```ts
 * import { getAirglowPathKilometers } from '@earthkit/globe/atmosphere'
 *
 * import { Vector3 } from 'three'
 *
 * const camera = new Vector3(0, 0, 6371) // on the ground at the pole
 * const lookingUp = getAirglowPathKilometers(camera, new Vector3(0, 0, 1), 6371) // 10 km straight up
 * ```
 */
export const getAirglowPathKilometers = (position: Vector3, direction: Vector3, bottomRadiusKilometers: number): number => {
  const along = position.dot(direction)
  const squaredRadius = position.lengthSq()
  const closestSquaredDistance = squaredRadius - along * along
  const meets = (radius: number): boolean => closestSquaredDistance < radius * radius
  const chord = (radius: number): number => Math.sqrt(Math.max(radius * radius - closestSquaredDistance, 0))
  const exit = (radius: number): number => (meets(radius) ? Math.max(-along + chord(radius), 0) : 0)
  const entry = (radius: number): number => (meets(radius) ? Math.max(-along - chord(radius), 0) : 0)
  const bottom = bottomRadiusKilometers
  const end = meets(bottom) && along < 0 && squaredRadius > bottom * bottom ? entry(bottom) : 1e9
  const inner = bottom + AIRGLOW_ALTITUDE_KILOMETERS - AIRGLOW_THICKNESS_KILOMETERS / 2
  const outer = bottom + AIRGLOW_ALTITUDE_KILOMETERS + AIRGLOW_THICKNESS_KILOMETERS / 2
  const inOuter = Math.max(Math.min(exit(outer), end) - entry(outer), 0)
  const inInner = Math.max(Math.min(exit(inner), end) - Math.min(entry(inner), end), 0)

  return Math.max(inOuter - inInner, 0)
}

const toSunScratch = /*#__PURE__*/ new Vector3()
const observerScratch = /*#__PURE__*/ new Vector3()

/**
 * Stars and the Moon behind the atmosphere. The Moon is placed by a low-precision ephemeris (about 0.3°) or a plugin's
 * `moonEphemeris`, seen from the camera (so its parallax, up to 1°, is right), lit by the sun with its phase, at its physical brightness (Lommel-Seeliger
 * reflection, so the full moon is a flat disk): about half the daytime sky's at full moon, so it shows faintly by day and clearly at night. Stars are drawn far brighter than
 * their physical light, as a dark-adapted eye sees them, and fade out as the sky behind them brightens.
 *
 * Call `update` with the date (Atmosphere.update does).
 *
 * @example
 * ```ts
 * import { NightSky } from '@earthkit/globe/atmosphere'
 *
 * const nightSky = new NightSky({ starIntensity: 1, moonlightIntensity: 0.5 })
 * // The Moon's direction (and its phase) for a date; the atmosphere calls this every frame.
 * nightSky.update(new Date())
 * const moonDirection = nightSky.moonDirection.value
 * ```
 */
export class NightSky {
  /** The Moon's position relative to the Earth's centre, ECEF, in kilometres. */
  readonly moonPosition: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 384_400, 0))
  /** Rotation from ECEF to the inertial frame of date, where the stars are fixed. */
  readonly celestialRotation: UniformNode<'mat3', Matrix3> = uniform(new Matrix3())
  readonly starIntensity: UniformNode<'float', number>
  /** The airglow's brightness setting (see `NightSkyOptions.airglowIntensity`). */
  readonly airglowIntensity: UniformNode<'float', number>
  /** Unit vector from the Earth's centre towards the Moon, ECEF: the direction its light comes from. */
  readonly moonDirection: UniformNode<'vec3', Vector3> = uniform(new Vector3(0, 1, 0))
  /** The moonlight's brightness setting (see `NightSkyOptions.moonlightIntensity`). */
  readonly moonlightIntensity: UniformNode<'float', number>
  /**
   * Moonlight as a share of sunlight, as drawn: its physical share (phase and distance) times the eye's dark adaptation
   * and `moonlightIntensity`, refreshed before each render from `update` and `updateAdaptation`. Read-only.
   */
  readonly moonlight: UniformNode<'float', number> = uniform(0).onRenderUpdate(() => this.drawnMoonlightShare)
  /** The physical share (see `getMoonlightShare`), as of the last `update`. */
  protected moonlightShare = 0
  /** The eye's gain for the moonlight, as of the last `updateAdaptation`. */
  protected moonlightAdaptation = 1
  readonly starMap: Texture | null
  /** The plugin's stars drawn in place of the procedural ones or the star map, or null. Set through `starField`. */
  protected _starField: StarField | null = null
  /** The plugin's surface for the Moon's disk, or null. Set through `moonSurface`. */
  protected _moonSurface: MoonSurface | null = null
  protected _revision = 0
  /** Where the Moon is: a plugin's precise ephemeris (`@earthkit/moon`), or null for the built-in one (about 0.3°). Read by `update`. */
  moonEphemeris: MoonEphemeris | null = null
  /** Radiance of the star map's 1, from its texel size: follows the image, so that a map loaded later is scaled right. */
  protected readonly starMapScale: UniformNode<'float', number>

  constructor({ starIntensity = 1, starMap = null, moonlightIntensity = 1, airglowIntensity = 1 }: NightSkyOptions = {}) {
    this.starIntensity = uniform(starIntensity)
    this.airglowIntensity = uniform(airglowIntensity)
    this.moonlightIntensity = uniform(moonlightIntensity)
    this.starMap = starMap
    if (starMap !== null) {
      starMap.wrapS = RepeatWrapping
      starMap.needsUpdate = true
    }

    this.starMapScale = uniform(0).onRenderUpdate(() => {
      const image = this.starMap?.image as { width?: number; height?: number } | null | undefined

      const width = image?.width ?? 0
      const height = image?.height ?? 0

      if (!(width > 0 && height > 0)) return 0

      const texelSolidAngle = (2 * Math.PI * Math.PI) / (width * height)

      return (10 ** (0.4 * SUN_APPARENT_MAGNITUDE) * STAR_DARK_ADAPTATION_GAIN) / texelSolidAngle
    })
  }

  /**
   * Places the Moon and turns the stars for a date, with the sun's direction (ECEF) for the Moon's phase. Cheap.
   *
   * @hot
   */
  update(date: Date, sunDirection?: Vector3): void {
    const moon =
      this.moonEphemeris === null ? getMoonPositionECEF(date, this.moonPosition.value) : this.moonEphemeris.getPositionECEF(date, this.moonPosition.value)
    const distance = moon.length()

    this.moonDirection.value.copy(moon).divideScalar(distance)
    if (sunDirection !== undefined) {
      // The phase angle, seen from the Moon: between the sun (as far as parallel rays) and the Earth's centre.
      toSunScratch.copy(sunDirection)
      this.moonlightShare = getMoonlightShare(Math.acos(Math.min(Math.max(-toSunScratch.dot(this.moonDirection.value), -1), 1)), distance)
    }

    const angle = getGreenwichMeanSiderealTime(date)
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)

    // The inverse of rotateECIToECEF: a rotation by +GMST about the pole.
    this.celestialRotation.value.set(cosine, -sine, 0, sine, cosine, 0, 0, 0, 1)
  }

  /**
   * Stars from a plugin (`@earthkit/stars`) drawn in place of the procedural ones or `starMap`, or null for those. Read
   * when the shaders are built: a render pipeline builds them again when it changes (`Atmosphere.store`'s `nightSkyRevision`).
   */
  get starField(): StarField | null {
    return this._starField
  }

  set starField(value: StarField | null) {
    if (value === this._starField) return

    this._starField = value
    this.changed()
  }

  /**
   * A plugin's surface for the Moon's disk (`@earthkit/moon`: its map, libration and earthshine) in place of the built-in
   * uniform grey, or null. Read when the shaders are built, as `starField`.
   */
  get moonSurface(): MoonSurface | null {
    return this._moonSurface
  }

  set moonSurface(value: MoonSurface | null) {
    if (value === this._moonSurface) return

    this._moonSurface = value
    this.changed()
  }

  /** Called after `starField` or `moonSurface` changed: the atmosphere updates its store. */
  onChange: (() => void) | null = null

  /** Counts the changes of `starField` and `moonSurface`: the shaders read them when they are built, so a change builds them again. */
  get revision(): number {
    return this._revision
  }

  protected changed(): void {
    this._revision++
    this.onChange?.()
  }

  /** Moonlight as a share of sunlight, as drawn now: what `moonlight` takes before the next render. */
  get drawnMoonlightShare(): number {
    const share = this.moonlightShare * this.moonlightAdaptation * Math.max(this.moonlightIntensity.value, 0)
    const fade = Math.min(Math.max((share - MOONLIGHT_MINIMUM_SHARE) / (3 * MOONLIGHT_MINIMUM_SHARE), 0), 1)

    return share * fade * fade * (3 - 2 * fade)
  }

  /**
   * Adapts the eye to the observer's light: the moonlight's gain rises from 1 with the sun at the horizon to its full dark
   * adaptation with the sun 12° below. Cheap; Atmosphere.update calls it with the camera's position.
   *
   * @param observerPositionMeters ECEF position of the observer (the camera).
   * @param sunDirection Unit vector towards the sun, ECEF.
   * @hot
   */
  updateAdaptation(observerPositionMeters: Vector3, sunDirection: Vector3): void {
    const length = observerPositionMeters.length()
    const up = length > 0 ? observerScratch.copy(observerPositionMeters).divideScalar(length) : observerScratch.set(0, 0, 1)
    const sunElevationSine = up.dot(sunDirection)
    const darkness = Math.min(Math.max(-sunElevationSine / Math.sin(FULL_DARK_ADAPTATION_SUN_ELEVATION_RADIANS), 0), 1)
    const smooth = darkness * darkness * (3 - 2 * darkness)

    this.moonlightAdaptation = MOONLIGHT_DARK_ADAPTATION_GAIN ** smooth
  }

  /**
   * The Moon's radiance along a view ray (scaled luminance, before the atmosphere), 0 off its disk, and how much of the
   * pixel its disk covers (it hides the sun and the stars behind it).
   *
   * @param ray The camera and view ray (ECEF), the sun, and the pixel's angle (`MoonRay`).
   */
  getMoonRadiance(ray: MoonRay): { radiance: Node<'vec3'>; coverage: Node<'float'> } {
    const { cameraPositionKilometers, worldDirection, sunDirection, sunIrradiance, pixelAngleRadians } = ray
    const seen = Fn(() => {
      const moon = vec4(0).toVar()
      const toMoon = this.moonPosition.sub(cameraPositionKilometers).toConst()
      const distance = toMoon.length().toConst()
      const moonDirection = toMoon.div(distance).toConst()
      const angularRadiusSine = float(MOON_RADIUS_KILOMETERS).div(distance).toConst()
      // Angle from the disk's centre, from the cross product's length (precise at the tiny angles involved).
      const offAxis = worldDirection.cross(moonDirection).length().toConst()
      const along = worldDirection.dot(moonDirection).toConst()

      // The disk covers a few pixels of the sky: the rest skips its shading.
      If(along.greaterThan(0).and(offAxis.lessThan(angularRadiusSine.add(pixelAngleRadians))), () => {
        const angularRadius = asin(angularRadiusSine).toConst()
        const halfPixel = pixelAngleRadians.mul(0.5).toConst()
        const coverage = float(1).sub(smoothstep(angularRadius.sub(halfPixel), angularRadius.add(halfPixel), atan(offAxis, along)))
        // Where the ray meets the Moon's sphere, in units of its radius: the surface normal there, lit by the sun.
        const sine = clamp(offAxis.div(max(angularRadiusSine, 1e-9)), 0, 1).toConst()
        const towardsCamera = moonDirection.negate()
        const sideways = worldDirection.sub(moonDirection.mul(along)).toConst()
        const sidewaysUnit = sideways.div(max(sideways.length(), 1e-12))
        const normal = towardsCamera
          .mul(sqrt(float(1).sub(sine.mul(sine))))
          .add(sidewaysUnit.mul(sine))
          .toConst()
        const reflectance = this.getMoonReflectance({
          normal,
          sunDirection,
          viewDirection: towardsCamera,
          footprintRadians: pixelAngleRadians.div(max(angularRadiusSine, 1e-9)),
        })

        moon.assign(vec4(sunIrradiance.mul(reflectance), 1).mul(coverage))
      })

      return moon
    })() as unknown as Node<'vec4'>
    const moon = seen.toConst()

    return { radiance: moon.rgb, coverage: moon.a }
  }

  /** The plugin's surface, else Lommel-Seeliger with the Moon's mean albedo. */
  protected getMoonReflectance(inputs: MoonSurfaceInputs): Node<'vec3'> {
    if (this._moonSurface !== null) return this._moonSurface.getReflectance(inputs)

    const incidence = max(inputs.normal.dot(inputs.sunDirection), 0).toConst()
    const emergence = max(inputs.normal.dot(inputs.viewDirection), 1e-3)

    return vec3(incidence.div(incidence.add(emergence)).mul(MOON_LOMMEL_SEELIGER_ALBEDO))
  }

  /**
   * The stars' radiance along a view ray (scaled luminance, before the atmosphere), faded out against a bright sky.
   *
   * @param worldDirection Unit view direction, ECEF axes.
   * @param sunIrradiance The sun's irradiance above the atmosphere, in scaled luminance units.
   * @param skyLuminance The sky's luminance in front of the stars (scaled units).
   * @param pixelAngleRadians The angle a pixel covers: stars are drawn about a pixel wide.
   */
  getStarRadiance(worldDirection: Node<'vec3'>, sunIrradiance: Node<'vec3'>, skyLuminance: Node<'float'>, pixelAngleRadians: Node<'float'>): Node<'vec3'> {
    return Fn(() => {
      const radiance = vec3(0).toVar()
      const visibility = float(1)
        .sub(smoothstep(STARS_FULLY_VISIBLE_BELOW, STARS_HIDDEN_ABOVE, skyLuminance))
        .toConst()

      // The stars' hashes and transcendentals run only where they show: not by day, nor with the stars off. Nothing in
      // them takes a derivative or an implicit mip level, so they may sit in this per-pixel branch.
      If(visibility.greaterThan(0).and(this.starIntensity.greaterThan(0)), () => {
        const stars = this.drawStars(worldDirection, sunIrradiance, pixelAngleRadians)

        radiance.assign(stars.mul(visibility).mul(this.starIntensity))
      })

      return radiance
    })() as Node<'vec3'>
  }

  /** The stars before their fade: the plugin's field, else the star map, else the procedural ones. */
  protected drawStars(worldDirection: Node<'vec3'>, sunIrradiance: Node<'vec3'>, pixelAngleRadians: Node<'float'>): Node<'vec3'> {
    if (this._starField !== null) {
      return this._starField.getRadiance({ direction: worldDirection, pixelAngleRadians }).mul(sunIrradiance).mul(STAR_DARK_ADAPTATION_GAIN)
    }

    const celestial = this.celestialRotation.mul(worldDirection).toConst()

    return this.starMap === null ? this.proceduralStars(celestial, sunIrradiance, pixelAngleRadians) : this.mappedStars(celestial, sunIrradiance)
  }

  /**
   * The airglow's radiance along a view ray (scaled luminance, its extinction included): its zenith brightness times the
   * ray's length inside the emitting shell over the shell's thickness, so it brightens towards the horizon and glows as a
   * thin band along the limb from above. It fades out where the ray's lowest point is sunlit. Not drawn over geometry.
   * The model: docs/spike/SPIKE.md, "Airglow".
   *
   * @param ray The camera and view ray in the model's frame, the planet's radius, the sun and the air's transmittance (`AirglowRay`).
   */
  getAirglowRadiance(ray: AirglowRay): Node<'vec3'> {
    const { position, direction, bottomRadiusKilometers, sunIrradiance, sunDirection, transmittance } = ray

    return Fn(() => {
      const radiance = vec3(0).toVar()

      const along = position.dot(direction).toConst()
      // Darkness at the ray's lowest point (the camera, for rays climbing away from it): none by day, which skips the rest.
      const lowest = position.add(direction.mul(max(along.negate(), 0))).normalize()
      const darkness = smoothstep(0, -AIRGLOW_FULL_DARKNESS_SUN_ELEVATION_SINE, lowest.dot(sunDirection).negate()).toConst()

      If(this.airglowIntensity.greaterThan(0).and(darkness.greaterThan(0)), () => {
        const squaredRadius = position.dot(position).toConst()
        // Distance along the ray, from the camera, to where it leaves (`exit`) or enters (`entry`) a sphere; the ray's
        // closest approach to the centre decides whether it meets it at all.
        const closestSquaredDistance = squaredRadius.sub(along.mul(along)).toConst()
        const meets = (radius: number): Node<'bool'> => closestSquaredDistance.lessThan(radius * radius)
        const chord = (radius: number): Node<'float'> => sqrt(max(float(radius * radius).sub(closestSquaredDistance), 0))
        const exit = (radius: number): Node<'float'> => select(meets(radius), max(along.negate().add(chord(radius)), 0), float(0))
        const entry = (radius: number): Node<'float'> => select(meets(radius), max(along.negate().sub(chord(radius)), 0), float(0))
        // Where the ray ends: on the ground if it meets the planet ahead, else never.
        const bottom = bottomRadiusKilometers
        const groundHit = meets(bottom)
          .and(along.lessThan(0))
          .and(squaredRadius.greaterThan(bottom * bottom))
        const end = select(groundHit, entry(bottom), float(1e9)).toConst()
        const inner = bottom + AIRGLOW_ALTITUDE_KILOMETERS - AIRGLOW_THICKNESS_KILOMETERS / 2
        const outer = bottom + AIRGLOW_ALTITUDE_KILOMETERS + AIRGLOW_THICKNESS_KILOMETERS / 2
        // Inside the outer sphere and outside the inner one, up to the end: [entry, exit] of the outer, less the inner's.
        const inOuter = max(min(exit(outer), end).sub(entry(outer)), 0)
        const inInner = max(min(exit(inner), end).sub(min(entry(inner), end)), 0)
        const brightening = max(inOuter.sub(inInner), 0).div(AIRGLOW_THICKNESS_KILOMETERS).toConst()
        // Seen from under the layer, the measured zenith value already holds one air mass of extinction.
        const fromBelow = vec3(
          pow(
            10,
            brightening
              .sub(1)
              .max(0)
              .mul(-0.4 * AIRGLOW_EXTINCTION_MAGNITUDES_PER_AIR_MASS),
          ),
        )
        const fromAbove = transmittance.mul(10 ** (0.4 * AIRGLOW_EXTINCTION_MAGNITUDES_PER_AIR_MASS))
        const extinction = select(squaredRadius.lessThan(((inner + outer) / 2) ** 2), fromBelow, fromAbove)
        const sunLuminance = sunIrradiance.dot(vec3(0.2126, 0.7152, 0.0722))

        radiance.assign(
          vec3(...AIRGLOW_COLOR)
            .mul(extinction)
            .mul(sunLuminance.mul(AIRGLOW_ZENITH_SHARE).mul(brightening).mul(darkness).mul(this.airglowIntensity)),
        )
      })

      return radiance
    })() as Node<'vec3'>
  }

  /**
   * One star at most per cell of an equi-angular cube's faces (cells of nearly equal solid angle, so the cube does not
   * show in the stars' density), jittered inside the cell, with magnitudes spread as the real sky's.
   */
  protected proceduralStars(celestial: Node<'vec3'>, sunIrradiance: Node<'vec3'>, pixelAngleRadians: Node<'float'>): Node<'vec3'> {
    const absolute = abs(celestial).toConst()
    const onX = absolute.x.greaterThanEqual(absolute.y).and(absolute.x.greaterThanEqual(absolute.z)).toConst()
    const onY = onX.not().and(absolute.y.greaterThanEqual(absolute.z)).toConst()
    const major = select(onX, absolute.x, select(onY, absolute.y, absolute.z)).toConst()
    const majorSign = sign(select(onX, celestial.x, select(onY, celestial.y, celestial.z))).toConst()
    const faceCoordinates = select(onX, celestial.yz, select(onY, celestial.xz, celestial.xy)).div(major)
    const face = select(onX, float(0), select(onY, float(2), float(4))).add(select(majorSign.greaterThan(0), float(0), float(1)))
    // Equi-angular: equal steps of the angle across the face, not of its tangent.
    const warped = atan(faceCoordinates.x, float(1)).mul(4 / Math.PI)
    const warpedY = atan(faceCoordinates.y, float(1)).mul(4 / Math.PI)
    const grid = vec2(warped, warpedY).mul(0.5).add(0.5).mul(STAR_GRID_CELLS).toConst()
    const cell = floor(grid).toConst()
    const seed = vec3(cell, face).toConst()
    const exists = hash(seed, 0).lessThan(STAR_DENSITY)
    // Kept in the cell's middle half, so that a star never straddles a cell edge.
    const centre = cell.add(vec2(hash(seed, 1), hash(seed, 2)).mul(0.5).add(0.25))
    const centreOnFace = tan(
      centre
        .div(STAR_GRID_CELLS)
        .mul(2)
        .sub(1)
        .mul(Math.PI / 4),
    ).toConst()
    const star = select(
      onX,
      vec3(majorSign, centreOnFace.x, centreOnFace.y),
      select(onY, vec3(centreOnFace.x, majorSign, centreOnFace.y), vec3(centreOnFace.x, centreOnFace.y, majorSign)),
    ).normalize()
    // The angle from the cross product's length: precise at the small angles involved.
    const angle = celestial.cross(star).length()
    // Magnitude from the cumulative count N(< m) ∝ 10^(0.6 m).
    const starMagnitude = max(float(FAINTEST_STAR_MAGNITUDE).add(log(max(hash(seed, 3), 1e-6)).mul(1 / (0.6 * Math.LN10))), BRIGHTEST_STAR_MAGNITUDE)
    const irradiance = pow(float(10), starMagnitude.sub(SUN_APPARENT_MAGNITUDE).mul(-0.4)).mul(STAR_DARK_ADAPTATION_GAIN)
    // About a pixel wide, but never wider than an eighth of a cell, so that the cell's edge never clips the image.
    const width = min(pixelAngleRadians.mul(STAR_WIDTH_PIXELS), STAR_CELL_ANGLE_RADIANS / 8).toConst()
    const profile = exp(angle.mul(angle).div(width.mul(width).mul(-2))).div(width.mul(width).mul(2 * Math.PI))
    // From blue-white to orange, the spread of the brighter stars' colours.
    const tint = mix(vec3(0.75, 0.85, 1.15), vec3(1.15, 0.9, 0.65), hash(seed, 4))

    return select(exists, sunIrradiance.mul(tint).mul(irradiance.mul(profile)), vec3(0))
  }

  protected mappedStars(celestial: Node<'vec3'>, sunIrradiance: Node<'vec3'>): Node<'vec3'> {
    const rightAscension = atan(celestial.y, celestial.x)
    const declination = asin(clamp(celestial.z, -1, 1))
    // 0h at the centre, right ascension increasing to the left: the sky seen from inside, as published star maps are.
    const coordinates = vec2(fract(float(0.5).sub(rightAscension.div(2 * Math.PI))), declination.div(Math.PI).add(0.5))
    const value = texture(this.starMap!, coordinates).level(float(0)).rgb

    return sunIrradiance.mul(value).mul(this.starMapScale)
  }
}

/** A hash of a cell and a channel to [0, 1) (Dave Hoskins' hash without sine, 2014). */
const hash = (cell: Node<'vec3'>, channel: number): Node<'float'> => {
  const point = fract(cell.add(channel * 17.13).mul(vec3(0.1031, 0.103, 0.0973))).toConst()
  const mixed = point.add(point.dot(point.yzx.add(33.33)))

  return fract(mixed.x.add(mixed.y).mul(mixed.z))
}
