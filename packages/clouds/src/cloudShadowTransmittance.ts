import type { Node } from 'three/webgpu'
import { Break, If, Loop, dot, float, max, min, mix, pow, saturate, smoothstep, sqrt, vec3 } from 'three/tsl'
import {
  CUMULUS_LOWEST_TOP,
  HEAPED_CELL_TILE_KILOMETERS,
  NOISE_FADE_TILE_SHARE,
  STRATOCUMULUS_LOWEST_TOP,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_EVOLUTION_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_SMALLEST_COVERAGE,
  diffuseTransmittance,
  heapedTop,
  loopBound,
} from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudEnvelope } from './cloudNodes.js'
import { heapedStrength } from './cloudVolumeShape.js'
import { cloudNoiseTextures } from './noise.js'

/** How far inside a heaped cloud its shadow is at its darkest, in the cells' strength: soft at the rim, where the cloud is low and thin. */
const SHADOW_SOFTNESS = 0.3
/** The density a heaped cloud's shadow is drawn with in its middle, against the sheet's densest. */
const SHADOW_DENSITY = 0.8
/** What the soft rims take off the clouds' cover when their shadows are averaged: 0.03 to 0.05 at optical depths of 10 to 40. */
const SHADOW_RIM_COVERAGE = 0.035
/** The lowest sun the shadows' height follows the clouds' for, as the sine of its elevation: lower, it would move them by tens of kilometres. */
const LOWEST_SUN_SINE = 0.1
/**
 * How many heights of the clouds a low sun's rays are met at, closer together lower down, and between which ways along the ground among
 * the clouds, kilometres, their shade takes over from that of one height (a sun under 37 degrees for a layer 1.5 km thick).
 */
const SHADOW_HEIGHTS = 8
const SHADOW_HEIGHTS_POWER = 1.5
const SHADOW_SPREAD_KILOMETERS: readonly [number, number] = [2, 4]

/** How many more clouds a ray meets for each kilometre of that way past the first ones, for the average shade: fitted to rays through the cells. */
/** @internal */
export const SHADOW_CLOUDS_PER_KILOMETER = 0.3
const SHADOW_ONE_CLOUD_KILOMETERS = 1

/** @internal */
export const SHADOW_MOST_CLOUDS = 4.5

/** Where a ray towards the light meets the middle of the layer, the way up there, and how wide the shadow's texel is. */
interface CloudShadowRay {
  point: Node<'vec3'>
  up: Node<'vec3'>
  lightDirection: Node<'vec3'>
  footprintKilometers: Node<'float'>
}

/**
 * The share of the direct light the clouds let through to the ground along a ray: under each heaped cloud the volume draws, where the
 * sheet's field covers its core in full (also while `'auto'` draws without it); the sheet's in a flat sheet and in placed storms.
 *
 * @internal
 */
export const cloudShadowTransmittance = (shading: CloudShading, ray: CloudShadowRay): Node<'float'> => {
  const { point, up, lightDirection, footprintKilometers } = ray
  const sunSine = dot(lightDirection, up).toConst()
  const transmittanceOf = (density: Node<'float'>): Node<'float'> => {
    return pow(
      diffuseTransmittance(density.mul(shading.maximumOpticalDepth).div(max(sunSine, 0.05)) as unknown as Node<'float'>),
      3,
    ) as unknown as Node<'float'>
  }
  const heaping = shading.heaping(shading.driftedPoint(point), footprintKilometers).toConst() as unknown as Node<'float'>
  const heapedShare = shading
    .heapedShare({ lumpiness: smoothstep(0, 0.5, heaping) as unknown as Node<'float'> })
    .mul(shading.volumeLookKilometers.greaterThan(0).select(1, 0))
    .toConst()
  const transmittance = float(1).toVar()

  If(heapedShare.lessThan(1), () => {
    transmittance.assign(transmittanceOf(shading.density(point, footprintKilometers)))
  })
  If(heapedShare.greaterThan(0), () => {
    transmittance.assign(mix(transmittance, float(1).sub(heapedShade(shading, ray, { heaping, sunSine, transmittanceOf })), heapedShare))
  })

  return transmittance as unknown as Node<'float'>
}

interface HeapedShade {
  heaping: Node<'float'>
  sunSine: Node<'float'>
  transmittanceOf: (density: Node<'float'>) => Node<'float'>
}

/**
 * The share of the light the heaped clouds hold back: that of the single clouds the ray meets or, where the texel is too wide to hold one,
 * the average over the clouds and the gaps, so the ground is about as bright on either side of the line where the map's two cascades meet.
 */
const heapedShade = (shading: CloudShading, ray: CloudShadowRay, { heaping, sunSine, transmittanceOf }: HeapedShade): Node<'float'> => {
  const { footprintKilometers } = ray
  const slant = max(sunSine, LOWEST_SUN_SINE).toConst() as unknown as Node<'float'>
  const top = heapedTop(heaping).toConst() as unknown as Node<'float'>
  const travelKilometers = top
    .mul(shading.thicknessKilometers)
    .mul(sqrt(max(float(1).sub(sunSine.mul(sunSine)), 0)))
    .div(slant)
    .toConst() as unknown as Node<'float'>
  const resolved = saturate(
    float(HEAPED_CELL_TILE_KILOMETERS * NOISE_FADE_TILE_SHARE)
      .div(footprintKilometers)
      .sub(1),
  ).toConst()
  const middle = metAt(shading, ray, { height: top.mul(0.5) as unknown as Node<'float'>, slant })
  const drifted = shading.driftedPoint(middle)
  const localCoverage = shading.localCoverage(middle, drifted, footprintKilometers).toConst() as unknown as Node<'float'>
  const shade = float(0).toVar()

  If(resolved.greaterThan(0), () => {
    const inputs = { heaping, slant, top, localCoverage }
    const spread = smoothstep(...SHADOW_SPREAD_KILOMETERS, travelKilometers).toConst()

    If(spread.lessThan(1), () => {
      shade.assign(float(1).sub(transmittanceOf(shadowDensityAtOneHeight(shading, ray, inputs))))
    })
    If(spread.greaterThan(0), () => {
      shade.assign(mix(shade, float(1).sub(transmittanceOf(shadowDensityAtHeights(shading, ray, inputs))), spread))
    })
  })
  If(resolved.lessThan(1), () => {
    const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
    const { coverage, top: cloudTop } = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const amongClouds = max(travelKilometers.mul(cloudTop.div(top)).sub(SHADOW_ONE_CLOUD_KILOMETERS), 0)
    const cloudsMet = min(amongClouds.mul(SHADOW_CLOUDS_PER_KILOMETER).add(1), SHADOW_MOST_CLOUDS)
    const average = float(1)
      .sub(transmittanceOf(float(SHADOW_DENSITY) as unknown as Node<'float'>))
      .mul(float(1).sub(pow(float(1).sub(saturate(coverage.sub(SHADOW_RIM_COVERAGE))), cloudsMet)))
      .mul(coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0))

    shade.assign(mix(average, shade, resolved))
  })

  return shade as unknown as Node<'float'>
}

/** Where the ray meets a height (a share of the layer): its point lies at the layer's middle, and low clouds stand under that. */
const metAt = (
  { thicknessKilometers }: CloudShading,
  { point, lightDirection }: CloudShadowRay,
  { height, slant }: { height: Node<'float'>; slant: Node<'float'> },
): Node<'vec3'> => {
  return point.sub(lightDirection.mul(thicknessKilometers.mul(float(0.5).sub(height)).div(slant))).toConst() as unknown as Node<'vec3'>
}

interface HeapedShadowInputs {
  heaping: Node<'float'>
  slant: Node<'float'>
  top: Node<'float'>
  localCoverage: Node<'float'>
}

/** The density of the single clouds' shadow under a high sun, whose ray stays in one cloud: met at half their height, whatever that cloud's own. */
const shadowDensityAtOneHeight = (shading: CloudShading, ray: CloudShadowRay, { heaping, slant, top, localCoverage }: HeapedShadowInputs): Node<'float'> => {
  const height = top.mul(0.5).toConst() as unknown as Node<'float'>
  const drifted = shading.driftedPoint(metAt(shading, ray, { height, slant }))
  const noise = shading.cloudNoiseValue(drifted, ray.footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
  const envelope = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)

  return shadowDepth(envelope, strengthAt(shading, { drifted, height }, envelope)).mul(SHADOW_DENSITY) as unknown as Node<'float'>
}

/**
 * The density of the single clouds' shadow under a low sun, whose ray travels for kilometres among them, over the low ones and into the
 * towers: that of the deepest cloud it meets. Why: docs/spike/SPIKE.md, "Clouds: a shadow for each cloud".
 */
const shadowDensityAtHeights = (shading: CloudShading, ray: CloudShadowRay, { heaping, slant, top, localCoverage }: HeapedShadowInputs): Node<'float'> => {
  const heightAt = (index: Node<'float'>): Node<'float'> => {
    return top.mul(pow(index.add(0.5).div(SHADOW_HEIGHTS), SHADOW_HEIGHTS_POWER)).toConst() as unknown as Node<'float'>
  }
  const lowestTop = mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), saturate(heaping.mul(2).sub(1))).toConst()
  const noise = float(0).toVar()
  const deepest = float(0).toVar()

  Loop({ start: 0, end: loopBound(SHADOW_HEIGHTS), type: 'int', condition: '<' }, ({ i }) => {
    const index = i as unknown as Node<'int'>

    // The clouds' noise varies over kilometres: two heights share one reading, between them.
    If(index.mod(2).equal(0), () => {
      const between = metAt(shading, ray, { height: heightAt(index.toFloat().add(0.5) as unknown as Node<'float'>), slant })

      noise.assign(shading.cloudNoiseValue(shading.driftedPoint(between), ray.footprintKilometers, VOLUME_CLOUD_OCTAVES).value)
    })

    const height = heightAt(index.toFloat() as unknown as Node<'float'>)
    const drifted = shading.driftedPoint(metAt(shading, ray, { height, slant }))
    const envelope = shading.volumeEnvelope(drifted, noise as unknown as Node<'float'>, localCoverage, heaping)
    // How far inside a cloud its top stands at this height: `heapedDensity`'s rise turned round.
    const rise = saturate(height.div(envelope.top).sub(lowestTop).div(float(1).sub(lowestTop)))
    const inside = float(3)
      .sub(sqrt(float(9).sub(rise.mul(8))))
      .mul(0.5)
    const strength = saturate(strengthAt(shading, { drifted, height }, envelope)).sub(inside) as unknown as Node<'float'>

    deepest.assign(max(deepest, shadowDepth(envelope, strength)))
    If(deepest.greaterThanEqual(1), () => {
      Break()
    })
  })

  return deepest.mul(SHADOW_DENSITY) as unknown as Node<'float'>
}

/**
 * How far inside a single cloud a point of the layer is, at a height (a share of the layer).
 *
 * @internal
 */
export const strengthAt = (
  shading: CloudShading,
  { drifted, height }: { drifted: Node<'vec3'>; height: Node<'float'> },
  envelope: CloudEnvelope,
): Node<'float'> => {
  return heapedStrength(
    {
      textures: cloudNoiseTextures(),
      noisePoint: drifted.add(vec3(shading.seedOffset.zxy).mul(VOLUME_SHAPE_TILE_KILOMETERS)) as unknown as Node<'vec3'>,
      height,
      evolving: vec3(0, 0, shading.evolution.mul(VOLUME_EVOLUTION_SHARE)) as unknown as Node<'vec3'>,
      thicknessKilometers: shading.thicknessKilometers,
    },
    envelope,
  )
}

/** How dark a cloud's shadow is that far inside it, 0 to 1: none where the volume draws no cloud. */
const shadowDepth = ({ coverage }: CloudEnvelope, strength: Node<'float'>): Node<'float'> => {
  return smoothstep(0, SHADOW_SOFTNESS, strength).mul(coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0)) as unknown as Node<'float'>
}
