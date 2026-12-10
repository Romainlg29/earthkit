import { dot, log2, max, min } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * The slopes filtered with their variance (LEAN mapping, Olano & Baker 2010; Bruneton, Neyret & Holzschuch 2010): each
 * cascade's slopes and their mean square are mipmapped together, so a pixel covering many texels reads their mean, and
 * what the mean leaves out, E[s²] − |E[s]|², is the slope variance inside the pixel, which the roughness takes over.
 * Filtered instead of sampled, the short cascades no longer shimmer far away, and the glint keeps the local variance
 * (rougher on a steep patch, glossier on a calm one) instead of the cascade's average.
 */

/**
 * Internal. Levels of a wave texture's mip chain at `gridSize` texels a side, down to 1 × 1: log2(size) + 1.
 * @example
 * // no-check
 * // const levels = waveMipLevelCount(256) // 9
 */
export const waveMipLevelCount = (gridSize: number): number => {
  return Math.floor(Math.log2(gridSize)) + 1
}

/**
 * Internal. Texels a side of level `level` of a wave texture of `gridSize`, at least 1.
 * @example
 * // no-check
 * // const size = waveMipLevelSize(256, 3) // 32
 */
export const waveMipLevelSize = (gridSize: number, level: number): number => {
  return Math.max(gridSize >> level, 1)
}

/**
 * Internal. The mip level a pixel spanning `footprintMeters` on the plane reads from a cascade of `texelMeters` texels: log2 of
 * the texels it covers, as the hardware chooses it, never below 0.
 * @example
 * // no-check
 * // const level = cascadeMipLevel(footprintMeters, texelMeters)
 */
export const cascadeMipLevel = (footprintMeters: number, texelMeters: number): number => {
  return Math.max(Math.log2(footprintMeters / texelMeters), 0)
}

/**
 * Internal. `cascadeMipLevel` in a shader.
 * @example
 * // no-check
 * // const level = cascadeMipLevelNode(footprintMeters, texelMeters) // nodes in, a float node out
 */
export const cascadeMipLevelNode = (footprintMeters: Node<'float'>, texelMeters: Node<'float'>): Node<'float'> => {
  return max(log2(footprintMeters.div(texelMeters)), 0) as unknown as Node<'float'>
}

/**
 * Internal. The slope variance inside a pixel from the filtered moments at mip level `level`: the mean square slope less the
 * square of the mean slope, never negative (half floats round both). Taken in full from level 1 on, and none at level
 * 0, where a pixel covers at most a texel: there, bilinear filtering between neighbours only would make variance of the
 * interpolation, of slopes the drawn normals already resolve.
 * @example
 * // no-check
 * // const variance = filteredSlopeVariance(meanSquareSlope, meanSlopeEast, meanSlopeNorth, level)
 */
export const filteredSlopeVariance = (meanSquareSlope: number, meanSlopeEast: number, meanSlopeNorth: number, level: number): number => {
  return Math.max(meanSquareSlope - meanSlopeEast * meanSlopeEast - meanSlopeNorth * meanSlopeNorth, 0) * Math.min(Math.max(level, 0), 1)
}

/**
 * Internal. `filteredSlopeVariance` in a shader.
 * @example
 * // no-check
 * // const variance = filteredSlopeVarianceNode(meanSquareSlope, meanSlope, level) // nodes in, a float node out
 */
export const filteredSlopeVarianceNode = (meanSquareSlope: Node<'float'>, meanSlope: Node<'vec2'>, level: Node<'float'>): Node<'float'> => {
  return max(meanSquareSlope.sub(dot(meanSlope, meanSlope)), 0).mul(min(max(level, 0), 1)) as unknown as Node<'float'>
}
