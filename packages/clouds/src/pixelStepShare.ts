import type { Node } from 'three/webgpu'
import { fract, hash, screenCoordinate, uint } from 'three/tsl'

/** Pixels a row counts for in the seed: wider than any low-resolution target, so that no two pixels share one. */
const SEED_ROW_PIXELS = 16_384

/**
 * How far into a step a pixel's rays start, from 0 to 1, moved on by `frameShare` each frame. Without a pattern: interleaved
 * gradient noise drew parallel lines a few pixels apart on thin clouds. Why: docs/spike/SPIKE.md, "Clouds: the volume's steps".
 *
 * @internal
 */
export const pixelStepShare = (frameShare: Node<'float'>): Node<'float'> => {
  const pixel = uint(screenCoordinate.x).add(uint(screenCoordinate.y).mul(SEED_ROW_PIXELS))

  return fract(hash(pixel).add(frameShare)) as unknown as Node<'float'>
}
