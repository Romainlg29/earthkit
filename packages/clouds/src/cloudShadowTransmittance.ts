import type { Node } from 'three/webgpu'
import { If, dot, float, max, mix, pow, saturate, smoothstep, vec3 } from 'three/tsl'
import {
  HEAPED_CELL_TILE_KILOMETERS,
  NOISE_FADE_TILE_SHARE,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_EVOLUTION_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_SMALLEST_COVERAGE,
  diffuseTransmittance,
  heapedTop,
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
    // Low clouds stand under the layer's middle: met there, a slanted sun would drop their shadows beside them.
    const height = heapedTop(heaping).mul(0.5).toConst()
    const lowered = shading.thicknessKilometers.mul(float(0.5).sub(height)).div(max(sunSine, LOWEST_SUN_SINE))
    const middle = point.sub(lightDirection.mul(lowered)).toConst() as unknown as Node<'vec3'>
    const drifted = shading.driftedPoint(middle)
    const localCoverage = shading.localCoverage(middle, drifted, footprintKilometers)
    const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
    const envelope = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const shade = heapedShade(shading, { drifted, height, footprintKilometers, envelope } as HeapedShadowPoint, transmittanceOf)

    transmittance.assign(mix(transmittance, float(1).sub(shade), heapedShare))
  })

  return transmittance as unknown as Node<'float'>
}

interface HeapedShadowPoint {
  drifted: Node<'vec3'>
  height: Node<'float'>
  footprintKilometers: Node<'float'>
  envelope: CloudEnvelope
}

/**
 * The share of the light the heaped clouds hold back: that of the single cloud over the point or, where the texel is too wide to hold one,
 * the average over the clouds and the gaps, so the ground is about as bright on either side of the line where the map's two cascades meet.
 */
const heapedShade = (
  shading: CloudShading,
  { drifted, height, footprintKilometers, envelope }: HeapedShadowPoint,
  transmittanceOf: (density: Node<'float'>) => Node<'float'>,
): Node<'float'> => {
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
  const single = float(1).sub(transmittanceOf(smoothstep(0, SHADOW_SOFTNESS, strength).mul(SHADOW_DENSITY) as unknown as Node<'float'>))
  const average = float(1)
    .sub(transmittanceOf(float(SHADOW_DENSITY) as unknown as Node<'float'>))
    .mul(saturate(envelope.coverage.sub(SHADOW_RIM_COVERAGE)))
  const resolved = saturate(
    float(HEAPED_CELL_TILE_KILOMETERS * NOISE_FADE_TILE_SHARE)
      .div(footprintKilometers)
      .sub(1),
  )

  return mix(average, single, resolved).mul(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0)) as unknown as Node<'float'>
}
