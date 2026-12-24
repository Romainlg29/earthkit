import type { Node } from 'three/webgpu'
import { If, Loop, exp, dot, float, max, saturate, select, vec3 } from 'three/tsl'
import {
  SMALLEST_OCTAVE_PIXELS,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_EXTINCTION_SCALE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_SMALLEST_COVERAGE,
  heapedTop,
} from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import { cloudNoiseTextures } from './noise.js'

/** Steps through the layer's height: a cumulus is several of them tall, and the sky layer map has few texels. */
const REFLECTION_COVER_STEPS = 8

/** A ray of the sky layer map through the layer. @internal */
export interface ReflectionCoverRay {
  /** Where the ray meets the layer's mid-height shell, ECEF, kilometres. */
  point: Node<'vec3'>
  direction: Node<'vec3'>
  /** The cosine between the ray and the up there. */
  incidence: Node<'float'>
  footprintKilometers: Node<'float'>
}

/**
 * How opaque the volumetric clouds are along a ray, and how deep upwards (on the flat layer's scale, which lights them): the single clouds the view draws, with the sky between them, where
 * the flat layer covers a cumulus field's core in full. Why: docs/spike/SPIKE.md, "Clouds: the gaps the sea mirrors".
 *
 * @internal
 */
export const volumeReflectionCover = (shading: CloudShading, ray: ReflectionCoverRay): { opacity: Node<'float'>; opticalDepth: Node<'float'> } => {
  const { point, direction, incidence } = ray
  const textures = cloudNoiseTextures()
  const chordKilometers = shading.thicknessKilometers.div(incidence).toConst()
  const stepKilometers = chordKilometers.div(REFLECTION_COVER_STEPS).toConst()
  const footprintKilometers = max(ray.footprintKilometers, stepKilometers.div(SMALLEST_OCTAVE_PIXELS)).toConst() as unknown as Node<'float'>
  // The weather and the clouds' type change over hundreds of kilometres: once a ray is enough.
  const middle = shading.driftedPoint(point)
  const localCoverage = shading.localCoverage(point, middle, footprintKilometers).toConst() as unknown as Node<'float'>
  const heaping = shading.heaping(middle, footprintKilometers).toConst() as unknown as Node<'float'>
  // Upwards along the ray, whichever way it goes.
  const driftedDirection = shading.driftedPoint(direction.mul(select(dot(direction, point).lessThan(0), float(-1), float(1))) as unknown as Node<'vec3'>)
  const depth = float(0).toVar()

  Loop(REFLECTION_COVER_STEPS, ({ i }) => {
    // A constant before the noise reads: their loops count with an `i` of their own.
    const height = float(i).add(0.5).div(REFLECTION_COVER_STEPS).toConst() as unknown as Node<'float'>
    const drifted = middle.add(driftedDirection.mul(height.sub(0.5).mul(chordKilometers))).toConst() as unknown as Node<'vec3'>
    const { value: noise } = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES)
    const envelope = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const noisePoint = drifted.add(vec3(shading.seedOffset.zxy).mul(VOLUME_SHAPE_TILE_KILOMETERS)).toConst() as unknown as Node<'vec3'>

    // The view's march reads the same columns only (`CloudMarch.volumeSample`): thinner ones would mirror clouds it does not draw.
    If(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).and(envelope.top.greaterThan(height)), () => {
      depth.addAssign(saturate(shading.cloudAt(textures, { noisePoint, height, footprintKilometers }, envelope)))
    })
  })
  const viewDepth = depth
    .mul(stepKilometers)
    .mul(shading.volumeExtinction.div(heapedTop(heaping)))
    .toConst()

  return {
    opacity: float(1).sub(exp(viewDepth.negate())).toConst() as unknown as Node<'float'>,
    opticalDepth: viewDepth.mul(incidence).div(VOLUME_EXTINCTION_SCALE).toConst() as unknown as Node<'float'>,
  }
}
