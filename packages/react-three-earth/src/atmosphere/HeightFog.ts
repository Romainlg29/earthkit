import { abs, exp, float, max, min, select, uniform } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { henyeyGreenstein } from '../core/screenNodes.js'
import { KOSCHMIEDER_CONSTANT } from './air.js'
import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'

/** What `HeightFog.set` and `AtmosphereOptions.heightFog` take. */
export interface HeightFogOptions {
  /**
   * Visibility in the fog at `altitudeMeters` (meteorological optical range): 1000 m or less is fog, a few kilometres
   * mist. Infinity (the default) turns the fog off.
   */
  visibilityMeters?: number
  /**
   * Altitude above the ellipsoid where the fog has that visibility: a valley floor, a lake, the sea. Terrain heights from
   * most sources are above sea level, which lies up to about 100 m off the ellipsoid (the geoid): add the local offset
   * (+50 m in much of Europe, −30 m off India's tip) for fog that sits on the water. Default: 0.
   */
  altitudeMeters?: number
  /**
   * Altitude over which the fog thins by a factor e: about 50 to 200 m for valley or radiation fog, which pools below
   * the ridges, a kilometre or more for a hazy layer. It is denser below `altitudeMeters`, up to 20 times
   * (`FOG_MAXIMUM_DEPTH_SCALE_HEIGHTS`), so it fills deeper valleys. Default: 100.
   */
  scaleHeightMeters?: number
}

/** Share of the fog's light in the direction a ray travels, for the Henyey-Greenstein phase function. */
export const FOG_PHASE_ASYMMETRY = 0.75

/**
 * Below the fog's altitude the density goes on rising for this many scale heights, then stays (e³, 20 times the density at
 * the altitude): deeper valleys fill, without a wall of fog in every lower one.
 */
export const FOG_MAXIMUM_DEPTH_SCALE_HEIGHTS = 3

/** The fog ends this many scale heights above its altitude (a density of e⁻⁸, 0.03 %). */
const FOG_TOP_SCALE_HEIGHTS = 8

/** The part of a ray inside the fog: where it starts, how long it is, and the height in scale heights along it. */
export interface FogSpan {
  start: Node<'float'>
  length: Node<'float'>
  heightAt: (distance: Node<'float'>) => Node<'float'>
}

/** Segments a ray through the fog is integrated over (each one exact for an altitude linear along it). */
const FOG_SEGMENTS = 8

/**
 * Exponential height fog: water droplets whose density falls with altitude, lit by the atmosphere's sunlight, skylight
 * and moonlight (Wenzel 2006's analytic integral, lit from the sky model as Hillaire 2015 suggests), so it is white in
 * daylight, orange at sunset and dark blue at night, and glows towards the sun. Its settings are uniforms: change them at
 * any time, nothing is recompiled. Off (visibility Infinity) by default, when it costs one branch per pixel; on, a few
 * dozen operations and two lookups per pixel.
 *
 * @example
 * ```ts
 * import { HeightFog } from '@earthkit/globe/atmosphere'
 *
 * const fog = new HeightFog({ visibilityMeters: 800, altitudeMeters: 40, scaleHeightMeters: 150 })
 * // Uniforms: change them at any time, nothing recompiles.
 * fog.set({ visibilityMeters: Infinity }) // off
 * ```
 */
export class HeightFog {
  /** Extinction at `altitudeKilometers`, per kilometre: 0 turns the fog off. */
  readonly extinctionPerKilometer: UniformNode<'float', number> = uniform(0)
  /** Altitude above the ellipsoid of that extinction, in kilometres. */
  readonly altitudeKilometers: UniformNode<'float', number> = uniform(0)
  /** Altitude over which the extinction falls by a factor e, in kilometres. */
  readonly scaleHeightKilometers: UniformNode<'float', number> = uniform(0.1)

  /** Called after the fog is turned on or off (`visibilityMeters` crossing infinity), so an owner can mirror `enabled`. */
  onChange: (() => void) | null = null

  constructor(options: HeightFogOptions = {}) {
    this.set(options)
  }

  /** Whether the fog is on (a finite visibility). */
  get enabled(): boolean {
    return this.extinctionPerKilometer.value > 0
  }

  get visibilityMeters(): number {
    return this.extinctionPerKilometer.value > 0 ? (KOSCHMIEDER_CONSTANT * 1000) / this.extinctionPerKilometer.value : Infinity
  }

  set visibilityMeters(value: number) {
    const enabled = this.enabled

    this.extinctionPerKilometer.value = Number.isFinite(value) && value > 0 ? (KOSCHMIEDER_CONSTANT * 1000) / value : 0
    if (enabled !== this.enabled) this.onChange?.()
  }

  get altitudeMeters(): number {
    return this.altitudeKilometers.value * 1000
  }

  set altitudeMeters(value: number) {
    this.altitudeKilometers.value = Number.isFinite(value) ? value / 1000 : 0
  }

  get scaleHeightMeters(): number {
    return this.scaleHeightKilometers.value * 1000
  }

  set scaleHeightMeters(value: number) {
    // A zero scale height would be a wall of fog with no thickness: keep a metre at least.
    this.scaleHeightKilometers.value = Number.isFinite(value) ? Math.max(value, 1) / 1000 : 0.1
  }

  /** Sets every field, the missing ones to their defaults (`set({})` turns the fog off). */
  set({ visibilityMeters = Infinity, altitudeMeters = 0, scaleHeightMeters = 100 }: HeightFogOptions = {}): void {
    this.visibilityMeters = visibilityMeters
    this.altitudeMeters = altitudeMeters
    this.scaleHeightMeters = scaleHeightMeters
  }

  /**
   * The fog between a camera and a point along a world direction: its transmittance, and the light it scatters towards
   * the camera (scaled luminance, as `AtmosphereContext.getAerialPerspective`). Apply it to the point's light before the
   * air's aerial perspective: `colour * transmittance + radiance`. The ray is cut to the fog's shell and the ground, then
   * integrated over `FOG_SEGMENTS` segments along the curved Earth, so a ray that skims the fog gets its share. The light
   * is the atmosphere's at the fog the camera sees most of, without the fog's shadow on itself.
   *
   * @param camera From `createCameraNodes` (for the camera the effect is drawn with).
   * @param worldDirection Unit direction from the camera to the point, world (ECEF) axes.
   * @param distanceKilometers Distance from the camera to the point (a large one for the sky).
   */
  getFog(
    context: AtmosphereContext,
    camera: AtmosphereCameraNodes,
    worldDirection: Node<'vec3'>,
    distanceKilometers: Node<'float'>,
  ): { transmittance: Node<'float'>; radiance: Node<'vec3'> } {
    const span = this.fogSpan(context, camera, worldDirection, distanceKilometers)
    const { transmittance, seenDistance } = this.integrateFog(span)
    const opacity = float(1).sub(transmittance).toConst()
    const lightingDistance = select(opacity.greaterThan(1e-6), seenDistance.div(opacity), span.start)
    const lightingPoint = camera.positionKilometers.add(worldDirection.mul(lightingDistance)).toConst()

    return { transmittance, radiance: this.fogLight(context, lightingPoint, worldDirection).mul(opacity) }
  }

  /** Where the ray is in the fog's shell (up to `FOG_TOP_SCALE_HEIGHTS` above its altitude) and above the ground. */
  protected fogSpan(context: AtmosphereContext, camera: AtmosphereCameraNodes, worldDirection: Node<'vec3'>, distanceKilometers: Node<'float'>): FogSpan {
    const { atmospherePosition, directionRotation } = camera
    const bottomRadius = context.model.bottomRadiusKilometers
    // In the model's frame, where the altitude above the ellipsoid is the distance from the centre minus its radius.
    const radius = atmospherePosition.length().toConst()
    const cameraAltitude = radius.sub(bottomRadius).toConst()
    const direction = directionRotation.mul(worldDirection).toConst()
    const radiusTimesCosine = atmospherePosition.dot(direction).toConst()
    // Altitude a distance along the ray, written so that float32 keeps its precision near the camera.
    const altitudeAt = (distance: Node<'float'>): Node<'float'> => {
      const squaredRadiusChange = radiusTimesCosine.mul(2).add(distance).mul(distance)
      const radiusThere = radius.mul(radius).add(squaredRadiusChange).max(0).sqrt()

      return cameraAltitude.add(squaredRadiusChange.div(radiusThere.add(radius)))
    }
    // Where the ray meets the sphere at an altitude: the discriminant, and the near and far distances.
    const meetAltitude = (altitude: Node<'float'>) => {
      const discriminant = radiusTimesCosine
        .mul(radiusTimesCosine)
        .sub(cameraAltitude.sub(altitude).mul(radius.add(altitude).add(bottomRadius)))
        .toConst()
      const root = discriminant.max(0).sqrt()

      return { discriminant, near: radiusTimesCosine.negate().sub(root).toConst(), far: radiusTimesCosine.negate().add(root).toConst() }
    }

    const scaleHeight = this.scaleHeightKilometers
    const top = meetAltitude(this.altitudeKilometers.add(scaleHeight.mul(FOG_TOP_SCALE_HEIGHTS)))
    const ground = meetAltitude(float(0))
    const groundDistance = select(ground.discriminant.greaterThan(0).and(ground.near.greaterThan(0)), ground.near, float(1e9))
    const start = max(top.near, 0).toConst()
    const end = min(min(distanceKilometers, top.far), groundDistance)
    const length = select(top.discriminant.greaterThan(0), max(end.sub(start), 0), float(0)).toConst()
    // Heights above the fog's altitude in scale heights.
    const heightAt = (distance: Node<'float'>) =>
      altitudeAt(distance).sub(this.altitudeKilometers).div(scaleHeight).max(-FOG_MAXIMUM_DEPTH_SCALE_HEIGHTS).toConst()

    return { start, length, heightAt }
  }

  /**
   * The span's optical depth and transmittance, and the distance where the camera sees most of the fog (times the
   * opacity): per segment, the mean of exp(-height), exact when the altitude is linear along it, weighted by the share of
   * light reaching the camera. Each exponential is taken once and carried into the next segment.
   */
  protected integrateFog({ start, length, heightAt }: FogSpan): { opticalDepth: Node<'float'>; transmittance: Node<'float'>; seenDistance: Node<'float'> } {
    let previousDistance: Node<'float'> = start
    let previousHeight = heightAt(start)
    let previousDensity: Node<'float'> = exp(previousHeight.negate()).toConst()
    let opticalDepth: Node<'float'> = float(0)
    let transmittance: Node<'float'> = float(1)
    let seenDistance: Node<'float'> = float(0)

    for (let segment = 1; segment <= FOG_SEGMENTS; segment += 1) {
      const distance = start.add(length.mul(segment / FOG_SEGMENTS)).toConst()
      const height = heightAt(distance)
      const density = exp(height.negate()).toConst()
      const climb = height.sub(previousHeight)
      const meanDensity = select(abs(climb).lessThan(1e-3), previousDensity.add(density).mul(0.5), previousDensity.sub(density).div(climb))
      const segmentDepth = this.extinctionPerKilometer.mul(length.div(FOG_SEGMENTS)).mul(meanDensity)
      const nextDepth = opticalDepth.add(segmentDepth).toConst()
      const nextTransmittance = exp(nextDepth.negate()).toConst()
      const seen = transmittance.sub(nextTransmittance)

      seenDistance = seenDistance.add(seen.mul(previousDistance.add(distance).mul(0.5)))
      opticalDepth = nextDepth
      transmittance = nextTransmittance
      previousDistance = distance
      previousHeight = height
      previousDensity = density
    }

    return { opticalDepth, transmittance, seenDistance }
  }

  /**
   * The light the fog at a point scatters towards the camera, per unit opacity: the sun and the Moon through the phase
   * function; the sky and the ground (which reflects the sky, the sun and the Moon) from all around, spread evenly.
   */
  protected fogLight(context: AtmosphereContext, lightingPoint: Node<'vec3'>, worldDirection: Node<'vec3'>): Node<'vec3'> {
    const light = context.getSunAndSkyIlluminance(lightingPoint)
    const up = context.ellipsoidNormal(lightingPoint).toConst()
    const moonDirection = context.nightSky.moonDirection
    // Under an overcast (`sunOcclusion`), the sun neither lights the fog nor the ground below it: the deck's light is in `sky`.
    const sun = light.sun.mul(context.uncovered).toConst()
    const groundLight = light.sky
      .add(sun.mul(max(up.dot(context.sunDirection), 0)))
      .add(light.moon.mul(max(up.dot(moonDirection), 0)))
      .mul(context.model.groundAlbedo)
    const ambient = light.sky.add(groundLight).div(2 * Math.PI)
    const direct = sun
      .mul(henyeyGreenstein(worldDirection.dot(context.sunDirection), FOG_PHASE_ASYMMETRY))
      .add(light.moon.mul(henyeyGreenstein(worldDirection.dot(moonDirection), FOG_PHASE_ASYMMETRY)))

    return direct.add(ambient)
  }
}
