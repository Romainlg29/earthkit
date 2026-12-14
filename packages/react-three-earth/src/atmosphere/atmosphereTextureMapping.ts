// Ported to TSL from Eric Bruneton's "Precomputed Atmospheric Scattering: a New Implementation" (2017), functions.glsl
// (texture mappings), https://github.com/ebruneton/precomputed_atmospheric_scattering. Copyright (c) 2017 Eric Bruneton,
// BSD 3-Clause, notice in THIRD_PARTY_NOTICES.md. The lookup textures' coordinates, for `AtmosphereModel`.

import type { Texture } from 'three'
import { clamp, float, floor, int, ivec2, min, mix, mod, select, sqrt, texture, textureLoad, vec2, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { AtmosphereModel, ScatteringCoordinates } from './AtmosphereModel.js'

type FloatNode = Node<'float'>
type Vec2Node = Node<'vec2'>
type Vec3Node = Node<'vec3'>
type Vec4Node = Node<'vec4'>

/** What the scattering texture's mapping reads besides the model's public members. */
export interface ScatteringMapping {
  /** Distance from the bottom to the top boundary along a horizontal ray at the ground. */
  horizon: number
  /** The sun zenith mapping's limit: the unit distance of the lowest sun the texture holds. */
  sunZenithLimitUnit: number
  /** The model's non-linear sun zenith mapping (`AtmosphereModel.sunZenithCoordinate`). */
  sunZenithCoordinate: (sunZenithCosine: FloatNode) => FloatNode
}

/** Transmittance texture coordinates of (radius, view zenith cosine). */
export const transmittanceTextureUv = (model: AtmosphereModel, horizon: number, radius: FloatNode, viewZenithCosine: FloatNode): Vec2Node => {
  const size = model.parameters.textureSizesTexels.transmittance
  const rho = model.safeSqrt(radius.mul(radius).sub(model.bottomRadiusKilometers ** 2)).toConst()
  const distance = model.distanceToTopAtmosphereBoundary(radius, viewZenithCosine)
  const minimumDistance = float(model.topRadiusKilometers).sub(radius)
  const maximumDistance = rho.add(horizon)
  const viewZenithUnit = distance.sub(minimumDistance).div(maximumDistance.sub(minimumDistance))
  const radiusUnit = rho.div(horizon)

  return vec2(model.textureCoordinateFromUnitRange(viewZenithUnit, size.x), model.textureCoordinateFromUnitRange(radiusUnit, size.y))
}

/** Inverse of `transmittanceTextureUv`. */
export const transmittanceRadiusAndCosine = (model: AtmosphereModel, horizon: number, uv: Vec2Node): { radius: FloatNode; viewZenithCosine: FloatNode } => {
  const size = model.parameters.textureSizesTexels.transmittance
  const viewZenithUnit = model.unitRangeFromTextureCoordinate(uv.x, size.x)
  const radiusUnit = model.unitRangeFromTextureCoordinate(uv.y, size.y)
  const rho = radiusUnit.mul(horizon).toConst()
  const radius = sqrt(rho.mul(rho).add(model.bottomRadiusKilometers ** 2)).toConst()
  const minimumDistance = float(model.topRadiusKilometers).sub(radius)
  const maximumDistance = rho.add(horizon)
  const distance = minimumDistance.add(viewZenithUnit.mul(maximumDistance.sub(minimumDistance))).toConst()
  const cosine = float(horizon ** 2)
    .sub(rho.mul(rho))
    .sub(distance.mul(distance))
    .div(radius.mul(distance).mul(2))
  const viewZenithCosine = select(distance.equal(0), float(1), model.clampCosine(cosine))

  return { radius, viewZenithCosine }
}

/** 4D scattering texture coordinates (view-sun, sun zenith, view zenith, altitude) of a view ray. */
export const scatteringTextureUvwz = (model: AtmosphereModel, mapping: ScatteringMapping, coordinates: ScatteringCoordinates): Vec4Node => {
  const { radius, viewZenithCosine, sunZenithCosine, viewSunCosine, rayIntersectsGround } = coordinates
  const sizes = model.parameters.textureSizesTexels
  const { horizon } = mapping
  const rho = model.safeSqrt(radius.mul(radius).sub(model.bottomRadiusKilometers ** 2)).toConst()
  const radiusCoordinate = model.textureCoordinateFromUnitRange(rho.div(horizon), sizes.scatteringAltitude)

  const radiusTimesCosine = radius.mul(viewZenithCosine).toConst()
  const discriminant = radiusTimesCosine
    .mul(radiusTimesCosine)
    .sub(radius.mul(radius))
    .add(model.bottomRadiusKilometers ** 2)
    .toConst()
  const halfViewSize = sizes.scatteringViewZenith / 2

  // Rays hitting the ground use the lower half of the texture, from the ground distance.
  const groundDistance = radiusTimesCosine.negate().sub(model.safeSqrt(discriminant))
  const groundMinimum = radius.sub(model.bottomRadiusKilometers).toConst()
  const groundMaximum = rho
  const groundUnit = select(groundMaximum.equal(groundMinimum), float(0), groundDistance.sub(groundMinimum).div(groundMaximum.sub(groundMinimum)))
  const groundCoordinate = float(0.5).sub(model.textureCoordinateFromUnitRange(groundUnit, halfViewSize).mul(0.5))

  // Other rays use the upper half, from the distance to the top boundary.
  const topDistance = radiusTimesCosine.negate().add(model.safeSqrt(discriminant.add(horizon ** 2)))
  const topMinimum = float(model.topRadiusKilometers).sub(radius).toConst()
  const topMaximum = rho.add(horizon)
  const topUnit = topDistance.sub(topMinimum).div(topMaximum.sub(topMinimum))
  const topCoordinate = float(0.5).add(model.textureCoordinateFromUnitRange(topUnit, halfViewSize).mul(0.5))

  const viewCoordinate = select(rayIntersectsGround, groundCoordinate, topCoordinate)

  const sunCoordinate = mapping.sunZenithCoordinate(sunZenithCosine)
  const viewSunCoordinate = viewSunCosine.add(1).mul(0.5)

  return vec4(viewSunCoordinate, sunCoordinate, viewCoordinate, radiusCoordinate)
}

/** The view zenith cosine and whether the ray meets the ground, from the view zenith coordinate. */
const viewZenithFromCoordinate = (model: AtmosphereModel, horizon: number, { rho, radius }: { rho: FloatNode; radius: FloatNode }, coordinate: FloatNode) => {
  const halfViewSize = model.parameters.textureSizesTexels.scatteringViewZenith / 2
  const rayIntersectsGround = coordinate.lessThan(0.5)
  const groundMinimum = radius.sub(model.bottomRadiusKilometers).toConst()
  const groundDistance = groundMinimum
    .add(rho.sub(groundMinimum).mul(model.unitRangeFromTextureCoordinate(float(1).sub(coordinate.mul(2)), halfViewSize)))
    .toConst()
  const groundCosine = select(
    groundDistance.equal(0),
    float(-1),
    model.clampCosine(rho.mul(rho).add(groundDistance.mul(groundDistance)).div(radius.mul(groundDistance).mul(2)).negate()),
  )

  const topMinimum = float(model.topRadiusKilometers).sub(radius).toConst()
  const topMaximum = rho.add(horizon)
  const topDistance = topMinimum.add(topMaximum.sub(topMinimum).mul(model.unitRangeFromTextureCoordinate(coordinate.mul(2).sub(1), halfViewSize))).toConst()
  const topCosine = select(
    topDistance.equal(0),
    float(1),
    model.clampCosine(
      float(horizon ** 2)
        .sub(rho.mul(rho))
        .sub(topDistance.mul(topDistance))
        .div(radius.mul(topDistance).mul(2)),
    ),
  )

  return { rayIntersectsGround, viewZenithCosine: select(rayIntersectsGround, groundCosine, topCosine).toConst() }
}

/** Inverse of `scatteringTextureUvwz`. */
export const scatteringCoordinatesFromUvwz = (model: AtmosphereModel, mapping: ScatteringMapping, uvwz: Vec4Node): ScatteringCoordinates => {
  const sizes = model.parameters.textureSizesTexels
  const { bottomRadiusKilometers, topRadiusKilometers } = model
  const { horizon, sunZenithLimitUnit: limitUnit } = mapping

  const rho = model.unitRangeFromTextureCoordinate(uvwz.w, sizes.scatteringAltitude).mul(horizon).toConst()
  const radius = sqrt(rho.mul(rho).add(bottomRadiusKilometers ** 2)).toConst()
  const { rayIntersectsGround, viewZenithCosine } = viewZenithFromCoordinate(model, horizon, { rho, radius }, uvwz.z)

  const sunUnit = model.unitRangeFromTextureCoordinate(uvwz.y, sizes.scatteringSunZenith).toConst()
  const minimumDistance = topRadiusKilometers - bottomRadiusKilometers
  const maximumDistance = horizon
  const distanceUnit = float(limitUnit).sub(sunUnit.mul(limitUnit)).div(sunUnit.mul(limitUnit).add(1))
  const sunDistance = min(distanceUnit, limitUnit)
    .mul(maximumDistance - minimumDistance)
    .add(minimumDistance)
    .toConst()
  const sunZenithCosine = select(
    sunDistance.equal(0),
    float(1),
    model.clampCosine(
      float(horizon ** 2)
        .sub(sunDistance.mul(sunDistance))
        .div(sunDistance.mul(2 * bottomRadiusKilometers)),
    ),
  ).toConst()

  const viewSunCosine = model.clampCosine(uvwz.x.mul(2).sub(1))

  return { radius, viewZenithCosine, sunZenithCosine, viewSunCosine, rayIntersectsGround }
}

/** Coordinates of the scattering texel being rendered, from its fragment coordinate (x, y in pixels, z the slice + 0.5). */
export const scatteringCoordinatesFromFragment = (model: AtmosphereModel, fragmentCoordinate: Vec3Node): ScatteringCoordinates => {
  const sizes = model.parameters.textureSizesTexels
  const sunSize = sizes.scatteringSunZenith
  const viewSunIndex = floor(fragmentCoordinate.x.div(sunSize))
  const sunIndex = mod(fragmentCoordinate.x, sunSize)
  const uvwz = vec4(viewSunIndex, sunIndex, fragmentCoordinate.y, fragmentCoordinate.z).div(
    vec4(sizes.scatteringViewSunAngle - 1, sunSize, sizes.scatteringViewZenith, sizes.scatteringAltitude),
  )
  const coordinates = model.coordinatesFromScatteringTextureUvwz(uvwz)
  // Keep the view-sun angle consistent with the two zenith angles.
  const { viewZenithCosine: mu, sunZenithCosine: muS } = coordinates
  const spread = sqrt(
    float(1)
      .sub(mu.mul(mu))
      .mul(float(1).sub(muS.mul(muS))),
  ).toConst()
  const product = mu.mul(muS).toConst()

  return { ...coordinates, viewSunCosine: clamp(coordinates.viewSunCosine, product.sub(spread), product.add(spread)).toConst() }
}

/** Irradiance texture coordinates of (radius, sun zenith cosine). */
export const irradianceTextureUv = (model: AtmosphereModel, radius: FloatNode, sunZenithCosine: FloatNode): Vec2Node => {
  const size = model.parameters.textureSizesTexels.irradiance
  const radiusUnit = radius.sub(model.bottomRadiusKilometers).div(model.topRadiusKilometers - model.bottomRadiusKilometers)
  const sunUnit = sunZenithCosine.mul(0.5).add(0.5)

  return vec2(model.textureCoordinateFromUnitRange(sunUnit, size.x), model.textureCoordinateFromUnitRange(radiusUnit, size.y))
}

/** Inverse of `irradianceTextureUv`. */
export const irradianceRadiusAndSunCosine = (model: AtmosphereModel, uv: Vec2Node): { radius: FloatNode; sunZenithCosine: FloatNode } => {
  const size = model.parameters.textureSizesTexels.irradiance
  const sunUnit = model.unitRangeFromTextureCoordinate(uv.x, size.x)
  const radiusUnit = model.unitRangeFromTextureCoordinate(uv.y, size.y)

  return {
    radius: radiusUnit
      .mul(model.topRadiusKilometers - model.bottomRadiusKilometers)
      .add(model.bottomRadiusKilometers)
      .toConst(),
    sunZenithCosine: model.clampCosine(sunUnit.mul(2).sub(1)).toConst(),
  }
}

/** Bilinear sample of a 32-bit float 2D texture: one filtered fetch with `hardwareFiltering`, else four loads mixed by hand. */
export const sampleTextureBilinear = (source: Texture, uv: Vec2Node, size: { x: number; y: number }, hardwareFiltering: boolean): Vec4Node => {
  if (hardwareFiltering) return texture(source, uv).level(float(0))

  const texel = uv.mul(vec2(size.x, size.y)).sub(0.5).toConst()
  const base = floor(texel).toConst()
  const fraction = texel.sub(base).toConst()
  const last = vec2(size.x - 1, size.y - 1)
  const lower = clamp(base, vec2(0), last).toConst()
  const upper = clamp(base.add(1), vec2(0), last).toConst()
  const load = (x: FloatNode, y: FloatNode): Vec4Node => textureLoad(source, ivec2(int(x), int(y)), 0)
  const bottom = mix(load(lower.x, lower.y), load(upper.x, lower.y), fraction.x)
  const top = mix(load(lower.x, upper.y), load(upper.x, upper.y), fraction.x)

  return mix(bottom, top, fraction.y)
}
