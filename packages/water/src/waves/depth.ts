import { float, max, min, select, sqrt } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { shallowWavenumber, shallowWavenumberNode, shoalingCoefficient, shoalingCoefficientNode } from './surf.js'

/**
 * How the depth shapes the waves of each cascade: a wave feels the bottom where the water is shallower than about half
 * its wavelength, so over the shallows the long waves change while the short chop runs on as in deep water.
 *
 * - The wind's sea takes the TMA spectrum (Bouws et al. 1985, as Horvath 2015 uses it for graphics): JONSWAP times
 *   Kitaigorodskii's depth function φ(ω, h) (Kitaigorodskii, Krasitskii & Zaslavskii 1975), the share of its energy a
 *   saturated sea keeps at the depth. φ = Ks² tanh³(kh): the linear shoaling (Ks²) is in it already, and the tanh³ is
 *   the steepness a shallower, shorter wave can hold.
 * - A swell, far from saturated, keeps its energy flux instead: its height grows by the linear shoaling coefficient Ks
 *   (Green's law in the shallows), until it breaks.
 * - Both are capped by the depth-limited breaking (McCowan), on the whole sea's height after the depth shaped it.
 *
 * Each cascade is shaped as one wave: its wind sea at its wind sea's energy-weighted mean wavenumber, its swell at the
 * swell's (`WaveCascade.windMeanWavenumber`, `swellMeanWavenumber`, from the spectrum when the sea state changes).
 */

/** Waves break where they stand taller than this share of the water's depth (McCowan): the mesh calms them there. */
export const WAVE_BREAKING_DEPTH_RATIO = 0.78

/** The depth taken where neither the terrain nor a shore gives one, metres: deep enough that no wave feels the bottom. */
export const WAVE_UNKNOWN_DEPTH_METERS = 10_000

/**
 * Kitaigorodskii's depth function φ(ω_h) in Thompson & Vincent's (1983) form, as the TMA spectrum takes it: the share of
 * a saturated sea's energy at angular frequency ω kept in water `h` deep, from `ω_h = ω √(h / g)`. `ω_h² / 2` up to 1
 * (the shallow-water limit), `1 − (2 − ω_h)² / 2` up to 2, then exactly 1 (deep water). Smooth and rising throughout.
 * @example
 * import { kitaigorodskiiDepthFunction } from '@earthkit/water/physics'
 *
 * // Half of a saturated sea's energy is kept at a depth frequency of about 1.
 * const kept = kitaigorodskiiDepthFunction(1)
 */
export const kitaigorodskiiDepthFunction = (depthFrequency: number): number => {
  const frequency = Math.min(Math.max(depthFrequency, 0), 2)

  return frequency <= 1 ? 0.5 * frequency * frequency : 1 - 0.5 * (2 - frequency) ** 2
}

/**
 * `ω_h = ω √(h / g)` of a gravity wave of deep-water wavenumber `deepWavenumber` (rad/m) in water `depthMeters` deep:
 * `√(k₀ h)`, as `ω² = g k₀`.
 * @example
 * import { deepWavenumber, depthFrequency } from '@earthkit/water/physics'
 *
 * // Waves of an 8 s period over 12 m of water.
 * const frequency = depthFrequency(deepWavenumber(8), 12)
 */
export const depthFrequency = (deepWavenumber: number, depthMeters: number): number => {
  return Math.sqrt(Math.max(deepWavenumber * depthMeters, 0))
}

/**
 * The share of a wind sea's energy at deep-water wavenumber `deepWavenumber` kept `depthMeters` deep (TMA): 1 in deep water.
 * @example
 * import { deepWavenumber, windSeaDepthFactor } from '@earthkit/water/physics'
 *
 * const factor = windSeaDepthFactor(deepWavenumber(6), 5)
 */
export const windSeaDepthFactor = (deepWavenumber: number, depthMeters: number): number => {
  return kitaigorodskiiDepthFunction(depthFrequency(deepWavenumber, depthMeters))
}

/**
 * How much a swell's energy at deep-water wavenumber `deepWavenumber` grows `depthMeters` deep, before it breaks:
 * Ks² (`shoalingCoefficient`), from about 0.84 at its least (kh ≈ 1.3) to well above 1 in the shallows; 1 in deep water.
 * @example
 * import { deepWavenumber, swellDepthFactor } from '@earthkit/water/physics'
 *
 * // A 12 s swell in 8 m of water grows as the seafloor rises under it.
 * const factor = swellDepthFactor(deepWavenumber(12), 8)
 */
export const swellDepthFactor = (deepWavenumber: number, depthMeters: number): number => {
  const depth = Math.max(depthMeters, 0)
  const kh = shallowWavenumber(deepWavenumber, depth) * depth

  if (kh >= DEEP_WATER_KH) return 1

  const coefficient = shoalingCoefficient(kh)

  return coefficient * coefficient
}

/** kh past which a swell is in deep water: Ks there is 1 within 10⁻⁷, taken as exactly 1. */
const DEEP_WATER_KH = 10

/** What a cascade's waves hold, for its depth response: `WaveCascade`'s fields of the same names. */
export interface CascadeDepthSpectrum {
  /** The energy-weighted mean wavenumber of its wind sea, rad/m. */
  windMeanWavenumber: number
  /** The energy-weighted mean wavenumber of its swell, rad/m. */
  swellMeanWavenumber: number
  /** The swell's share of its height variance, 0 to 1. */
  swellShare: number
}

/**
 * How much a cascade's waves are scaled `depthMeters` deep, against deep water (before breaking): the root of its energy
 * kept, `√((1 − s) φ(ω_h) + s Ks²)`, s its swell's share. Exactly 1 in deep water.
 * @example
 * import { cascadeDepthWeight, deepWavenumber } from '@earthkit/water/physics'
 *
 * const weight = cascadeDepthWeight(
 *   { windMeanWavenumber: deepWavenumber(5), swellMeanWavenumber: deepWavenumber(12), swellShare: 0.3 },
 *   10,
 * )
 */
export const cascadeDepthWeight = (cascade: CascadeDepthSpectrum, depthMeters: number): number => {
  const swell = cascade.swellShare

  return Math.sqrt(
    (1 - swell) * windSeaDepthFactor(cascade.windMeanWavenumber, depthMeters) + swell * swellDepthFactor(cascade.swellMeanWavenumber, depthMeters),
  )
}

/**
 * How much of the sea's height the depth leaves before breaking: `√(Σ wᵢ² vᵢ)` over the cascades' weights `weights` and
 * shares of the height variance `heightShares` (summing to 1).
 * @example
 * import { depthShapedHeightRatio } from '@earthkit/water/physics'
 *
 * // Two cascades: the long one keeps 80 % of its height in the shallows, the short one all of it.
 * const ratio = depthShapedHeightRatio([0.8, 1], [0.7, 0.3])
 */
export const depthShapedHeightRatio = (weights: readonly number[], heightShares: readonly number[]): number => {
  let variance = 0

  weights.forEach((weight, index) => (variance += weight * weight * (heightShares[index] ?? 0)))

  return Math.sqrt(variance)
}

/**
 * What the depth-limited breaking leaves of the waves `depthMeters` deep (McCowan): 1 while the sea, `significantWaveHeightMeters`
 * in deep water times `heightRatio` once the depth shaped it, stands below `WAVE_BREAKING_DEPTH_RATIO` of the depth,
 * else as much as reaches it. On the height after the depth's weights, so the two never damp the waves twice.
 * @example
 * import { breakingFactor } from '@earthkit/water/physics'
 *
 * // A 2 m sea over 1.5 m of water cannot stand: it is calmed.
 * const factor = breakingFactor(1.5, 2)
 */
export const breakingFactor = (depthMeters: number, significantWaveHeightMeters: number, heightRatio = 1): number => {
  return Math.min(Math.max((depthMeters * WAVE_BREAKING_DEPTH_RATIO) / Math.max(significantWaveHeightMeters * heightRatio, 0.05), 0), 1)
}

/** `kitaigorodskiiDepthFunction` on the GPU, from `ω_h`. */
const kitaigorodskiiDepthFunctionNode = (depthFrequency: Node<'float'>): Node<'float'> => {
  const frequency = depthFrequency.clamp(0, 2)
  const rest = float(2).sub(frequency)

  return select(frequency.lessThanEqual(1), frequency.mul(frequency).mul(0.5), float(1).sub(rest.mul(rest).mul(0.5))) as unknown as Node<'float'>
}

/**
 * Internal. `cascadeDepthWeight` on the GPU: `spectrum` holds the cascade's wind sea's and swell's mean wavenumbers and its swell's
 * share (x, y, z). Two square roots, a tanh and two exponentials.
 * @example
 * // no-check
 * // Used by the sea's shading: cascadeDepthWeightNode(spectrum, depthMeters) returns a float node.
 */
export const cascadeDepthWeightNode = (spectrum: Node<'vec4'>, depthMeters: Node<'float'>): Node<'float'> => {
  const depth = max(depthMeters, 0) as unknown as Node<'float'>
  const wind = kitaigorodskiiDepthFunctionNode(sqrt(spectrum.x.mul(depth)) as unknown as Node<'float'>)
  const kh = shallowWavenumberNode(spectrum.y as unknown as Node<'float'>, depth).mul(depth) as unknown as Node<'float'>
  const coefficient = shoalingCoefficientNode(kh)
  const shoaled = select(kh.greaterThanEqual(DEEP_WATER_KH), float(1), coefficient.mul(coefficient))
  const swell = spectrum.z

  return sqrt(float(1).sub(swell).mul(wind).add(swell.mul(shoaled))) as unknown as Node<'float'>
}

/**
 * Internal. `breakingFactor` on the GPU.
 * @example
 * // no-check
 * // Used by the sea's mesh: breakingFactorNode(depthMeters, significantWaveHeightMeters) returns a float node.
 */
export const breakingFactorNode = (depthMeters: Node<'float'>, significantWaveHeightMeters: Node<'float'>): Node<'float'> => {
  return min(depthMeters.mul(WAVE_BREAKING_DEPTH_RATIO).div(max(significantWaveHeightMeters, 0.05)), 1).max(0) as unknown as Node<'float'>
}
