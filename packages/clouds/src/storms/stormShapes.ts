import type { Node } from 'three/webgpu'
import { clamp, dot, exp, float, max, min, saturate, select, sqrt, vec2 } from 'three/tsl'

import { EARTH_RADIUS_KILOMETERS } from '../cloudNodes.js'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

/**
 * The line of younger towers against the main one, lower and lower upwind and to one side (the flanking line), in shares of its
 * radius and height.
 *
 * @internal
 */
export const FLANKING_TOWERS = [
  { downwind: -0.75, across: 0.35, radius: 0.72, height: 0.7 },
  { downwind: -1.45, across: 0.75, radius: 0.55, height: 0.45 },
  { downwind: -2.05, across: 1, radius: 0.42, height: 0.27 },
] as const
/**
 * The shoulder the rain falls from, at the rain's place but no nearer the main tower than `downwind`.
 *
 * @internal
 */
export const SHOULDER = { downwind: 0.55, across: -0.35, radius: 0.7, height: 0.58 } as const

/**
 * How far from the foot the towers reach, of the main one's radius.
 *
 * @internal
 */
export const TOWERS_REACH = 2.75
/** How far past the rain's middle its shoulder reaches, of the main tower's radius. */
const SHOULDER_REACH = 1.1

/**
 * How far out the billows push the towers' surface at most, kilometres.
 *
 * @internal
 */
export const MOST_BILLOW_KILOMETERS = 1.5
/**
 * How far the anvil's frayed rim reaches, of its radius.
 *
 * @internal
 */
export const ANVIL_REACH = 1.15
/** How far out the fibres push a thick anvil's surface at most, kilometres. */
const MOST_FIBRE_KILOMETERS = 0.5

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
const towerLean = ({ anvilDrift, radius }: StormNodes): Float => clamp(anvilDrift, 0, radius.mul(0.8)) as unknown as Float

/** One of the storm's towers: where it stands, its size, kilometres, and how much of it is left, 0 to 1. */
interface Tower {
  center: Node<'vec2'>
  radius: Float
  top: Float
  left: Float
}

const flankingTowers = ({ radius, top, strength, rain, rainDrift }: StormNodes): Tower[] => {
  const tower = (downwind: Float, { across, radius: share, height }: { across: number; radius: number; height: number }, left: Float): Tower =>
    ({ center: vec2(downwind, radius.mul(across)), radius: radius.mul(share), top: top.mul(height), left }) as unknown as Tower

  return [
    ...FLANKING_TOWERS.map(flank => tower(radius.mul(flank.downwind) as unknown as Float, flank, strength)),
    tower(max(rainDrift, radius.mul(SHOULDER.downwind)) as unknown as Float, SHOULDER, max(rain, strength.mul(0.9)) as unknown as Float),
  ]
}

/**
 * How high the billows may push the storm's highest tower, kilometres.
 *
 * @internal
 */
export const highestBillow = ({ radius, top }: StormNodes): Float =>
  sqrt(
    sqrt(
      float(2 * MOST_BILLOW_KILOMETERS)
        .div(radius)
        .add(1),
    ),
  ).mul(top) as unknown as Float

/** What a tower's surface has shrunk by, kilometres: at nothing left, past what the billows could push back out. */
const shrinkage = ({ radius, left }: Tower): Float => {
  const gone = float(1).sub(left)

  return gone.mul(gone).mul(radius.mul(0.5).add(MOST_BILLOW_KILOMETERS)) as unknown as Float
}

/**
 * How deep in the towers a point is, kilometres: steep sides under rounded tops, the main one leaning with the wind aloft.
 *
 * @internal
 */
export const heapedDepth = (storm: StormNodes, offset: Node<'vec2'>, height: Float): Float => {
  const depthIn = (tower: Tower): Float => {
    const away = offset.sub(tower.center).toConst()
    const rise = max(height.div(tower.top), 0).toConst()
    const squaredRise = rise.mul(rise).toConst()

    return float(1)
      .sub(dot(away, away).div(tower.radius.mul(tower.radius)))
      .sub(squaredRise.mul(squaredRise))
      .mul(tower.radius.mul(0.5))
      .sub(shrinkage(tower)) as unknown as Float
  }
  const { radius, top, strength } = storm
  const rise = saturate(height.div(top)).toConst()
  const center = vec2(towerLean(storm).mul(rise.mul(rise)), 0) as unknown as Node<'vec2'>

  return flankingTowers(storm).reduce((depth, tower) => max(depth, depthIn(tower)) as unknown as Float, depthIn({ center, radius, top, left: strength }))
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
 * How far out the anvil's fibres may push its surface at a point, kilometres: less where it is thin, and nothing past `ANVIL_REACH`:
 * they fray its rim, but would run on level for kilometres.
 *
 * @internal
 */
export const mostFibres = ({ anvilRadius, anvilThickness: thickness, anvilDrift }: StormNodes, offset: Node<'vec2'>): Float => {
  const away = offset.sub(vec2(anvilDrift, 0)).toConst()
  const share = dot(away, away).div(max(anvilRadius.mul(anvilRadius), 1e-6))

  return saturate(
    float(ANVIL_REACH * ANVIL_REACH)
      .sub(share)
      .mul(3),
  )
    .mul(saturate(thickness.div(1.5)))
    .mul(MOST_FIBRE_KILOMETERS) as unknown as Float
}

/**
 * How low the anvil hangs at most, over the layer's base, kilometres.
 *
 * @internal
 */
export const anvilBottom = ({ anvilTop, anvilThickness: thickness }: StormNodes): Float => anvilTop.sub(thickness.mul(2.1)).sub(1) as unknown as Float

/**
 * How far from the foot the towers' billows reach, kilometres.
 *
 * @internal
 */
export const towersReach = ({ radius, rainDrift }: StormNodes): Float =>
  max(radius.mul(TOWERS_REACH), rainDrift.abs().add(radius.mul(SHOULDER_REACH))).add(MOST_BILLOW_KILOMETERS) as unknown as Float

/**
 * How high the towers may stand over the layer's base at a point's column, kilometres: the surface of `heapedDepth`, pushed out by
 * the most the billows may, or not at all (`billows` 0).
 *
 * @internal
 */
export const towersTopAt = (storm: StormNodes, offset: Node<'vec2'>, billows: 0 | 1): Float => {
  const topOf = (tower: Tower): Float => {
    const away = offset.sub(tower.center).toConst()
    const left = float(1)
      .sub(dot(away, away).div(tower.radius.mul(tower.radius)))
      .add(
        float(billows * MOST_BILLOW_KILOMETERS)
          .sub(shrinkage(tower))
          .div(tower.radius.mul(0.5)),
      )

    return sqrt(sqrt(max(left, 0))).mul(tower.top) as unknown as Float
  }
  const { radius, top, strength } = storm
  // The nearest the leaning tower comes, at any height.
  const center = vec2(clamp(offset.x, 0, towerLean(storm)), 0) as unknown as Node<'vec2'>

  return flankingTowers(storm).reduce((highest, tower) => max(highest, topOf(tower)) as unknown as Float, topOf({ center, radius, top, left: strength }))
}

/**
 * As `towersTopAt`, for the anvil and its fibres: 0 past its rim.
 *
 * @internal
 */
export const anvilTopAt = (storm: StormNodes, offset: Node<'vec2'>, fibres: 0 | 1): Float => {
  const pushed = mostFibres(storm, offset).mul(fibres).toConst()

  return select(anvilThickness(storm, offset).add(pushed.mul(2)).greaterThan(0), storm.anvilTop.add(pushed), float(0)) as unknown as Float
}
