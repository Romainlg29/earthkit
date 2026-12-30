// Ported to TSL from Eric Bruneton's "Precomputed Atmospheric Scattering: a New Implementation" (2017), functions.glsl
// (GetSkyRadiance, GetSkyRadianceToPoint), https://github.com/ebruneton/precomputed_atmospheric_scattering. Copyright (c)
// 2017 Eric Bruneton, BSD 3-Clause, notice in THIRD_PARTY_NOTICES.md. The sky lookups of `AtmosphereModel`.

import type { Texture } from 'three'
import { If, max, min, select, smoothstep, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { AtmosphereModel, AtmosphereTextureSet, RadianceAndTransmittance, ScatteringCoordinates } from './AtmosphereModel.js'

type FloatNode = Node<'float'>
type Vec3Node = Node<'vec3'>
type Vec4Node = Node<'vec4'>

/** A view ray from a camera, relative to the planet's centre in kilometres, with the sun's direction. */
export interface SkyRay {
  cameraPosition: Vec3Node
  viewDirection: Vec3Node
  sunDirection: Vec3Node
}

/** A camera inside the atmosphere (moved to its top from space) and its ray: what the scattering coordinates come from. */
export interface ViewRay {
  camera: Vec3Node
  radius: FloatNode
  radiusTimesCosine: FloatNode
  viewDirection: Vec3Node
}

/** The model's runtime steps the sky lookups use, dispatched through the model so a subclass can override them. */
export interface SkyRadianceSteps {
  model: AtmosphereModel
  clampToGround: (position: Vec3Node) => Vec3Node
  viewCoordinates: (ray: ViewRay, sunDirection: Vec3Node) => ScatteringCoordinates
  getCombinedScattering: (scatteringTexture: Texture, coordinates: ScatteringCoordinates) => { rayleigh: Vec3Node; mie: Vec3Node; combined: Vec4Node }
  applyPhaseFunctions: (rayleigh: Vec3Node, mie: Vec3Node, viewSunCosine: FloatNode) => Vec3Node
  extrapolatedSingleMieScattering: (scattering: Vec4Node) => Vec3Node
}

/**
 * `AtmosphereModel.getSkyRadianceToPoint`'s result: the sun's light and the transmittance, and the same segment's light
 * under another source (the Moon), which shares the transmittance and the ray instead of looking them up again.
 */
export interface SkyRadianceToPoint extends RadianceAndTransmittance {
  /** The light scattered along the segment from a source in `lightDirection` (model frame), as `radiance` is the sun's. */
  radianceFromLight: (lightDirection: Vec3Node) => Vec3Node
}

/** Moves a camera variable from space to where its ray enters the atmosphere: its radius and radius times view cosine. */
const enterAtmosphere = (model: AtmosphereModel, camera: Vec3Node, viewDirection: Vec3Node): { radius: FloatNode; radiusTimesCosine: FloatNode } => {
  const radius = camera.length().toVar()
  const radiusTimesCosine = camera.dot(viewDirection).toVar()
  const discriminant = radiusTimesCosine
    .mul(radiusTimesCosine)
    .sub(radius.mul(radius))
    .add(model.topRadiusKilometers ** 2)
    .toConst()
  const distanceToTop = radiusTimesCosine.negate().sub(model.safeSqrt(discriminant)).toConst()

  // From space, start at the top of the atmosphere.
  If(discriminant.greaterThanEqual(0).and(distanceToTop.greaterThan(0)), () => {
    camera.addAssign(viewDirection.mul(distanceToTop))
    radius.assign(model.topRadiusKilometers)
    radiusTimesCosine.addAssign(distanceToTop)
  })

  return { radius, radiusTimesCosine }
}

/**
 * `AtmosphereModel.getSkyRadiance`: the sky along a ray to infinity, and the transmittance along it.
 *
 * @internal
 */
export const skyRadiance = (steps: SkyRadianceSteps, textures: AtmosphereTextureSet, ray: SkyRay, viewCamera: boolean): RadianceAndTransmittance => {
  const { model } = steps
  const { cameraPosition, viewDirection, sunDirection } = ray
  const cameraRadius = cameraPosition.length().toConst()
  const camera = cameraPosition.mul(max(cameraRadius, model.bottomRadiusKilometers + 1e-4).div(cameraRadius)).toVar()
  const { radius, radiusTimesCosine } = enterAtmosphere(model, camera, viewDirection)
  const missesAtmosphere = radius.greaterThan(model.topRadiusKilometers + 1e-3)

  let coordinates = steps.viewCoordinates({ camera, radius, radiusTimesCosine, viewDirection }, sunDirection)

  if (viewCamera) {
    const underGround = cameraRadius.lessThan(model.bottomRadiusKilometers + 1e-4)

    coordinates = {
      ...coordinates,
      viewZenithCosine: select(underGround, max(coordinates.viewZenithCosine, 0), coordinates.viewZenithCosine),
      rayIntersectsGround: coordinates.rayIntersectsGround.and(underGround.not()),
    }
  }

  const transmittance = select(
    coordinates.rayIntersectsGround,
    vec3(0),
    model.getTransmittanceToTopAtmosphereBoundary(textures.transmittance, radius, coordinates.viewZenithCosine),
  )
  const { rayleigh, mie } = steps.getCombinedScattering(textures.scattering, coordinates)
  const radiance = steps.applyPhaseFunctions(rayleigh, mie, coordinates.viewSunCosine)

  return {
    radiance: select(missesAtmosphere, vec3(0), radiance),
    transmittance: select(missesAtmosphere, vec3(1), transmittance),
  }
}

/**
 * `AtmosphereModel.getSkyRadianceToPoint`: the light scattered between a camera and a point, and the transmittance.
 *
 * @internal
 */
export const skyRadianceToPoint = (
  steps: SkyRadianceSteps,
  textures: AtmosphereTextureSet,
  pointPosition: Vec3Node,
  ray: Omit<SkyRay, 'viewDirection'>,
): SkyRadianceToPoint => {
  const { model } = steps
  const camera = steps.clampToGround(ray.cameraPosition).toVar()
  const point = steps.clampToGround(pointPosition).toConst()
  const offset = point.sub(camera).toConst()
  // Not `normalize`: a point within half a metre of the camera (a cloud around it) rounds onto it, and 0 / 0 drew black dots.
  const viewDirection = offset.div(max(offset.length(), 1e-6)).toConst()
  const { radius, radiusTimesCosine } = enterAtmosphere(model, camera, viewDirection)
  // Between two points in space beside the Earth (an arc, a satellite): no air, where the lookups would clamp to some.
  const missesAtmosphere = radius.greaterThan(model.topRadiusKilometers + 1e-3)

  const coordinates = steps.viewCoordinates({ camera, radius, radiusTimesCosine, viewDirection }, ray.sunDirection)
  const { viewZenithCosine, rayIntersectsGround } = coordinates
  // Behind the camera's entry point (a point in space beyond the atmosphere): nothing in between.
  const reached = max(point.sub(camera).dot(viewDirection), 0).toConst()
  // The sea at the horizon can lie a little under the model's sphere: the lookups hold only up to where the ray meets the
  // ground, at the latest where it runs level. Beyond, they gave speckles just below the horizon.
  const distance = select(rayIntersectsGround, min(reached, radius.mul(viewZenithCosine).negate()), reached).toConst()

  const transmittance = model.getTransmittance(textures.transmittance, { radius, viewZenithCosine, distance, rayIntersectsGround }).toConst()
  const pointRadius = model.radiusAlongRay(radius, viewZenithCosine, distance).toConst()
  const pointViewZenithCosine = model.clampCosine(radius.mul(viewZenithCosine).add(distance).div(pointRadius)).toConst()
  // The scattering lookups are all that depends on the light: a second source (the Moon) reuses the transmittance.
  const radianceFromCoordinates = (light: ScatteringCoordinates): Vec3Node => {
    const atCamera = steps.getCombinedScattering(textures.scattering, light)
    const atPoint = steps.getCombinedScattering(textures.scattering, {
      radius: pointRadius,
      viewZenithCosine: pointViewZenithCosine,
      sunZenithCosine: model.clampCosine(radius.mul(light.sunZenithCosine).add(distance.mul(light.viewSunCosine)).div(pointRadius)),
      viewSunCosine: light.viewSunCosine,
      rayIntersectsGround,
    })
    const rayleigh = max(atCamera.combined.rgb.sub(transmittance.mul(atPoint.combined.rgb)), vec3(0)).toConst()
    const mieRed = max(atCamera.combined.a.sub(transmittance.r.mul(atPoint.combined.a)), 0)
    // As Bruneton: extrapolate single Mie from the difference, then fade it with the sun below the horizon
    // to hide artefacts.
    const mie = steps.extrapolatedSingleMieScattering(vec4(rayleigh, mieRed)).mul(smoothstep(0, 0.01, light.sunZenithCosine))

    return select(missesAtmosphere, vec3(0), steps.applyPhaseFunctions(rayleigh, mie, light.viewSunCosine))
  }

  return {
    radiance: radianceFromCoordinates(coordinates),
    transmittance: select(missesAtmosphere, vec3(1), transmittance),
    radianceFromLight: lightDirection => radianceFromCoordinates(steps.viewCoordinates({ camera, radius, radiusTimesCosine, viewDirection }, lightDirection)),
  }
}
