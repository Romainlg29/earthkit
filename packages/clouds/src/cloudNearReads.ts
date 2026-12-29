import type { Node } from 'three/webgpu'
import { abs, dot, float, max, min, mix, saturate, select, sqrt } from 'three/tsl'
import { type CloudEnvelope, CUMULUS_LOWEST_TOP, HEAPED_FLANK_DENSITY, STRATOCUMULUS_LOWEST_TOP, VOLUME_BASE_LIFT } from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import { heapedCellTop } from './cloudVolumeShape.js'

/** How fast a cell's strength may change per kilometre across the ground (the cells' texture: 1.1 on average, 2.8 in 99 % of it), and up. */
const STRENGTH_GRADIENT_PER_KILOMETER = 1
const STRENGTH_RISE_PER_KILOMETER = 0.5
/** How much farther than that a step goes: more skips the cells' thin parts, less leaves grazing rays short of the clouds. */
const STEP_STRIDE = 1.2
const SMALLEST_STEP_KILOMETERS = 0.2

/** The most a step comes down at once, as a share of the tallest cells' height: a steep ray reads their heads, then lower. */
const NEAR_LAYER_MOST_DESCENT = 0.45
/** How fast a cell's strength changes across the ground, per kilometre, for a pixel's blur. */
const STRENGTH_PER_KILOMETER = 0.7
/** The most a pixel blurs a cell's edge, in its strength: past it, the pixel spans much of a cell, and a wider edge would thin the cover. */
const MOST_BLUR = 0.5

/**
 * The least strength (`heapedStrength`) a heaped cell needs to stand at `height` (a share of the thickness) under the clouds' `top`, at
 * `cumulus` 0 to 1 (`heapedCellTop`): above its base and under its head. A ray is inside a cloud where it reads more.
 *
 * The CPU copy of `requiredStrength`, for the tests: change both.
 *
 * @internal
 */
export const nearLayerRequiredStrength = (height: number, top: number, cumulus: number): number => {
  const lowest = STRATOCUMULUS_LOWEST_TOP + (CUMULUS_LOWEST_TOP - STRATOCUMULUS_LOWEST_TOP) * cumulus
  const rising = Math.min(Math.max((height / top - lowest) / (1 - lowest), 0), 1)

  return Math.max((3 - Math.sqrt(9 - 8 * rising)) / 2, 1 - height / (top * VOLUME_BASE_LIFT))
}

/**
 * How far the near layer steps from a read `margin` short of a cloud's strength (negative), kilometres, at the cosine `along` between the
 * ray and the up there, where the strength needed grows by `growthPerKilometer` up: about as far as a cell can come nearer, and coming
 * down, no more than `NEAR_LAYER_MOST_DESCENT` of the tallest cells' `reachKilometers` at once, so a steep ray reads their heads and bases.
 *
 * The CPU copy of `stepKilometers`, for the tests: change both.
 *
 * @internal
 */
export const nearLayerStepKilometers = (margin: number, along: number, growthPerKilometer: number, reachKilometers: number): number => {
  const climbing = along >= 0
  const rise = climbing ? STRENGTH_RISE_PER_KILOMETER : Math.max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER)
  const rate = STRENGTH_GRADIENT_PER_KILOMETER * Math.sqrt(Math.max(1 - along * along, 0)) + Math.abs(along) * rise
  const step = Math.max(-margin / Math.max(rate, 1e-3), SMALLEST_STEP_KILOMETERS) * STEP_STRIDE

  return climbing ? step : Math.min(step, (NEAR_LAYER_MOST_DESCENT * reachKilometers) / Math.max(-along, 1e-3))
}

/**
 * How much of a heaped cloud's edge covers a pixel at a `margin` over the strength its height needs (`nearLayerRequiredStrength`), when the
 * strength changes by `blur` across the pixel: the volume's flank (full at `1 / HEAPED_FLANK_DENSITY`) up close, spread evenly about the
 * edge farther, so the cover stays the cells'. The shader's copies are in `traceClouds` and `insideAt`: change all.
 *
 * @internal
 */
export const nearLayerEdge = (margin: number, blur: number): number => {
  return Math.min(Math.max((margin + blur) / (1 / HEAPED_FLANK_DENSITY + 2 * blur), 0), 1)
}

/**
 * A read of the ray: where, how high in the layer (a share of its thickness), the up there and the cosine to it, the pixel's blur.
 *
 * @internal
 */
export interface NearRead {
  point: Node<'vec3'>
  drifted: Node<'vec3'>
  height: Node<'float'>
  up: Node<'vec3'>
  along: Node<'float'>
  blur: Node<'float'>
}

/**
 * A ray the near layer reads.
 *
 * @internal
 */
export interface NearRay {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  pixelPerKilometer: Node<'float'>
}

/**
 * A heaped cell's top at a strength under `envelope`.
 *
 * @internal
 */
export const cellTopAt = (strength: Node<'float'>, { top, heaping }: CloudEnvelope): Node<'float'> => {
  return heapedCellTop(saturate(strength) as unknown as Node<'float'>, top, saturate(heaping.mul(2).sub(1)) as unknown as Node<'float'>)
}

/**
 * `nearLayerRequiredStrength` at a read, and how fast it grows per share of the thickness up there (negative by the bases): the shader's
 * copy, change both (`nearLayer.test.ts` checks the CPU one).
 *
 * @internal
 */
export const requiredStrength = (height: Node<'float'>, { top, heaping }: CloudEnvelope): { strength: Node<'float'>; growth: Node<'float'> } => {
  const lowest = mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), saturate(heaping.mul(2).sub(1)))
  const span = top.mul(float(1).sub(lowest)).toConst()
  const share = height.sub(top.mul(lowest)).div(span).toConst()
  const root = sqrt(float(9).sub(saturate(share).mul(8))).toConst()
  const headNeed = float(3).sub(root).mul(0.5)
  const baseLift = top.mul(VOLUME_BASE_LIFT).toConst()
  const baseNeed = float(1).sub(height.div(baseLift))
  const headGrowth = select(share.greaterThan(0).and(share.lessThan(1)), float(2).div(root.mul(span)), float(0))

  return {
    strength: max(headNeed, baseNeed).toConst() as unknown as Node<'float'>,
    growth: select(baseNeed.greaterThan(headNeed), float(-1).div(baseLift), headGrowth).toConst() as unknown as Node<'float'>,
  }
}

/**
 * `nearLayerStepKilometers` in the shader: change both (`nearLayer.test.ts` checks the CPU one).
 *
 * @internal
 */
export const stepKilometers = (
  margin: Node<'float'>,
  along: Node<'float'>,
  growthPerKilometer: Node<'float'>,
  reachKilometers: Node<'float'>,
): Node<'float'> => {
  const climbing = along.greaterThanEqual(0)
  const rise = select(climbing, float(STRENGTH_RISE_PER_KILOMETER), max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER))
  const rate = sqrt(max(float(1).sub(along.mul(along)), 0))
    .mul(STRENGTH_GRADIENT_PER_KILOMETER)
    .add(abs(along).mul(rise))
  const step = max(margin.negate().div(max(rate, 1e-3)), SMALLEST_STEP_KILOMETERS).mul(STEP_STRIDE)

  return select(climbing, step, min(step, reachKilometers.mul(NEAR_LAYER_MOST_DESCENT).div(max(along.negate(), 1e-3)))) as unknown as Node<'float'>
}

/**
 * A point's height above the base, as a share of the thickness: its distance from the centre less the base's radius in its direction.
 *
 * @internal
 */
export const heightAt = (shading: CloudShading, point: Node<'vec3'>): Node<'float'> => {
  const radius = point.length()

  return radius
    .sub(radius.div(point.mul(shading.inverseBaseRadii).length()))
    .div(shading.thicknessKilometers)
    .toConst() as unknown as Node<'float'>
}

/**
 * The read at `distanceKilometers` along the ray.
 *
 * @internal
 */
export const readAt = (shading: CloudShading, { cameraKilometers, direction, pixelPerKilometer }: NearRay, distanceKilometers: Node<'float'>): NearRead => {
  const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst() as unknown as Node<'vec3'>
  const up = point.mul(shading.inverseSquaredRadii).normalize().toConst()
  const along = dot(direction, up).toConst()
  // The pixel stretches along the ray as it grazes the layer: between its width and its length.
  const footprintKilometers = distanceKilometers.mul(pixelPerKilometer).div(max(abs(along), 0.02).sqrt())

  return {
    point,
    drifted: shading.driftedPoint(point),
    height: heightAt(shading, point),
    up,
    along,
    blur: min(footprintKilometers.mul(STRENGTH_PER_KILOMETER * 0.5), MOST_BLUR).toConst(),
  } as unknown as NearRead
}

/**
 * What the near layer reads a ray against.
 *
 * @internal
 */
export interface NearTrace {
  envelope: CloudEnvelope
  ray: NearRay
}
