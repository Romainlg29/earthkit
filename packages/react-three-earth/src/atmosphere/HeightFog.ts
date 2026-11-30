import { abs, exp, float, max, min, mix, select, smoothstep, uniform } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { KOSCHMIEDER_CONSTANT } from './air.js'
import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'

/** What `HeightFog.set` and `AtmosphereOptions.heightFog` take. */
export interface HeightFogOptions {
  /**
   * Visibility in the fog at `altitudeMeters` (meteorological optical range): 1000 m or less is fog, a few kilometres
   * mist. Infinity (the default) turns the fog off.
   */
  visibilityMeters?: number
  /** Altitude above the ellipsoid where the fog has that visibility: a valley floor, a lake, the sea. Default: 0. */
  altitudeMeters?: number
  /**
   * Altitude over which the fog thins by a factor e: about 50 to 200 m for valley or radiation fog, which pools below
   * the ridges, a kilometre or more for a hazy layer. It is denser below `altitudeMeters`, so it fills deeper valleys.
   * Default: 100.
   */
  scaleHeightMeters?: number
}

/** Share of the fog's light in the direction a ray travels, for the Henyey-Greenstein phase function. */
export const FOG_PHASE_ASYMMETRY = 0.75

/** The deepest a ray reads below the fog's altitude, in scale heights (keeps the density finite under it). */
const MAXIMUM_DEPTH_SCALE_HEIGHTS = 20

/** The fog's light is worked out this far along a ray at most, in kilometres (half of it: the middle of the fog seen). */
const FOG_LIGHTING_RANGE_KILOMETERS = 50

/**
 * Exponential height fog: water droplets whose density falls with altitude, lit by the atmosphere's sunlight, skylight
 * and moonlight (Wenzel 2006's analytic integral, as in Unreal's exponential height fog, with Hillaire 2015's idea of
 * lighting it from the sky model rather than with a flat colour). The droplets scatter without absorbing, the same at
 * every wavelength, so the fog is white in daylight, orange at sunset and dark blue at night, and glows towards the sun.
 *
 * Its settings are uniforms: change them at any time, nothing is recompiled. Off (visibility Infinity) by default.
 */
export class HeightFog {
  /** Extinction at `altitudeKilometers`, per kilometre: 0 turns the fog off. */
  readonly extinctionPerKilometer: UniformNode<'float', number> = uniform(0)
  /** Altitude above the ellipsoid of that extinction, in kilometres. */
  readonly altitudeKilometers: UniformNode<'float', number> = uniform(0)
  /** Altitude over which the extinction falls by a factor e, in kilometres. */
  readonly scaleHeightKilometers: UniformNode<'float', number> = uniform(0.1)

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
    this.extinctionPerKilometer.value = Number.isFinite(value) && value > 0 ? (KOSCHMIEDER_CONSTANT * 1000) / value : 0
  }

  get altitudeMeters(): number {
    return this.altitudeKilometers.value * 1000
  }

  set altitudeMeters(value: number) {
    this.altitudeKilometers.value = value / 1000
  }

  get scaleHeightMeters(): number {
    return this.scaleHeightKilometers.value * 1000
  }

  set scaleHeightMeters(value: number) {
    // A zero scale height would be a wall of fog with no thickness: keep a metre at least.
    this.scaleHeightKilometers.value = Math.max(value, 1) / 1000
  }

  /** Sets every field, the missing ones to their defaults (`set({})` turns the fog off). */
  set({ visibilityMeters = Infinity, altitudeMeters = 0, scaleHeightMeters = 100 }: HeightFogOptions = {}): void {
    this.visibilityMeters = visibilityMeters
    this.altitudeMeters = altitudeMeters
    this.scaleHeightMeters = scaleHeightMeters
  }

  /**
   * The fog between a camera and a point along a world direction: its transmittance, and the light it scatters
   * towards the camera (scaled luminance, the same units as `AtmosphereContext.getAerialPerspective`). Apply it to the
   * point's light before the air's aerial perspective: `colour * transmittance + radiance`.
   *
   * The optical depth is exact for an altitude that changes linearly along the ray (the ray's two ends are mapped to
   * the ellipsoid, so the Earth's curvature is followed between them, though not by rays that dip and rise again). The
   * light is the atmosphere's at the middle of the fog seen, and ignores the fog's shadow on itself.
   *
   * @param camera From `createCameraNodes` (for the camera the effect is drawn with).
   * @param worldDirection Unit direction from the camera to the point, world (ECEF) axes.
   * @param distanceKilometers Distance from the camera to the point.
   */
  getFog(
    context: AtmosphereContext,
    camera: AtmosphereCameraNodes,
    worldDirection: Node<'vec3'>,
    distanceKilometers: Node<'float'>,
  ): { transmittance: Node<'float'>; radiance: Node<'vec3'> } {
    const { positionKilometers, atmospherePosition } = camera
    const bottomRadius = context.model.bottomRadiusKilometers
    const distance = distanceKilometers.toConst()
    const up = context.ellipsoidNormal(positionKilometers).toConst()
    const cameraAltitude = atmospherePosition.length().sub(bottomRadius).toConst()
    // Near the camera its altitude plus the climb along the ray (exact in float32); far away the point's own altitude,
    // which follows the Earth's curvature.
    const nearAltitude = cameraAltitude.add(worldDirection.dot(up).mul(distance))
    const farAltitude = context.toAtmosphereFrame(positionKilometers.add(worldDirection.mul(distance))).length().sub(bottomRadius)
    const endAltitude = mix(nearAltitude, farAltitude, smoothstep(10, 20, distance))

    // Heights above the fog's altitude in scale heights, and the mean of exp(-height) along the ray.
    const scaleHeight = this.scaleHeightKilometers
    const start = cameraAltitude.sub(this.altitudeKilometers).div(scaleHeight).max(-MAXIMUM_DEPTH_SCALE_HEIGHTS).toConst()
    const end = endAltitude.sub(this.altitudeKilometers).div(scaleHeight).max(-MAXIMUM_DEPTH_SCALE_HEIGHTS).toConst()
    const startDensity = exp(start.negate()).toConst()
    const endDensity = exp(end.negate()).toConst()
    const climb = end.sub(start).toConst()
    const meanDensity = select(abs(climb).lessThan(1e-3), startDensity.add(endDensity).mul(0.5), startDensity.sub(endDensity).div(climb))
    const opticalDepth = this.extinctionPerKilometer.mul(distance).mul(meanDensity)
    const transmittance = exp(opticalDepth.negate()).toConst()

    // The light at the middle of the fog seen: the sun and the Moon through the phase function, and the sky and the
    // ground (which reflects the sky, the sun and the Moon) from all around, spread evenly.
    const lightingDistance = min(distance, FOG_LIGHTING_RANGE_KILOMETERS).mul(0.5)
    const light = context.getSunAndSkyIlluminance(positionKilometers.add(worldDirection.mul(lightingDistance)))
    const moonDirection = context.nightSky.moonDirection
    const groundLight = light.sky
      .add(light.sun.mul(max(up.dot(context.sunDirection), 0)))
      .add(light.moon.mul(max(up.dot(moonDirection), 0)))
      .mul(context.model.groundAlbedo)
    const ambient = light.sky.add(groundLight).div(2 * Math.PI)
    const direct = light.sun.mul(henyeyGreenstein(worldDirection.dot(context.sunDirection))).add(light.moon.mul(henyeyGreenstein(worldDirection.dot(moonDirection))))
    return { transmittance, radiance: direct.add(ambient).mul(float(1).sub(transmittance)) }
  }
}

/** Henyey-Greenstein phase function with `FOG_PHASE_ASYMMETRY`, per steradian. */
function henyeyGreenstein(cosine: Node<'float'>): Node<'float'> {
  const g = FOG_PHASE_ASYMMETRY
  const denominator = float(1 + g * g).sub(cosine.mul(2 * g))
  return float((1 - g * g) / (4 * Math.PI)).div(denominator.mul(denominator.sqrt()))
}
