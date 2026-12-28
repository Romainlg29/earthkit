import type { Node } from 'three/webgpu'
import { If, Loop, dot, float, max, min, mix, pow, saturate, select, smoothstep, sqrt, vec3 } from 'three/tsl'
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
} from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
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
/** How many heights of the clouds a low sun's rays are met at, and the way along the ground among them, kilometres, from which they spread in full. */
const SHADOW_HEIGHTS = 8
const SHADOW_SPREAD_KILOMETERS = 4
/** How many clouds a ray may meet on its way among them, for the average shade: fitted to rays through the cells. */
const SHADOW_CLOUDS_PER_KILOMETER = 0.25
const SHADOW_MOST_CLOUDS = 4.5

/** Where a ray towards the light meets the middle of the layer, the way up there, and how wide the shadow's texel is. */
interface CloudShadowRay {
  point: Node<'vec3'>
  up: Node<'vec3'>
  lightDirection: Node<'vec3'>
  footprintKilometers: Node<'float'>
}

/**
 * The share of the direct light the clouds let through to the ground along a ray: under each heaped cloud the volume draws, where the
 * sheet's field covers its core in full; the sheet's where the volume is off, in a sheet and in placed storms.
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
    .mul(shading.volumeRangeKilometers.greaterThan(0).select(1, 0))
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
    const density = heapedShadowDensity(shading, ray, { heaping, slant, top, travelKilometers, localCoverage })

    shade.assign(float(1).sub(transmittanceOf(density)))
  })
  If(resolved.lessThan(1), () => {
    const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
    const { coverage } = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const cloudsMet = min(travelKilometers.mul(SHADOW_CLOUDS_PER_KILOMETER).add(1), SHADOW_MOST_CLOUDS)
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
  travelKilometers: Node<'float'>
  localCoverage: Node<'float'>
}

/**
 * The density of the single clouds' shadow. A high sun meets the clouds once, at half their height; a low one's ray travels for kilometres
 * among them, over the low ones and into the towers, so it is met at several heights. Why: docs/spike/SPIKE.md, "Clouds: a shadow for each cloud".
 */
const heapedShadowDensity = (shading: CloudShading, ray: CloudShadowRay, inputs: HeapedShadowInputs): Node<'float'> => {
  const { heaping, slant, top, travelKilometers, localCoverage } = inputs
  const spread = smoothstep(SHADOW_SPREAD_KILOMETERS / 4, SHADOW_SPREAD_KILOMETERS, travelKilometers).toConst()
  const heights = select(spread.greaterThan(0), SHADOW_HEIGHTS, 1).toInt()
  const heightAt = (index: Node<'float'>): Node<'float'> => {
    return top.mul(mix(float(0.5), index.add(0.5).div(SHADOW_HEIGHTS), spread)).toConst() as unknown as Node<'float'>
  }
  const lowestTop = mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), saturate(heaping.mul(2).sub(1))).toConst()
  const noise = float(0).toVar()
  const deepest = float(0).toVar()

  Loop({ start: 0, end: heights, type: 'int', condition: '<' }, ({ i }) => {
    const index = i as unknown as Node<'int'>

    // The clouds' noise varies over kilometres: two heights share one reading, between them.
    If(index.mod(2).equal(0), () => {
      const between = metAt(shading, ray, { height: heightAt(index.toFloat().add(0.5) as unknown as Node<'float'>), slant })

      noise.assign(shading.cloudNoiseValue(shading.driftedPoint(between), ray.footprintKilometers, VOLUME_CLOUD_OCTAVES).value)
    })

    const height = heightAt(index.toFloat() as unknown as Node<'float'>)
    const drifted = shading.driftedPoint(metAt(shading, ray, { height, slant }))
    const envelope = shading.volumeEnvelope(drifted, noise as unknown as Node<'float'>, localCoverage, heaping)
    const strength = heapedStrength(
      {
        textures: cloudNoiseTextures(),
        noisePoint: drifted.add(vec3(shading.seedOffset.zxy).mul(VOLUME_SHAPE_TILE_KILOMETERS)) as unknown as Node<'vec3'>,
        height,
        evolving: vec3(0, 0, shading.evolution.mul(VOLUME_EVOLUTION_SHARE)) as unknown as Node<'vec3'>,
        thicknessKilometers: shading.thicknessKilometers,
      },
      envelope,
    )
    // How far inside a cloud its top stands at this height: `heapedDensity`'s rise turned round.
    const rise = saturate(height.div(envelope.top).sub(lowestTop).div(float(1).sub(lowestTop)))
    const inside = float(3)
      .sub(sqrt(float(9).sub(rise.mul(8))))
      .mul(0.5)
    const depth = smoothstep(0, SHADOW_SOFTNESS, strength.sub(inside.mul(spread)))

    deepest.assign(max(deepest, depth.mul(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0))))
  })

  return deepest.mul(SHADOW_DENSITY) as unknown as Node<'float'>
}
