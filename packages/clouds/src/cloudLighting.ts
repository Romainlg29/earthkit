import type { Node } from 'three/webgpu'
import { type Atmosphere } from '@earthkit/globe'
import {
  CLOUD_ALBEDO,
  DOME_TOP_LIGHT_GAIN,
  FORWARD_ASYMMETRY,
  GROUND_INVERSE_RADII,
  REFLECTION_DETAIL_SHARE,
  UNLIT_BASE,
  UNLIT_TOP,
  VOLUME_BASE_SKY_SHARE,
  VOLUME_GROUND_ALBEDO,
  cloudOpacity,
  diffuseTransmittance,
  lightOnTop,
  shellCrossing,
} from './cloudNodes.js'
import { type ReflectionCoverRay, volumeReflectionCover } from './cloudReflectionCover.js'
import { cloudShadowTransmittance } from './cloudShadowTransmittance.js'
import type { CloudShading } from './cloudShading.js'
import { Fn, If, abs, dot, exp, float, max, mix, pow, saturate, select, smoothstep, sqrt, vec3, vec4 } from 'three/tsl'
import { type SkyLayerInputs, type SunShadowInputs } from '@earthkit/globe/plugin'

/**
 * The light on a base as the volume gathers it (`CloudVolumeLighting.inScatteredLight`): through a thick cloud little of the sun's, but some of
 * the sky's from around it and the ground's from below, so it is grey-blue, not warm and bright as the far layer's two-stream share left it.
 */
const volumeBaseLight = (irradiance: Node<'vec3'>, sky: Node<'vec3'>, transmitted: Node<'float'>): Node<'vec3'> => {
  const through = pow(transmitted, 3).toConst()

  return irradiance
    .sub(sky)
    .mul(through)
    .add(sky.mul(mix(float(VOLUME_BASE_SKY_SHARE), float(1), through)))
    .add(irradiance.mul(VOLUME_GROUND_ALBEDO)) as unknown as Node<'vec3'>
}

/**
 * The camera nodes a reflection reads the air with (`AtmosphereContext.createCameraNodes`).
 *
 * @internal
 */
export type CloudReflectionCameraNodes = ReturnType<Atmosphere['context']['createCameraNodes']>

/**
 * What `CloudLighting.light` lights: a point of a cloud, how deep it is, and how much of it shows.
 *
 * @internal
 */
export interface CloudLightInputs {
  /** ECEF, kilometres, with the up there and the view's direction. */
  point: Node<'vec3'>
  up: Node<'vec3'>
  /** The surface's normal, which the sun and the Moon light (a top's, or a side's or a base's from the near layer); `up` itself (the same node) when flat, which skips the slope light. */
  normal?: Node<'vec3'>
  direction: Node<'vec3'>
  /** Upwards through the cloud, and along the view. */
  opticalDepth: Node<'float'>
  viewOpticalDepth: Node<'float'>
  /** Its opacity; 1 lit as a cloud's top, 0 as its base; the layer's fade. */
  alpha: Node<'float'>
  fromAbove: Node<'float'>
  visibility: Node<'float'>
  /** 1 to light its base as the volume lights one (`CloudHit.volumeLook`); left out, as the far layer's. */
  volumeLook?: Node<'float'>
  /** The share of the sun's light that reaches the surface through the cloud itself (`CloudHit.sunShade`); left out, all of it. */
  sunShade?: Node<'float'>
}

/**
 * The clouds' light: towards the camera, along a ray from any point (the sky layer that reflections read), and through
 * them to the ground (their sun shadow), over `CloudShading`'s cloud field.
 *
 * @internal
 */
export class CloudLighting {
  protected readonly shading: CloudShading

  constructor(shading: CloudShading) {
    this.shading = shading
  }

  /**
   * The cloud's light towards the camera, premultiplied by its coverage: sunlight and skylight on its top, reflected
   * up, or let through down by the two-stream approximation (grey beneath when thick), plus sunlight
   * scattered forward through thin cloud seen against the sun. `fromAbove` is 1 for its top, 0 for its base, and between
   * for a cloud's side seen through the layer's thickness.
   */
  light(
    atmosphere: Atmosphere | null,
    { point, up, normal = up, direction, opticalDepth, viewOpticalDepth, alpha, fromAbove, visibility, volumeLook, sunShade }: CloudLightInputs,
  ): Node<'vec3'> {
    const transmitted = diffuseTransmittance(opticalDepth).toConst()

    if (atmosphere === null) {
      const shade = mix(float(UNLIT_BASE).add(transmitted.mul(UNLIT_TOP - UNLIT_BASE)), float(UNLIT_TOP), fromAbove)

      return vec3(shade).mul(alpha) as unknown as Node<'vec3'>
    }

    const { sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(point, up, { overcast: false })
    const sunCosine = dot(up, this.shading.sunDirection).toConst()
    const moonDirection = atmosphere.context.nightSky.moonDirection
    // The Moon lights the tops as a faint sun from its own direction (0 by day), so night clouds stand out against the moonlit sky.
    const irradiance = sun
      .mul(lightOnTop(sunCosine))
      .add(moon.mul(lightOnTop(dot(up, moonDirection))))
      .add(sky)
    // A top lit on its own slope: the lumps' flanks turned from the sun darken, those facing it brighten. Where the cloud shades itself
    // (`sunShade`), the sky's bluish light is what is left; a base's light below already counts the cloud above it.
    const topIrradiance =
      normal === up && sunShade === undefined
        ? irradiance
        : (sunShade === undefined ? sun : sun.mul(sunShade))
            .mul(lightOnTop(dot(normal, this.shading.sunDirection)))
            .add(moon.mul(lightOnTop(dot(normal, moonDirection))))
            .add(sky)
    // From above, a white diffuse reflector over what it hides; from below, the share the layer lets through.
    const below =
      volumeLook === undefined ? irradiance.mul(transmitted) : mix(irradiance.mul(transmitted), volumeBaseLight(irradiance, sky, transmitted), volumeLook)
    const diffuse = mix(below, topIrradiance, fromAbove)
      .mul(CLOUD_ALBEDO / Math.PI)
      .mul(alpha)
    // Henyey-Greenstein's forward lobe, single scattered through the layer (τ e^-τ), only from beneath a sunlit cloud.
    const asymmetry = FORWARD_ASYMMETRY
    const scatteringCosine = dot(direction, this.shading.sunDirection)
    const phase = float((1 - asymmetry * asymmetry) / (4 * Math.PI)).div(pow(float(1 + asymmetry * asymmetry).sub(scatteringCosine.mul(2 * asymmetry)), 1.5))
    const throughLayer = viewOpticalDepth.mul(exp(viewOpticalDepth.negate()))
    const forward = sun.mul(
      phase
        .mul(throughLayer)
        .mul(
          float(1)
            .sub(fromAbove)
            .mul(smoothstep(0, 0.05, sunCosine)),
        )
        .mul(visibility),
    )

    return diffuse.add(forward) as unknown as Node<'vec3'>
  }

  /** The clouds along a ray from `positionKilometers` as the sky layer reads them (`Clouds.reflectionRadiance`), hazed by `atmosphere`. */
  reflectionRadiance(
    { positionKilometers, direction }: SkyLayerInputs,
    atmosphere: Atmosphere | null,
    cameraNodes: CloudReflectionCameraNodes | null,
  ): Node<'vec4'> {
    return Fn(() => {
      const result = vec4(0, 0, 0, 1).toVar()

      If(this.shading.coverage.greaterThan(0).and(this.shading.shadowVisibility.greaterThan(0)), () => {
        // In float32, the point's height against the shell comes out within a metre near the ground.
        const scaledOrigin = positionKilometers.mul(this.shading.inverseRadii).toConst()
        const scaledOffset = dot(scaledOrigin, scaledOrigin).sub(1).toConst()
        const sheet = shellCrossing(scaledOrigin, scaledOffset, direction.mul(this.shading.inverseRadii))
        const outside = scaledOffset.greaterThan(0)
        const distanceKilometers = select(outside, sheet.near, sheet.far).toConst()
        // From beneath the shell every ray meets it, those through the ground too: the ground hides those.
        const scaledGroundOrigin = positionKilometers.mul(GROUND_INVERSE_RADII).toConst()
        const ground = shellCrossing(scaledGroundOrigin, dot(scaledGroundOrigin, scaledGroundOrigin).sub(1), direction.mul(GROUND_INVERSE_RADII))
        const groundUp = positionKilometers.mul(GROUND_INVERSE_RADII).mul(GROUND_INVERSE_RADII).normalize()
        const throughGround = ground.hits
          .and(ground.near.greaterThan(0))
          .and(ground.near.lessThan(distanceKilometers))
          .or(dot(direction, groundUp).lessThan(0).and(ground.far.greaterThan(0)).and(ground.near.lessThanEqual(0)))

        If(sheet.hits.and(distanceKilometers.greaterThan(0)).and(throughGround.not()), () => {
          const point = positionKilometers.add(direction.mul(distanceKilometers)).toConst()
          const up = point.mul(this.shading.inverseSquaredRadii).normalize().toConst()
          const incidence = max(abs(dot(direction, up)), 0.02).toConst()
          const footprintKilometers = max(distanceKilometers.mul(REFLECTION_DETAIL_SHARE), 0.05).div(incidence)
          const density = this.shading.density(point, footprintKilometers).toConst()

          // The volume's single clouds reach past the flat layer's outline, and leave gaps inside it: they ask on their own.
          const inVolume = this.shading.volumeLookKilometers.greaterThan(distanceKilometers)

          If(density.greaterThan(0).or(inVolume), () => {
            const { opticalDepth, viewOpticalDepth, opacity, visibility } = this.reflectedDepth(
              { point, direction, incidence, footprintKilometers, distanceKilometers },
              density,
              inVolume,
            )
            const alpha = opacity.mul(this.shading.shadowVisibility).toConst()
            const fromAbove = select(outside, saturate(opticalDepth.div(max(this.shading.maximumOpticalDepth, 1e-6)).mul(DOME_TOP_LIGHT_GAIN)), float(0))
            const light = vec3(this.light(atmosphere, { point, up, direction, opticalDepth, viewOpticalDepth, alpha, fromAbove, visibility })).toVar()

            if (atmosphere !== null && cameraNodes !== null) {
              const from = {
                positionKilometers,
                atmospherePosition: atmosphere.context.toAtmosphereFrame(positionKilometers),
                directionRotation: cameraNodes.directionRotation,
              }
              const air = atmosphere.context.getAerialPerspective(from, direction, distanceKilometers)

              light.assign(light.mul(air.transmittance).add(air.radiance.mul(alpha)))
            }

            result.assign(vec4(light, float(1).sub(alpha)))
          })
        })
      })

      return result
    })() as unknown as Node<'vec4'>
  }

  /**
   * How deep and how opaque the clouds are along a reflected ray, and how much of the light through them shows: the flat
   * layer's, or the volume's within its range. The light through a cloud counts by its share of the sky, which the flat
   * layer takes as all of it.
   */
  protected reflectedDepth(
    ray: ReflectionCoverRay & { distanceKilometers: Node<'float'> },
    density: Node<'float'>,
    inVolume: Node<'bool'>,
  ): { opticalDepth: Node<'float'>; viewOpticalDepth: Node<'float'>; opacity: Node<'float'>; visibility: Node<'float'> } {
    const opticalDepth = density.mul(this.shading.maximumOpticalDepth).toVar()
    const opacity = cloudOpacity(opticalDepth.div(ray.incidence) as unknown as Node<'float'>).toVar()
    const visibility = this.shading.shadowVisibility.toVar()

    If(inVolume, () => {
      const volume = volumeReflectionCover(this.shading, ray)
      const near = float(1).sub(this.shading.farWeight(ray.distanceKilometers)).toConst()

      opacity.assign(mix(opacity, volume.opacity, near))
      visibility.mulAssign(mix(1, volume.opacity, near))
      opticalDepth.assign(mix(opticalDepth, max(opticalDepth, volume.opticalDepth), near))
    })

    return { opticalDepth, viewOpticalDepth: opticalDepth.div(ray.incidence).toConst(), opacity, visibility } as unknown as {
      opticalDepth: Node<'float'>
      viewOpticalDepth: Node<'float'>
      opacity: Node<'float'>
      visibility: Node<'float'>
    }
  }

  /**
   * The share of the direct light that reaches a lit fragment through the clouds (the sun shadow): the clouds where the
   * ray towards the light leaves the shell, with the opacity they are drawn with, through their optical depth along the
   * slant. Fragments above the shell (a high mountain) are in the clear, and the shadows fade with the clouds on the way to the
   * flat map.
   */
  sunTransmittance({ positionKilometers, lightDirection, pixelSizeKilometers }: SunShadowInputs): Node<'float'> {
    return Fn(() => {
      const transmittance = float(1).toVar()

      If(this.shading.coverage.greaterThan(0).and(this.shading.shadowVisibility.greaterThan(0)).and(this.shading.shadowsOn.greaterThan(0.5)), () => {
        // The ray against the shell scaled to a unit sphere, from beneath it: the far root. In float32, the fragment's
        // height under the shell comes out within a metre.
        const scaledOrigin = positionKilometers.mul(this.shading.inverseRadii).toConst()
        const scaledDirection = lightDirection.mul(this.shading.inverseRadii).toConst()
        const directionSquared = dot(scaledDirection, scaledDirection).toConst()
        const originAlong = dot(scaledOrigin, scaledDirection).toConst()
        const scaledOffset = dot(scaledOrigin, scaledOrigin).sub(1).toConst()

        If(scaledOffset.lessThan(0), () => {
          const distanceKilometers = originAlong
            .negate()
            .add(sqrt(max(originAlong.mul(originAlong).sub(directionSquared.mul(scaledOffset)), 0)))
            .div(directionSquared)
          const point = positionKilometers.add(lightDirection.mul(distanceKilometers)).toConst()
          const up = point.mul(this.shading.inverseSquaredRadii).normalize()
          const ray = { point, up, lightDirection, footprintKilometers: pixelSizeKilometers } as unknown as Parameters<typeof cloudShadowTransmittance>[1]

          transmittance.assign(mix(float(1), cloudShadowTransmittance(this.shading, ray), this.shading.shadowVisibility))
        })
      })

      return transmittance
    })() as unknown as Node<'float'>
  }
}
