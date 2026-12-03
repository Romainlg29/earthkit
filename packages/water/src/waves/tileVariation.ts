import { cos, float, sin, smoothstep, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * Each cascade is one periodic tile of waves, so on its own it repeats: from a few hundred metres up, the same crests
 * and the same foam come back on a grid. To break the grid, every cascade is read twice: as itself, and as a second
 * copy `WAVE_TILE_VARIATION_SCALE` times larger and shifted by `WAVE_TILE_VARIATION_OFFSET`, whose tiles fall on another
 * grid that never lines up with the first. The two are mixed by weights (a, b) with a² + b² = 1 that drift over a couple
 * of tiles (`tileVariationWeights`), so no two tiles hold the same mix: the slope variance is kept, the repeats are gone.
 *
 * The copy is the same sea scaled up (heights and displacements times the scale, slopes, their derivatives and their
 * mean square as they are), so its slopes stay the derivatives of its heights and its waves are as steep as the first's.
 */

/** How much larger the second copy of each cascade is read: irrational enough that its tiles never line up with the first's. */
export const WAVE_TILE_VARIATION_SCALE = 1.236
/** Where the second copy starts, in tiles of the first: far from both its corners, so the two copies are unrelated. */
export const WAVE_TILE_VARIATION_OFFSET = [0.37, 0.61] as const
/**
 * The waves of the noise that mixes the copies, in tiles of the cascade: about two tiles each, so neighbouring tiles
 * take different mixes, and long enough against the waves that the mix's own slope is negligible beside theirs.
 */
const WAVE_TILE_VARIATION_WAVELENGTHS = [1.7, 2.3, 3.1] as const
/** Their directions, radians: well apart, so their sum has no single direction or period. */
const WAVE_TILE_VARIATION_DIRECTIONS_RADIANS = [0.4, 2.5, 4.4] as const
/** How far each cascade's noise is turned from the previous one's, radians: the cascades never mix in step. */
const WAVE_TILE_VARIATION_TURN_PER_CASCADE_RADIANS = 1.9

/** The three waves of cascade `index`'s noise, whose sum lies in [-3, 3] (the CPU and the GPU share them). */
function noiseTerms(index: number): { x: number; y: number; frequency: number; phase: number }[] {
  return WAVE_TILE_VARIATION_WAVELENGTHS.map((wavelength, term) => {
    const direction = WAVE_TILE_VARIATION_DIRECTIONS_RADIANS[term]! + index * WAVE_TILE_VARIATION_TURN_PER_CASCADE_RADIANS
    return { x: Math.cos(direction), y: Math.sin(direction), frequency: (2 * Math.PI) / wavelength, phase: 1.3 * term + 0.7 * index }
  })
}

/** How far the noise must swing to take one copy alone: where it sits within ±this, the two are mixed. */
const WAVE_TILE_VARIATION_MIX_RANGE = 1.2

/**
 * The weights of cascade `index`'s two copies at a point given in its tiles (metres over its length): (cos θ, sin θ),
 * θ from 0 (the first copy alone) to π/2 (the second alone), drifting with the noise.
 */
export function tileVariationWeights(index: number, tileX: number, tileY: number): [number, number] {
  let sum = 0
  for (const term of noiseTerms(index)) sum += Math.sin((term.x * tileX + term.y * tileY) * term.frequency + term.phase)
  const t = Math.min(Math.max((sum + WAVE_TILE_VARIATION_MIX_RANGE) / (2 * WAVE_TILE_VARIATION_MIX_RANGE), 0), 1)
  const angle = t * t * (3 - 2 * t) * (Math.PI / 2)
  return [Math.cos(angle), Math.sin(angle)]
}

/** `tileVariationWeights` in a shader, at `tile` (the point in the cascade's tiles). */
export function tileVariationWeightsNode(index: number, tile: Node<'vec2'>): Node<'vec2'> {
  let sum: Node = float(0)
  for (const term of noiseTerms(index)) {
    sum = (sum as Node<'float'>).add(sin(tile.x.mul(term.x).add(tile.y.mul(term.y)).mul(term.frequency).add(term.phase)))
  }
  const angle = smoothstep(-WAVE_TILE_VARIATION_MIX_RANGE, WAVE_TILE_VARIATION_MIX_RANGE, sum as Node<'float'>).mul(Math.PI / 2)
  return vec2(cos(angle), sin(angle)) as unknown as Node<'vec2'>
}
