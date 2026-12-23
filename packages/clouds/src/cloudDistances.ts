import { HalfFloatType, NearestFilter, RedFormat, type RenderTargetOptions } from 'three'
import { max, min, outputStruct, rtt, texture, vec2 } from 'three/tsl'
import type { Node, RTTNode, TextureNode } from 'three/webgpu'
import { type CloudRaysRead, EDGE_RAYS } from './temporal.js'

/**
 * The distance drawn where a ray meets no cloud, kilometres, and the longest one: past every cloud seen from orbit, and
 * just within half float's range (65,504).
 *
 * @internal
 */
export const NO_CLOUD_KILOMETERS = 65_000

/**
 * Clouds nearer than this are reprojected from here, kilometres: the mist around the camera has no edge to follow, and its
 * true distance, another at each pixel, would leave its grain in the picture (docs/spike/SPIKE.md, "Clouds: in motion").
 */
const NEAREST_REPROJECTION_KILOMETERS = 1.5

/**
 * The clouds drawn at `resolutionScale` of the screen, and in a second target how far away each pixel's are (`kilometers`,
 * a shader variable that drawing `clouds` sets).
 *
 * @internal
 */
export const drawWithDistances = (
  clouds: Node<'vec4'>,
  kilometers: Node<'float'>,
  resolutionScale: number,
): { lowResolution: RTTNode; distances: TextureNode } => {
  const options = { resolutionScale, type: HalfFloatType, depthBuffer: false, count: 2 } as RenderTargetOptions
  const lowResolution = rtt(outputStruct(clouds, min(kilometers, NO_CLOUD_KILOMETERS)) as unknown as Node<'vec4'>, null, null, options) as unknown as RTTNode
  const target = lowResolution.renderTarget!.textures[1]!

  target.format = RedFormat
  target.minFilter = NearestFilter
  target.magFilter = NearestFilter

  return { lowResolution, distances: texture(target) as unknown as TextureNode }
}

/**
 * How far the nearest clouds around a pixel are, from the distances its low-resolution rays found: a cloud's edge moves
 * with the cloud, not with the sky beside it.
 *
 * @internal
 */
export const nearestCloudKilometers = (distances: TextureNode, { aligned, texel }: CloudRaysRead): Node<'float'> => {
  let nearest = distances.sample(aligned).x as unknown as Node<'float'>

  for (const [x, y] of EDGE_RAYS.slice(1)) nearest = min(nearest, distances.sample(aligned.add(texel.mul(vec2(x, y)))).x) as unknown as Node<'float'>

  return max(nearest, NEAREST_REPROJECTION_KILOMETERS) as unknown as Node<'float'>
}
