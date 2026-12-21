import type { Node } from 'three/webgpu'
import { float, inverseSqrt, mix, saturate, smoothstep, texture3D } from 'three/tsl'
import {
  type CloudEnvelope,
  BASE_EROSION_SHARE,
  TOP_EROSION_SHARE,
  SHAPE_NOISE_MEAN,
  STRATUS_BASE_SOFTNESS,
  STRATUS_SHAPE_FLOOR,
  STRATUS_TOP_NARROWING,
  VOLUME_BASE_LIFT,
  VOLUME_BASE_ROUNDING,
  VOLUME_CELL_EDGE_SOFTNESS,
  VOLUME_CELL_EROSION,
  CUMULUS_LOWEST_TOP,
  CUMULUS_TOP_NARROWING,
  HEAPED_BILLOW_TILE_SHARE,
  STRATOCUMULUS_LOWEST_TOP,
  STRATOCUMULUS_TOP_NARROWING,
  VOLUME_CELL_THRESHOLD_FLOOR,
  VOLUME_CELL_THRESHOLD_RANGE,
  VOLUME_CELL_VERTICALITY,
  VOLUME_DENSITY_CONTRAST,
  VOLUME_LARGE_SHAPE_SCALE,
  VOLUME_LARGE_SHAPE_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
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
 * Where a heaped cloud is read: the noise textures, the point in the drifted noise, its height as a share of the
 * thickness, the noise's evolution and the layer's thickness.
 *
 * @internal
 */
export interface HeapedCloudPoint {
  textures: CloudNoiseTextures
  noisePoint: Node<'vec3'>
  height: Node<'float'>
  evolving: Node<'vec3'>
  thicknessKilometers: Node<'float'>
}

/**
 * Heaped clouds' density: single cells from the noise read where the column meets the base (small and large cells
 * mixed), each tall and low-based in its core, short and lifted at its edge, its outline carved by billows at a quarter of
 * the shape noise's tile, more towards its head; stratocumulus' cells broad and flat-topped, cumulus' towers rising from their cores.
 *
 * @internal
 */
export const heapedDensity = (
  { textures, noisePoint, height, evolving, thicknessKilometers }: HeapedCloudPoint,
  { coverage, top, size, upNoise, heaping }: CloudEnvelope,
): Node<'float'> => {
  // Billows a quarter of the stratus' lumps across: the cauliflower a cell's surface shows.
  const lumps = texture3D(
    textures.shape,
    noisePoint
      .div(VOLUME_SHAPE_TILE_KILOMETERS * HEAPED_BILLOW_TILE_SHARE)
      .add(evolving)
      .add(0.19),
  )
    .level(float(0))
    .r.toConst()
  // Stratocumulus (0) to cumulus (1): broad cells with flat tops, or towers rising from their cores to rounded heads.
  const cumulus = saturate(heaping.mul(2).sub(1)).toConst()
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
  const cellTop = top.mul(mix(mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), cumulus), float(1), strength)).toConst()
  const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(strength))
  const profile = saturate(height.sub(cellBase).div(top.mul(VOLUME_BASE_ROUNDING))).mul(
    float(1).sub(smoothstep(cellTop.mul(mix(float(STRATOCUMULUS_TOP_NARROWING), float(CUMULUS_TOP_NARROWING), cumulus)), cellTop, height)),
  )

  const rise = saturate(height.div(cellTop))
  const erosion = float(1)
    .sub(lumps)
    .mul(VOLUME_CELL_EROSION)
    .mul(mix(float(BASE_EROSION_SHARE), float(TOP_EROSION_SHARE), rise))

  return saturate(profile.mul(strength).sub(erosion).mul(VOLUME_DENSITY_CONTRAST)) as unknown as Node<'float'>
}
