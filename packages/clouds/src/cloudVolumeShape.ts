import type { Node } from 'three/webgpu'
import { float, inverseSqrt, mix, saturate, smoothstep, texture3D } from 'three/tsl'
import {
  type CloudEnvelope,
  SHAPE_NOISE_MEAN,
  STRATUS_BASE_SOFTNESS,
  STRATUS_SHAPE_FLOOR,
  STRATUS_TOP_NARROWING,
  VOLUME_BASE_LIFT,
  VOLUME_BASE_ROUNDING,
  VOLUME_CELL_EDGE_SOFTNESS,
  VOLUME_CELL_EROSION,
  VOLUME_CELL_LOWEST_TOP,
  VOLUME_CELL_THRESHOLD_FLOOR,
  VOLUME_CELL_THRESHOLD_RANGE,
  VOLUME_CELL_VERTICALITY,
  VOLUME_DENSITY_CONTRAST,
  VOLUME_LARGE_SHAPE_SCALE,
  VOLUME_LARGE_SHAPE_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_TOP_NARROWING,
} from './cloudNodes.js'
import { type CloudNoiseTextures } from './cloudMarchTypes.js'

/**
 * Stratus' density at a height in the layer: one sheet, its lumps pressed flat, from a soft base to a narrowing top.
 *
 * @internal
 */
export const stratusDensity = (lumps: Node<'float'>, height: Node<'float'>, { coverage, top }: CloudEnvelope): Node<'float'> => {
  const profile = saturate(height.div(STRATUS_BASE_SOFTNESS)).mul(float(1).sub(smoothstep(top.mul(STRATUS_TOP_NARROWING), top, height)))

  return saturate(
    lumps
      .mul(1 - STRATUS_SHAPE_FLOOR)
      .add(STRATUS_SHAPE_FLOOR)
      .mul(profile)
      .sub(float(1).sub(coverage))
      .mul(VOLUME_DENSITY_CONTRAST),
  ) as unknown as Node<'float'>
}

/**
 * Where a heaped cloud is read: the point in the drifted noise, its height as a share of the thickness, the lumps read
 * there, the noise's evolution and the layer's thickness.
 *
 * @internal
 */
export interface HeapedCloudPoint {
  textures: CloudNoiseTextures
  noisePoint: Node<'vec3'>
  height: Node<'float'>
  lumps: Node<'float'>
  evolving: Node<'vec3'>
  thicknessKilometers: Node<'float'>
}

/**
 * Heaped clouds' density: single cells from the noise read where the column meets the base (small and large cells
 * mixed), each tall and low-based in its core, short and lifted at its edge, its outline carved by the lumps.
 *
 * @internal
 */
export const heapedDensity = (
  { textures, noisePoint, height, lumps, evolving, thicknessKilometers }: HeapedCloudPoint,
  { coverage, top, size, upNoise }: CloudEnvelope,
): Node<'float'> => {
  const columnPoint = noisePoint.sub(upNoise.mul(height.mul(thicknessKilometers).mul(VOLUME_CELL_VERTICALITY))).toConst()
  const small = texture3D(textures.shape, columnPoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(evolving).add(0.61)).level(float(0)).r
  const large = texture3D(
    textures.shape,
    columnPoint
      .div(VOLUME_SHAPE_TILE_KILOMETERS * VOLUME_LARGE_SHAPE_SCALE)
      .add(evolving)
      .add(0.37),
  ).level(float(0)).r
  const share = size.mul(VOLUME_LARGE_SHAPE_SHARE).toConst()
  const spread = inverseSqrt(float(1).sub(share).mul(float(1).sub(share)).add(share.mul(share)))
  const cell = mix(small, large, share).sub(SHAPE_NOISE_MEAN).mul(spread).add(SHAPE_NOISE_MEAN)
  // The cover as the share of columns in a cell: the noise's quantiles, close enough.
  const threshold = float(1).sub(coverage).mul(VOLUME_CELL_THRESHOLD_RANGE).add(VOLUME_CELL_THRESHOLD_FLOOR)
  const strength = saturate(cell.sub(threshold).div(VOLUME_CELL_EDGE_SOFTNESS)).toConst()
  const cellTop = top.mul(mix(float(VOLUME_CELL_LOWEST_TOP), float(1), strength)).toConst()
  const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(strength))
  const profile = saturate(height.sub(cellBase).div(top.mul(VOLUME_BASE_ROUNDING))).mul(
    float(1).sub(smoothstep(cellTop.mul(VOLUME_TOP_NARROWING), cellTop, height)),
  )

  return saturate(profile.mul(strength).sub(float(1).sub(lumps).mul(VOLUME_CELL_EROSION)).mul(VOLUME_DENSITY_CONTRAST)) as unknown as Node<'float'>
}
