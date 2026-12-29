import type { Atmosphere } from '@earthkit/globe'
import { MOON_LOMMEL_SEELIGER_ALBEDO, type MoonEphemeris, type MoonSurface, type MoonSurfaceInputs } from '@earthkit/globe/atmosphere'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { getCelestialToTerrestrialMatrix } from '@earthkit/stars'
import { LinearMipmapLinearFilter, Matrix3, RepeatWrapping, SRGBColorSpace, Vector3, type Texture } from 'three'
import { asin, atan, clamp, float, log2, max, mx_fractal_noise_float, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { getMoonCelestialPosition } from './moonEphemeris.js'
import { getMoonOrientation } from './moonOrientation.js'

/** The Earth's geometric albedo, for its light on the Moon: a Lambert sphere's 2/3 of its Bond albedo, 0.3 (about 0.37 measured). */
const EARTH_GEOMETRIC_ALBEDO = 0.37
const EARTH_MEAN_RADIUS_KILOMETERS = 6371
/** Rec. 709 luminance, to keep a map's colour and scale its brightness by its mean. */
const LUMINANCE = [0.2126, 0.7152, 0.0722] as const

/** Options of `Moon`. */
export interface MoonOptions {
  /**
   * An equirectangular map of the Moon's surface (selenographic longitude −180° to 180° across, 0° at the centre; +90°
   * at the top), sRGB: NASA's CGI Moon Kit (`lroc_color_poles_1k.jpg`, 136 kB) is one. Its brightness is relative: the
   * plugin keeps its mean at the Moon's albedo. Read once. Default: null, a made-up surface of seas and highlands.
   */
  map?: Texture | null
  /** Brightness of earthshine, the Earth's light on the Moon's night side: 1 is physical, 0 turns it off. Changeable. Default: 1. */
  earthshineIntensity?: number
  /** UT1 − UTC, seconds (see `@earthkit/stars`' `getCelestialToTerrestrialMatrix`). Changeable at run time. Default: 0. */
  ut1MinusUtcSeconds?: number
  /** The plugin's name, unique on an earth. Default: '@earthkit/moon'. */
  name?: string
}

const celestialScratch = /*#__PURE__*/ new Vector3()

/**
 * The real Moon in the atmosphere's sky, in place of the built-in one: at its place to a few arcseconds (ERFA's moon98,
 * where the built-in ephemeris is good to about 0.3°), so the moonlight, the phase and the parallax follow it; turned as
 * the Moon turns (the libration, from the IAU rotation model), drawn with a map of its surface (`map`) or a made-up one,
 * and with earthshine on its night side. Install it as a plugin on an earth with an atmosphere.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Moon } from '@earthkit/moon'
 * import { TextureLoader } from 'three'
 *
 * declare const earth: Earth
 *
 * const map = await new TextureLoader().loadAsync('/lroc_color_poles_1k.jpg')
 *
 * earth.addPlugin(new Moon({ map }))
 * ```
 */
export class Moon implements EarthPlugin, MoonEphemeris, MoonSurface {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly map: Texture | null
  /** Brightness of earthshine (see `MoonOptions.earthshineIntensity`). A uniform. */
  readonly earthshineIntensity: UniformNode<'float', number>
  /** UT1 − UTC, seconds (see `MoonOptions.ut1MinusUtcSeconds`). */
  ut1MinusUtcSeconds: number
  /** The rotation from the celestial frame (GCRS) to ECEF at the last update. */
  readonly celestialToTerrestrial = new Matrix3()
  /** The rotation from the celestial frame to the Moon's own (`getMoonOrientation`) at the last update. */
  readonly orientation = new Matrix3()
  /** The Moon's centre, ECEF, kilometres, at the last update. */
  readonly position = new Vector3()
  /** ECEF to the Moon's own frame, for the shader. */
  protected readonly terrestrialToMoon: UniformNode<'mat3', Matrix3> = uniform(new Matrix3())
  /** The Earth's light on the Moon as a share of the sun's, times `earthshineIntensity`. */
  protected readonly earthshine: UniformNode<'float', number> = uniform(0)
  /** Unit vector from the Moon towards the Earth's centre, ECEF. */
  protected readonly towardsEarth: UniformNode<'vec3', Vector3> = uniform(new Vector3())
  protected readonly mapWidth: UniformNode<'float', number>
  protected updatedTime = Number.NaN
  protected updatedUt1MinusUtcSeconds = Number.NaN
  protected atmosphere: Atmosphere | null = null

  constructor({ map = null, earthshineIntensity = 1, ut1MinusUtcSeconds = 0, name = '@earthkit/moon' }: MoonOptions = {}) {
    this.name = name
    this.map = map
    this.earthshineIntensity = uniform(earthshineIntensity)
    this.ut1MinusUtcSeconds = ut1MinusUtcSeconds
    if (map !== null) {
      map.colorSpace = SRGBColorSpace
      map.wrapS = RepeatWrapping
      map.minFilter = LinearMipmapLinearFilter
      map.generateMipmaps = true
      map.needsUpdate = true
    }

    this.mapWidth = uniform(1024).onRenderUpdate(() => (this.map?.image as { width?: number } | null | undefined)?.width ?? 1024)
  }

  protected disposed = false

  install(context: PluginContext): void {
    context.onUpdate(({ earth }) => {
      if (this.disposed) return

      this.update(earth.date)
      this.follow(earth.atmosphere)
    })
    context.onDispose(() => this.uninstall())
  }

  uninstall(): void {
    this.follow(null)
  }

  /** What `earth.inspect().plugins` shows: whether a map is drawn, the distance and the earthshine. */
  inspect(): unknown {
    return { map: this.map !== null, distanceKilometers: this.position.length(), earthshine: this.earthshine.value }
  }

  /**
   * Places and turns the Moon for a date. The atmosphere calls it through `getPositionECEF` before it draws, and the
   * plugin every frame; nothing runs again on the same date.
   *
   * @hot
   */
  update(date: Date): void {
    const time = date.getTime()

    if (time === this.updatedTime && this.ut1MinusUtcSeconds === this.updatedUt1MinusUtcSeconds) return

    this.updatedTime = time
    this.updatedUt1MinusUtcSeconds = this.ut1MinusUtcSeconds
    getCelestialToTerrestrialMatrix(date, this.celestialToTerrestrial, this)
    getMoonOrientation(date, this.orientation)
    this.position.copy(getMoonCelestialPosition(date, celestialScratch)).applyMatrix3(this.celestialToTerrestrial)
    // ECEF to the Moon's frame: back to the celestial frame (the transpose), then the orientation.
    this.terrestrialToMoon.value.copy(this.celestialToTerrestrial).transpose().premultiply(this.orientation)
    this.towardsEarth.value.copy(this.position).negate().normalize()
  }

  /** Where the Moon is (`MoonEphemeris`): the night sky reads it every frame. */
  getPositionECEF(date: Date, target: Vector3): Vector3 {
    this.update(date)

    return target.copy(this.position)
  }

  /** The earthshine's strength for the sun's direction (ECEF), from the Earth's phase seen from the Moon. */
  protected updateEarthshine(sunDirection: Vector3): void {
    // The Earth's phase angle, seen from the Moon: the Moon's elongation from the sun, seen from the Earth.
    const phase = Math.acos(Math.min(Math.max(-sunDirection.dot(this.towardsEarth.value), -1), 1))
    const lambert = (Math.sin(phase) + (Math.PI - phase) * Math.cos(phase)) / Math.PI
    const size = EARTH_MEAN_RADIUS_KILOMETERS / Math.max(this.position.length(), 1)

    this.earthshine.value = EARTH_GEOMETRIC_ALBEDO * size * size * lambert * Math.max(this.earthshineIntensity.value, 0)
  }

  /** The surface's reflectance (`MoonSurface`): sunlight and earthshine, Lommel-Seeliger, times the map's albedo. */
  getReflectance({ normal, sunDirection, viewDirection, footprintRadians }: MoonSurfaceInputs): Node<'vec3'> {
    const emergence = max(normal.dot(viewDirection), 1e-3).toConst()
    const sunlit = max(normal.dot(sunDirection), 0).toConst()
    const earthlit = max(normal.dot(this.towardsEarth), 0).toConst()
    const lit = sunlit
      .div(sunlit.add(emergence))
      .add(earthlit.div(earthlit.add(emergence)).mul(this.earthshine))
      .mul(MOON_LOMMEL_SEELIGER_ALBEDO)

    return this.getAlbedo(this.terrestrialToMoon.mul(normal), footprintRadians).mul(lit)
  }

  /** The surface's albedo relative to the Moon's mean, at a point of its frame. */
  protected getAlbedo(point: Node<'vec3'>, footprintRadians: Node<'float'>): Node<'vec3'> {
    if (this.map === null) return vec3(madeUpAlbedo(point))

    const longitude = atan(point.y, point.x)
    const latitude = asin(clamp(point.z, -1, 1))
    const uv = vec2(longitude.div(2 * Math.PI).add(0.5), latitude.div(Math.PI).add(0.5))
    // A level that keeps a texel about a pixel wide, explicit: the disk is drawn in a branch, without derivatives.
    const level = max(log2(footprintRadians.mul(this.mapWidth).div(2 * Math.PI)), 0)
    const color = texture(this.map, uv).level(level).rgb
    // The last level is the map's mean: dividing by its luminance keeps the Moon's mean albedo.
    const mean = texture(this.map, vec2(0.5))
      .level(float(16))
      .rgb.dot(vec3(...LUMINANCE))

    return color.div(max(mean, 1e-4))
  }

  /** Sets this Moon on `atmosphere`'s sky, and takes it off the one before. */
  protected follow(atmosphere: Atmosphere | null): void {
    if (atmosphere !== null) this.updateEarthshine(atmosphere.sunDirectionECEF)

    // A second Moon plugin that took the slots and was removed leaves them empty: take them back.
    if (atmosphere === this.atmosphere && atmosphere?.context.nightSky.moonSurface !== null) return

    const previous = this.atmosphere?.context.nightSky

    if (previous?.moonSurface === this) previous.moonSurface = null

    if (previous?.moonEphemeris === this) previous.moonEphemeris = null

    this.atmosphere = atmosphere
    if (atmosphere === null) return

    const nightSky = atmosphere.context.nightSky

    if (nightSky.moonSurface !== null && nightSky.moonSurface !== this && previous !== nightSky) {
      console.warn(`${this.name}: the atmosphere already draws another Moon; this one replaces it. Install one Moon plugin per earth.`)
    }

    nightSky.moonEphemeris = this
    nightSky.moonSurface = this
  }

  /** Takes the Moon off the sky. The map is the app's: dispose of it yourself. */
  dispose(): void {
    this.disposed = true
    this.follow(null)
  }
}

/** Seas and highlands from fractal noise, about 1 on average: a plausible Moon, none of whose features is real. */
const madeUpAlbedo = (point: Node<'vec3'>): Node<'float'> => {
  const seas = smoothstep(0.05, 0.25, mx_fractal_noise_float(point.mul(1.6), 4, 2, 0.5)).toConst()
  const mottling = mx_fractal_noise_float(point.mul(9), 3, 2, 0.5).mul(0.12)

  return float(1.18).sub(seas.mul(0.55)).add(mottling)
}
