/**
 * Where the drawn waves break. The Jacobian of the choppy displacement, J = (1 - λ Dxx)(1 - λ Dyy) - λ² Dxy², falls
 * below 1 where the surface bunches up and towards 0 where it would fold over: the crests that break into whitecaps. To
 * first order it is 1 - λ (Dxx + Dyy), and Dxx + Dyy sums |k| h over the waves: a Gaussian field whose variance is the
 * slope variance the waves carry. So the share of the sea where J falls below 1 + λ z σ is Φ(z): choosing z so that
 * Φ(z) is the whitecap coverage (Monahan) makes the drawn foam cover the measured share, wherever it is.
 */

/**
 * How long foam lasts once its crest has passed, seconds: the e-folding time of the residual foam patches a breaking
 * crest leaves (Monahan & Woolf's stage B whitecaps, about 3 to 4 s).
 */
export const WAVE_FOAM_LIFETIME_SECONDS = 4

/**
 * The share of the whitecap coverage that is crests breaking now (Monahan's stage A); the rest is the foam they left,
 * fading over `WAVE_FOAM_LIFETIME_SECONDS`. Monahan's coverage counts both.
 */
export const WAVE_BREAKING_SHARE = 0.3

/** Choppiness λ: how far the displacement moves the surface towards the crests. 1 is the sea's own (linear theory). */
export const WAVE_CHOPPINESS = 1

/**
 * Choppiness from the wind: linear theory's 1 in a breeze, rising to 1.3 by a gale (20 m/s), as a steep, young wind sea's
 * crests sharpen and its troughs flatten beyond what a sum of sines draws (the second-order, Stokes-like part).
 * Bounded below where the surface would fold over itself.
 * @example
 * import { choppinessForWind } from '@earthkit/water/physics'
 *
 * const choppiness = choppinessForWind(12)
 */
export const choppinessForWind = (windSpeedMetersPerSecond: number): number => {
  return WAVE_CHOPPINESS + 0.3 * Math.min(Math.max((windSpeedMetersPerSecond - 8) / 12, 0), 1)
}

/**
 * The standard score whose lower tail holds `coverage` of a normal distribution (Φ⁻¹), to about 1e-9 (Acklam's rational
 * approximation). -8 for no coverage at all, so nothing passes it.
 * @example
 * import { inverseStandardNormal } from '@earthkit/water/physics'
 *
 * // The score that 2 % of a normal distribution lies below.
 * const score = inverseStandardNormal(0.02)
 */
export const inverseStandardNormal = (coverage: number): number => {
  if (!(coverage > 0)) return -8

  if (coverage >= 1) return 8

  const centralNumerator = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const centralDenominator = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const tailNumerator = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const tailDenominator = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const low = 0.02425

  if (coverage < low) {
    const tail = Math.sqrt(-2 * Math.log(coverage))

    return (
      (((((tailNumerator[0]! * tail + tailNumerator[1]!) * tail + tailNumerator[2]!) * tail + tailNumerator[3]!) * tail + tailNumerator[4]!) * tail +
        tailNumerator[5]!) /
      ((((tailDenominator[0]! * tail + tailDenominator[1]!) * tail + tailDenominator[2]!) * tail + tailDenominator[3]!) * tail + 1)
    )
  }

  if (coverage > 1 - low) return -inverseStandardNormal(1 - coverage)

  const centred = coverage - 0.5
  const centredSquared = centred * centred

  return (
    ((((((centralNumerator[0]! * centredSquared + centralNumerator[1]!) * centredSquared + centralNumerator[2]!) * centredSquared + centralNumerator[3]!) *
      centredSquared +
      centralNumerator[4]!) *
      centredSquared +
      centralNumerator[5]!) *
      centred) /
    (((((centralDenominator[0]! * centredSquared + centralDenominator[1]!) * centredSquared + centralDenominator[2]!) * centredSquared +
      centralDenominator[3]!) *
      centredSquared +
      centralDenominator[4]!) *
      centredSquared +
      1)
  )
}

/**
 * How fast foam left on the water drifts downwind, as a share of the wind speed 10 m up: about 3 %, the drift of
 * floating matter at the surface (Wu 1983), the wind's shear current and the waves' Stokes drift together. The drawn
 * waves are linear (their orbits close), so neither is in the simulation; their crests' own motion already is, as the
 * breaking moves with them.
 */
export const WAVE_FOAM_WIND_DRIFT_SHARE = 0.03

/**
 * How far foam spreads over `WAVE_FOAM_LIFETIME_SECONDS` (the standard deviation along each axis), as a share of its
 * cascade's tile: the bubbles' turbulent spreading, wider for the larger breakers that the larger cascades draw (8 m
 * from the 800 m tile's, 2 cm from the 2.1 m tile's).
 */
export const WAVE_FOAM_SPREAD_SHARE = 0.01

/**
 * How long the bubble cloud a breaking crest drives under the surface lasts, seconds: its larger bubbles rise within a
 * second or two and the haze of the smaller ones thins after a few (Lamarre & Melville 1991, Deane & Stokes 2002).
 */
export const WAVE_BUBBLE_LIFETIME_SECONDS = 3

/** How far the bubble cloud spreads over `WAVE_BUBBLE_LIFETIME_SECONDS`, as a share of its cascade's tile (as `WAVE_FOAM_SPREAD_SHARE`). */
export const WAVE_BUBBLE_SPREAD_SHARE = 0.015

/**
 * The simulation step the foam takes over `deltaSeconds` of the waves' clock, seconds: none on the first frame or when the
 * clock jumps back (the foam then is not this sea's), and at most a second (a tab hidden for a minute fades and moves
 * its foam by a second's worth, not all at once).
 * @example
 * import { foamStepSeconds } from '@earthkit/water/physics'
 *
 * // A tab hidden for a minute still steps the foam by one second at most.
 * const step = foamStepSeconds(60)
 */
export const foamStepSeconds = (deltaSeconds: number | null): number => {
  if (deltaSeconds === null || !(deltaSeconds >= 0)) return 0

  return Math.min(deltaSeconds, 1)
}

/**
 * The variance the foam should gain over one step along each axis, as the weight `w` of a [w, 1 - 2w, w] kernel (whose
 * variance is 2w texels²): what spreads foam by `spreadTexels` (standard deviation) over `lifetimeSeconds`. The
 * resampling's own spread is taken off it per cascade (`foamResampledDiffusionWeight`). At most 1/2, where the kernel
 * still has no negative weight and, after the bilinear resampling, damps every wavelength: reached for steps of
 * lifetime / spread² seconds and longer (0.61 s for the foam and 0.20 s for the bubbles at 256 texels).
 * @example
 * import { foamDiffusionWeight } from '@earthkit/water/physics'
 *
 * // Spread foam by 2 texels over its 4 s lifetime, in a 1/60 s step.
 * const weight = foamDiffusionWeight(2, 4, 1 / 60)
 */
export const foamDiffusionWeight = (spreadTexels: number, lifetimeSeconds: number, stepSeconds: number): number => {
  return Math.min((spreadTexels * spreadTexels * stepSeconds) / (2 * lifetimeSeconds), 0.5)
}

/**
 * Where a cascade's back-trace lands between texels along one axis, 0 to 1: the drift is the same everywhere in a cascade,
 * so every texel traces back to the same fraction past a texel, `-offsetTexels` past a whole number.
 * @example
 * import { foamTraceFraction } from '@earthkit/water/physics'
 *
 * const fraction = foamTraceFraction(0.3)
 */
export const foamTraceFraction = (offsetTexels: number): number => {
  return -offsetTexels - Math.floor(-offsetTexels)
}

/**
 * The blur's weight along one axis once the resampling's own spread is counted: bilinear interpolation at `fraction`
 * past a texel already spreads the foam by fraction × (1 - fraction) texels² a step, so the blur adds what is left of
 * `targetWeight`'s 2w. Together they spread it by the target, whatever the frame rate, while the target exceeds half the
 * resampling's variance; where the resampling alone exceeds it (a target smaller than fraction × (1 - fraction) / 2,
 * as for the finer cascades' foam at 10 m/s), no blur is added and the foam spreads by the resampling alone, a little
 * more than the target, by an amount that depends on the frame rate.
 * @example
 * import { foamDiffusionWeight, foamResampledDiffusionWeight, foamTraceFraction } from '@earthkit/water/physics'
 *
 * const target = foamDiffusionWeight(2, 4, 1 / 60)
 * const blur = foamResampledDiffusionWeight(target, foamTraceFraction(0.3))
 */
export const foamResampledDiffusionWeight = (targetWeight: number, fraction: number): number => {
  return Math.max(targetWeight - (fraction * (1 - fraction)) / 2, 0)
}

/** Arithmetic on a value of type `Value`: numbers on the CPU, shader nodes on the GPU. */
export interface FoamArithmetic<Value> {
  add(value: Value, other: Value | number): Value
  multiply(value: Value, other: Value | number): Value
}

/**
 * The weights of the four texels from one before to two after the traced position's own, along one axis: bilinear
 * interpolation at `fraction` (0 to 1) past the texel, blurred by the diffusion's [w, 1 - 2w, w] (`foamDiffusionWeight`).
 * They sum to 1, so the foam keeps its amount, and their mean lies at `fraction`, so it moves by exactly the back-trace.
 * @example
 * import { foamGatherWeights } from '@earthkit/water/physics'
 *
 * const numbers = {
 *   add: (value: number, other: number) => value + other,
 *   multiply: (value: number, other: number) => value * other,
 * }
 * // The four texels' weights sum to 1.
 * const weights = foamGatherWeights(0.3, 0.1, numbers)
 */
export const foamGatherWeights = <Value>(fraction: Value, weight: Value, arithmetic: FoamArithmetic<Value>): [Value, Value, Value, Value] => {
  const { add, multiply } = arithmetic
  const rest = add(multiply(fraction, -1), 1)
  const centre = add(multiply(weight, -2), 1)

  return [
    multiply(weight, rest),
    add(multiply(weight, fraction), multiply(centre, rest)),
    add(multiply(centre, fraction), multiply(weight, rest)),
    multiply(weight, fraction),
  ]
}
