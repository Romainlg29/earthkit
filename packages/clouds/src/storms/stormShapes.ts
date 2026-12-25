import type { Node } from 'three/webgpu'
import { dot, exp, float, max, min, saturate, select, sqrt, vec2 } from 'three/tsl'

import { EARTH_RADIUS_KILOMETERS } from '../cloudNodes.js'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

/**
 * The towers that lean on the main one, in shares of its radius and height: a line of younger ones, lower and lower upwind and to
 * one side (the flanking line), and the shoulder downwind that the rain falls from.
 */
const TURRETS = [
  { downwind: -0.75, across: 0.35, radius: 0.72, height: 0.7 },
  { downwind: -1.45, across: 0.75, radius: 0.55, height: 0.45 },
  { downwind: -2.05, across: 1, radius: 0.42, height: 0.27 },
  { downwind: 0.55, across: -0.6, radius: 0.7, height: 0.58 },
] as const

/**
 * How far from the foot the towers reach, of the main one's radius.
 *
 * @internal
 */
export const TOWERS_REACH = 2.75

/**
 * A storm as the shader reads it (`CloudStorms.pack`), kilometres.
 *
 * @internal
 */
export interface StormNodes {
  up: Vec3
  radius: Float
  foot: Vec3
  top: Float
  downwind: Vec3
  anvilDrift: Float
  anvilRadius: Float
  anvilTop: Float
  anvilThickness: Float
  rainDrift: Float
  strength: Float
  rain: Float
  billowRise: Float
  reach: Float
  crosswind: Vec3
}

/**
 * Where a ray enters and leaves an upright cylinder around a storm, of a radius and between two heights over its foot, kilometres; leaving first where it misses.
 *
 * @internal
 */
export const rayAgainst = (cameraKilometers: Vec3, direction: Vec3, storm: StormNodes) => {
  const offset = cameraKilometers.sub(storm.foot).toConst()
  const rise = dot(offset, storm.up).toConst()
  const climb = dot(direction, storm.up).toConst()
  const from = offset.sub(storm.up.mul(rise)).toConst()
  const along = direction.sub(storm.up.mul(climb)).toConst()
  // Straight up or down, the ray stays on one side; level, between the same heights.
  const squared = max(dot(along, along), 1e-9).toConst()
  const half = dot(from, along).toConst()
  const steepness = select(climb.abs().lessThan(1e-5), float(1e-5), climb).toConst()

  return (radius: Float, lowest: Float, highest: Float): { enter: Float; leave: Float } => {
    const discriminant = half
      .mul(half)
      .sub(squared.mul(dot(from, from).sub(radius.mul(radius))))
      .toConst()
    const root = sqrt(max(discriminant, 0)).toConst()
    // The heights over the plane at the foot: the Earth curves down from it by this much at the edge.
    const drop = radius.mul(radius).div(2 * EARTH_RADIUS_KILOMETERS)
    const low = lowest.sub(drop).sub(rise).div(steepness).toConst()
    const high = highest.sub(rise).div(steepness).toConst()

    return {
      enter: select(discriminant.greaterThan(0), max(half.negate().sub(root).div(squared), min(low, high)), float(1e9)),
      leave: min(root.sub(half).div(squared), max(low, high)),
    } as unknown as { enter: Float; leave: Float }
  }
}

/** How far downwind the main tower's top is of its foot, kilometres. */
const towerLean = ({ anvilDrift, radius }: StormNodes): Float => min(anvilDrift, radius.mul(0.8)) as unknown as Float

/**
 * How deep in the towers a point is, kilometres: steep sides under rounded tops, the main one leaning with the wind aloft.
 *
 * @internal
 */
export const heapedDepth = (storm: StormNodes, offset: Node<'vec2'>, height: Float): Float => {
  const dome = (center: Node<'vec2'>, radius: Float, top: Float, left: Float): Float => {
    const away = offset.sub(center).toConst()
    const rise = max(height.div(top), 0).toConst()
    const squaredRise = rise.mul(rise).toConst()

    return left
      .sub(dot(away, away).div(radius.mul(radius)))
      .sub(squaredRise.mul(squaredRise))
      .mul(radius.mul(0.5)) as unknown as Float
  }
  const { radius, top, rain } = storm
  // Under 0 at none, or the billows would leave puffs of a tower that is gone.
  const strength = storm.strength.mul(1.8).sub(0.8).toConst() as unknown as Float
  const rise = saturate(height.div(top)).toConst()
  const lean = vec2(towerLean(storm).mul(rise.mul(rise)), 0) as unknown as Node<'vec2'>
  let depth = dome(lean, radius, top, strength)

  TURRETS.forEach(({ downwind, across, radius: share, height: tall }) => {
    const left = downwind > 0 ? max(rain.mul(1.8).sub(0.8), strength.mul(0.8)) : strength
    const turret = dome(
      vec2(downwind, across).mul(radius) as unknown as Node<'vec2'>,
      radius.mul(share) as unknown as Float,
      top.mul(tall) as unknown as Float,
      left as unknown as Float,
    )

    depth = max(depth, turret) as unknown as Float
  })

  return depth
}

/**
 * How thick the anvil is over a point, kilometres, less than 0 past its rim: a wedge, thick by the tower that feeds it, where it flares into it.
 *
 * @internal
 */
export const anvilThickness = (storm: StormNodes, offset: Node<'vec2'>): Float => {
  const { anvilRadius, anvilThickness: thickness, anvilDrift, radius } = storm
  const away = offset.sub(vec2(anvilDrift, 0)).toConst()
  const share = dot(away, away)
    .div(max(anvilRadius.mul(anvilRadius), 1e-6))
    .toConst()
  const fromTower = dot(offset, offset).div(radius.mul(radius)).toConst()

  return select(
    anvilRadius.mul(thickness).greaterThan(0),
    float(1)
      .sub(share.mul(share))
      .mul(float(0.35).add(exp(fromTower.sqrt().mul(-0.4)).mul(0.65)))
      .add(exp(fromTower.mul(-0.45)).mul(1.1))
      .mul(thickness),
    float(-1e3),
  ) as unknown as Float
}

/**
 * How deep in the anvil a point is, kilometres: flat on top, under the tropopause.
 *
 * @internal
 */
export const anvilDepth = (storm: StormNodes, offset: Node<'vec2'>, height: Float): Float => {
  const under = storm.anvilTop.sub(height).toConst()

  return min(under, anvilThickness(storm, offset).sub(under)) as unknown as Float
}

/**
 * How high the storm's cloud stands over the layer's base at a point's column, kilometres.
 *
 * @internal
 */
export const columnTop = (storm: StormNodes, offset: Node<'vec2'>): Float => {
  const { radius, top, strength, anvilTop } = storm
  const domeTop = (center: Node<'vec2'>, share: number, tall: number): Float => {
    const away = offset.sub(center).toConst()

    return sqrt(sqrt(saturate(strength.sub(dot(away, away).div(radius.mul(radius).mul(share * share)))))).mul(top.mul(tall)) as unknown as Float
  }
  let highest = max(
    domeTop(vec2(0) as unknown as Node<'vec2'>, 1.2, 0.8),
    domeTop(vec2(towerLean(storm), 0) as unknown as Node<'vec2'>, 1.2, 1),
  ) as unknown as Float

  for (const { downwind, across, radius: share, height } of TURRETS) {
    highest = max(highest, domeTop(vec2(downwind, across).mul(radius) as unknown as Node<'vec2'>, share * 1.2, height)) as unknown as Float
  }

  return max(highest, select(anvilThickness(storm, offset).greaterThan(-0.3), anvilTop, float(0))) as unknown as Float
}
