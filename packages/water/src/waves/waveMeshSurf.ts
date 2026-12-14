import { abs, cos, exp, float, fract, max, min, mix, select, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { WAVE_BREAKING_DEPTH_RATIO } from './depth.js'
import type { WaveDepthCache, WaveShore } from './WaveDepthCache.js'
import type { WaveSurfRefraction } from './WaveSurfRefraction.js'
import { shallowWavenumberNode, shoalingCoefficientNode, surfPhaseNode } from './surf.js'

/**
 * The surf at a point of the plane, from the vertex to its fragments: the way to the shore, the phase from it (without
 * time), its height, wavenumber, lean and how much it breaks.
 *
 * @internal
 */
export interface WaveSurf {
  displacement: Node<'vec3'>
  towardsShore: Node<'vec2'>
  phase: Node<'float'>
  amplitudeMeters: Node<'float'>
  wavenumber: Node<'float'>
  /** Gerstner's `Q A k`: how far the crests lean and sharpen, 0 to below 1. */
  lean: Node<'float'>
  breaking: Node<'float'>
  /** 1 where the vertices resolve the waves, 0 where they lie too far apart and only the surf zone's mean shows. */
  resolved: Node<'float'>
}

/**
 * Where the surf's crests lie and which way they run at a point of the plane, and how much of it reaches there.
 *
 * @internal
 */
export interface WaveSurfCourse {
  phase: Node<'float'>
  towards: Node<'vec2'>
  reach: Node<'float'>
}

/**
 * What the surf reads of `WaveMesh`: its uniforms, the refraction and the ground map.
 *
 * @internal
 */
export interface WaveMeshSurfNodes {
  surfDeepWavenumber: UniformNode<'float', number>
  surfTimePhase: UniformNode<'float', number>
  surfHeightMeters: UniformNode<'float', number>
  seafloorSlope: UniformNode<'float', number>
  refraction: WaveSurfRefraction
  ground: WaveDepthCache
}

/**
 * The ground the surf comes in over: whether it is water, the nearest shore and the depth.
 *
 * @internal
 */
export interface WaveSurfGround {
  water: Node<'float'>
  shore: WaveShore
  shallowMeters: Node<'float'>
}

/**
 * How finely the surf can be drawn at a point: the vertices' spacing, metres, how much of it shows (0 to 1), and its course.
 *
 * @internal
 */
export interface WaveSurfDetail {
  spacingMeters: Node<'float'>
  fade: Node<'float'>
  /** Where the crests lie and which way they run (`WaveMesh.surfCourse`). */
  course: WaveSurfCourse
}

/** How far a surf crest leans (Gerstner's `Q A k`) before it breaks, and once broken. */
const SURF_LEAN = 0.45
const SURF_BREAKING_LEAN = 0.85
/** The whitewater a breaking crest leaves behind: its density just behind the crest, and how fast it thins over a wave. */
const SURF_WHITEWATER_DENSITY = 0.75
const SURF_WHITEWATER_DECAY = 3
/** The foam lasting all over the surf zone, between the crests' whitewater. */
const SURF_ZONE_FOAM_DENSITY = 0.12
/** The surf zone's foam density averaged over a wave, where its waves are too fine to draw. */
const SURF_FOAM_MEAN_DENSITY = 0.25

/**
 * `WaveMesh.surfCourse`: refracted where the solve reaches, else a train running straight at the nearest shore; the two
 * hand over by height, never by phase. See docs/spike/SPIKE.md, "WaveMesh: the surf".
 *
 * @internal
 */
export const surfCourseNode = (nodes: WaveMeshSurfNodes, plane: Node<'vec2'>, shore: WaveShore): WaveSurfCourse => {
  const refracted = nodes.refraction.sample(plane)
  const fromShore = surfPhaseNode(
    nodes.surfDeepWavenumber as unknown as Node<'float'>,
    max(shore.distanceMeters, 0) as unknown as Node<'float'>,
    nodes.seafloorSlope as unknown as Node<'float'>,
  )
  const solved = refracted.presence.greaterThan(0.5)
  const handOver = abs(refracted.presence.mul(2).sub(1))

  return {
    phase: select(solved, refracted.phase.negate(), fromShore) as unknown as Node<'float'>,
    towards: select(solved, refracted.towards, shore.towardsShore) as unknown as Node<'vec2'>,
    reach: select(solved, smoothstep(0.1, 0.6, refracted.lit), float(1)).mul(handOver) as unknown as Node<'float'>,
  }
}

/**
 * `WaveMesh.surfAt`: a train of waves coming in along `course`, shoaling and leaning forward, breaking at
 * `WAVE_BREAKING_DEPTH_RATIO` of the depth. See docs/spike/SPIKE.md, "WaveMesh: the surf".
 *
 * @internal
 */
export const surfNode = (nodes: WaveMeshSurfNodes, plane: Node<'vec2'>, ground: WaveSurfGround, detail: WaveSurfDetail): WaveSurf => {
  const { shore, shallowMeters } = ground
  const deep = nodes.surfDeepWavenumber as unknown as Node<'float'>
  const deepLength = float(2 * Math.PI).div(deep)
  const depth = max(shallowMeters, 0.2) as unknown as Node<'float'>
  const wavenumber = shallowWavenumberNode(deep, depth)
  const height = nodes.surfHeightMeters.mul(shoalingCoefficientNode(wavenumber.mul(depth) as unknown as Node<'float'>))
  const limit = depth.mul(WAVE_BREAKING_DEPTH_RATIO)
  const breaking = smoothstep(0.8, 1, height.div(limit))
  const course = detail.course
  const phase = course.phase
  const { sets, along } = surfSets(nodes, plane, phase)
  const wavelength = float(2 * Math.PI).div(wavenumber)
  const present = shore.known
    .mul(course.reach)
    .mul(float(1).sub(smoothstep(deepLength.mul(0.25), deepLength.mul(0.5), depth)))
    .mul(smoothstep(0.5, 1, ground.water))
    .mul(detail.fade)
  // The waves themselves only where the vertices lie close enough to draw them, and the shore map (whose texels grow
  // with the camera's height) places their crests well enough; the surf zone's foam and sand everywhere.
  const mapTexelMeters = nodes.ground.halfSizeMeters.mul(2 / nodes.ground.texels)
  const resolved = float(1)
    .sub(smoothstep(wavelength.mul(1 / 4), wavelength.mul(1 / 2), detail.spacingMeters))
    .mul(float(1).sub(smoothstep(wavelength.mul(0.5), wavelength, mapTexelMeters)))
  const amplitude = min(height, limit).mul(0.5).mul(sets).mul(along).mul(present).mul(resolved) as unknown as Node<'float'>
  // Gerstner: the water turns in orbits, gathering under the crests; `Q A k` grows to `SURF_BREAKING_LEAN` as they break.
  const lean = min(amplitude.mul(wavenumber), breaking.mul(SURF_BREAKING_LEAN - SURF_LEAN).add(SURF_LEAN)) as unknown as Node<'float'>
  const now = phase.add(nodes.surfTimePhase)
  const towards = course.towards
  const horizontal = towards.mul(sin(now).mul(lean).div(wavenumber))

  return {
    displacement: vec3(horizontal, cos(now).mul(amplitude)) as unknown as Node<'vec3'>,
    towardsShore: towards,
    phase,
    amplitudeMeters: amplitude,
    wavenumber,
    lean,
    breaking: breaking.mul(present) as unknown as Node<'float'>,
    resolved: resolved as unknown as Node<'float'>,
  }
}

/** Sets of bigger waves, and crests that rise and fall along the shore, so the lines are never ruled. */
const surfSets = (nodes: WaveMeshSurfNodes, plane: Node<'vec2'>, phase: Node<'float'>): { sets: Node<'float'>; along: Node<'float'> } => {
  const sets = cos(phase.add(nodes.surfTimePhase).mul(1 / 7))
    .mul(0.2)
    .add(0.8)
  const along = sin(plane.dot(vec2(0.0071, 0.0053)).add(1.3))
    .mul(sin(plane.dot(vec2(-0.0043, 0.0089))))
    .mul(0.25)
    .add(0.75)

  return { sets: sets as unknown as Node<'float'>, along: along as unknown as Node<'float'> }
}

/**
 * `WaveMesh.surfSlope`: `A k sin φ` towards the shore, over how much the crests gather (`1 − Q A k cos φ`).
 *
 * @internal
 */
export const surfSlopeNode = (nodes: WaveMeshSurfNodes, surf: WaveSurfSlopeInputs): Node<'vec2'> => {
  const now = surf.phase.add(nodes.surfTimePhase)
  const gathered = max(float(1).sub(surf.lean.mul(cos(now))), 0.15)

  return surf.towardsShore.mul(surf.amplitudeMeters.mul(surf.wavenumber).mul(sin(now)).div(gathered)) as unknown as Node<'vec2'>
}

/**
 * What the surf's slope reads of the surf at a point.
 *
 * @internal
 */
export type WaveSurfSlopeInputs = Pick<WaveSurf, 'towardsShore' | 'phase' | 'amplitudeMeters' | 'wavenumber' | 'lean'>

/**
 * `WaveMesh.surfFoam`: thick on the breaking crests' front, left behind them as whitewater, over a lasting sheen.
 *
 * @internal
 */
export const surfFoamNode = (nodes: WaveMeshSurfNodes, phase: Node<'float'>, breaking: Node<'float'>, resolved: Node<'float'>): Node<'float'> => {
  const now = phase.add(nodes.surfTimePhase)
  const crest = smoothstep(0.3, 1, cos(now.add(0.5)))
  // How far behind the last crest, a turn being one wave: the crest leaves the water seaward of it, at larger phases.
  const behind = fract(now.div(2 * Math.PI))
  const wake = exp(behind.mul(-SURF_WHITEWATER_DECAY)).mul(SURF_WHITEWATER_DENSITY)
  // Where the waves are not resolved, their crests would alias: the foam's mean over a wave instead.
  const foam = mix(float(SURF_FOAM_MEAN_DENSITY), max(crest, wake.add(SURF_ZONE_FOAM_DENSITY)), resolved)

  return breaking.mul(foam).clamp(0, 1) as unknown as Node<'float'>
}
