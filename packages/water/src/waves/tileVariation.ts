import { cos, float, fract, length, sin, smoothstep, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * Each cascade is one periodic tile of waves, so on its own it repeats: from a few hundred metres up, the same crests
 * and the same foam come back on a grid. To break the grid, every cascade but the smallest is read twice: as itself,
 * and as a second copy `WAVE_TILE_VARIATION_SCALE` times larger and shifted by `WAVE_TILE_VARIATION_OFFSET`, whose
 * tiles fall on another grid. The two are mixed by weights that drift over a couple of tiles (`tileVariationWeights`),
 * so no two tiles hold the same mix. (The smallest, 2.1 m by default, is filtered to its mean a few metres from the
 * camera, and near it the close-up detail's turned copies already cover its repeats.)
 *
 * The copy is the same sea scaled up: its heights and displacements times the scale, its slopes, their derivatives and
 * their mean square as they are. The weights (cos θ, sin θ / scale) keep the height variance, so the sea is as tall as
 * its sea state everywhere (the mesh's breaking cap, the probes and boats rely on it); where the copy shows, its slopes
 * are gentler by up to 1 / scale, and the slope variance it leaves out goes to the roughness, as a filtered cascade's.
 * The copy runs on the original's clock, so its waves, longer by the scale, move about 11 % faster than deep water's
 * would: invisible from the heights where the copy matters.
 *
 * The two grids meet again wherever a point reads the same texel in both copies, every `scale / (scale − 1)` (about
 * 5.2) tiles: there the copies match and would add up, so the weights give the first copy alone around those points.
 */

/** How much larger the second copy of each cascade is read: no small whole ratio, so its tiles drift across the first's. */
export const WAVE_TILE_VARIATION_SCALE = 1.236
/** Where the second copy starts, in tiles of the first: far from both its corners, so the two copies are unrelated. */
export const WAVE_TILE_VARIATION_OFFSET = [0.37, 0.61] as const
/**
 * The waves of the noise that mixes the copies, in tiles of the cascade: about two tiles each, so neighbouring tiles
 * take different mixes. The mix's own slope, which the shading leaves out, stays small beside most of the waves'.
 */
const WAVE_TILE_VARIATION_WAVELENGTHS = [1.7, 2.3, 3.1] as const
/** Their directions, radians: well apart, so their sum has no single direction or period. */
const WAVE_TILE_VARIATION_DIRECTIONS_RADIANS = [0.4, 2.5, 4.4] as const
/** How far each cascade's noise is turned from the previous one's, radians: the cascades never mix in step. */
const WAVE_TILE_VARIATION_TURN_PER_CASCADE_RADIANS = 1.9
/** How far the noise must swing to take one copy alone: where it sits within ±this, the two are mixed. */
const WAVE_TILE_VARIATION_MIX_RANGE = 1.2
/**
 * Within what distance of a point where the two copies read the same texel (tiles) the second copy gives way to the
 * first, from the inner to the outer: there the two copies are alike over a good part of a tile.
 */
const WAVE_TILE_VARIATION_COINCIDENCE_TILES = [0.12, 0.32] as const

/** The three waves of cascade `index`'s noise, whose sum lies in [-3, 3] (the CPU and the GPU share them). */
const noiseTerms = (index: number): { x: number; y: number; frequency: number; phase: number }[] => {
  return WAVE_TILE_VARIATION_WAVELENGTHS.map((wavelength, term) => {
    const direction = WAVE_TILE_VARIATION_DIRECTIONS_RADIANS[term]! + index * WAVE_TILE_VARIATION_TURN_PER_CASCADE_RADIANS

    return { x: Math.cos(direction), y: Math.sin(direction), frequency: (2 * Math.PI) / wavelength, phase: 1.3 * term + 0.7 * index }
  })
}

/** How far the second copy's coordinates run ahead of the first's per tile: they read the same texel where the lag is whole. */
const LAG_PER_TILE = 1 - 1 / WAVE_TILE_VARIATION_SCALE

const smoothstepNumber = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1)

  return t * t * (3 - 2 * t)
}

/**
 * The weights of cascade `index`'s two copies at a point given in its tiles (metres over its length):
 * (cos θ, sin θ / `WAVE_TILE_VARIATION_SCALE`), θ from 0 (the first copy alone) to π/2 (the second alone), drifting with
 * the noise, and 0 near where the copies coincide. The height variance they mix, a² + b² scale², is always 1.
 * @example
 * import { tileVariationWeights } from '@earthkit/water/physics'
 *
 * // The mix of cascade 1's two copies at tile (3.2, 0.4).
 * const [first, second] = tileVariationWeights(1, 3.2, 0.4)
 */
export const tileVariationWeights = (index: number, tileX: number, tileY: number): [number, number] => {
  let sum = 0

  for (const term of noiseTerms(index)) sum += Math.sin((term.x * tileX + term.y * tileY) * term.frequency + term.phase)

  const lagX = tileX * LAG_PER_TILE - WAVE_TILE_VARIATION_OFFSET[0]
  const lagY = tileY * LAG_PER_TILE - WAVE_TILE_VARIATION_OFFSET[1]
  const fromCoincidence = Math.hypot(lagX - Math.floor(lagX + 0.5), lagY - Math.floor(lagY + 0.5))
  const angle =
    smoothstepNumber(-WAVE_TILE_VARIATION_MIX_RANGE, WAVE_TILE_VARIATION_MIX_RANGE, sum) *
    smoothstepNumber(...WAVE_TILE_VARIATION_COINCIDENCE_TILES, fromCoincidence) *
    (Math.PI / 2)

  return [Math.cos(angle), Math.sin(angle) / WAVE_TILE_VARIATION_SCALE]
}

/**
 * Internal. `tileVariationWeights` in a shader, at `tile` (the point in the cascade's tiles).
 * @example
 * // no-check
 * // const weights = tileVariationWeightsNode(cascadeIndex, tileNode) // a vec2 node in, a vec2 node out
 */
export const tileVariationWeightsNode = (index: number, tile: Node<'vec2'>): Node<'vec2'> => {
  let sum: Node = float(0)

  for (const term of noiseTerms(index)) {
    sum = (sum as Node<'float'>).add(sin(tile.x.mul(term.x).add(tile.y.mul(term.y)).mul(term.frequency).add(term.phase)))
  }

  const lag = tile.mul(LAG_PER_TILE).sub(vec2(...WAVE_TILE_VARIATION_OFFSET))
  const fromCoincidence = length(fract(lag.add(0.5)).sub(0.5))
  const angle = smoothstep(-WAVE_TILE_VARIATION_MIX_RANGE, WAVE_TILE_VARIATION_MIX_RANGE, sum as Node<'float'>)
    .mul(smoothstep(...WAVE_TILE_VARIATION_COINCIDENCE_TILES, fromCoincidence))
    .mul(Math.PI / 2)

  return vec2(cos(angle), sin(angle).div(WAVE_TILE_VARIATION_SCALE)) as unknown as Node<'vec2'>
}
