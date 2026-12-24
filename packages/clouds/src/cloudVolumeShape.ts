import type { Node } from 'three/webgpu'
import { If, float, inverseSqrt, max, mix, saturate, smoothstep, texture3D, vec3 } from 'three/tsl'
import {
  type CloudEnvelope,
  DETAIL_NOISE_MEAN,
  HEAPED_BASE_EROSION_SHARE,
  HEAPED_TOP_EROSION_SHARE,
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
  NOISE_FADE_TILE_SHARE,
  STRATOCUMULUS_LOWEST_TOP,
  STRATOCUMULUS_TOP_NARROWING,
  VOLUME_CELL_THRESHOLD_FLOOR,
  VOLUME_CELL_THRESHOLD_RANGE,
  VOLUME_BILLOW_RISE,
  VOLUME_CELL_VERTICALITY,
  VOLUME_CREASE_SHADE,
  VOLUME_DETAIL_EROSION,
  VOLUME_DETAIL_FLOOR,
  VOLUME_DETAIL_REACH,
  VOLUME_DETAIL_TILE_KILOMETERS,
  VOLUME_FINE_EROSION,
  VOLUME_FINE_TILE_KILOMETERS,
  VOLUME_FINE_WARP_KILOMETERS,
  STRATUS_EROSION_SHARE,
  VOLUME_DENSITY_CONTRAST,
  VOLUME_LARGE_SHAPE_SCALE,
  VOLUME_LARGE_SHAPE_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
} from './cloudNodes.js'
import { type CloudNoiseTextures } from './cloudMarchTypes.js'

/**
 * Stratus' density at a height in the layer, past 1 inside (see `cloudAt`): one sheet, its lumps pressed flat, from a soft base to a narrowing top.
 *
 * @internal
 */
export const stratusDensity = (lumps: Node<'float'>, height: Node<'float'>, { coverage, top }: CloudEnvelope): Node<'float'> => {
  const profile = saturate(height.div(STRATUS_BASE_SOFTNESS)).mul(float(1).sub(smoothstep(top.mul(STRATUS_TOP_NARROWING), top, height)))

  return max(
    lumps
      .mul(1 - STRATUS_SHAPE_FLOOR)
      .add(STRATUS_SHAPE_FLOOR)
      .mul(profile)
      .sub(float(1).sub(coverage))
      .mul(VOLUME_DENSITY_CONTRAST),
    0,
  ) as unknown as Node<'float'>
}

/** A point of the clouds' volume: where in the noise, how high in the layer (a share of its thickness), and what a pixel or step there spans. @internal */
export interface CloudPoint {
  noisePoint: Node<'vec3'>
  height: Node<'float'>
  footprintKilometers: Node<'float'>
}

/**
 * Where a heaped cloud is read: a point of the volume, with the noise textures, the noise's evolution and the layer's
 * thickness.
 *
 * @internal
 */
export interface HeapedCloudPoint extends CloudPoint {
  textures: CloudNoiseTextures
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
  { textures, noisePoint, height, evolving, thicknessKilometers, footprintKilometers }: HeapedCloudPoint,
  { coverage, top, size, upNoise, heaping }: CloudEnvelope,
): Node<'float'> => {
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
  const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(strength)).toConst()
  const profile = saturate(height.sub(cellBase).div(top.mul(VOLUME_BASE_ROUNDING))).mul(
    float(1).sub(smoothstep(cellTop.mul(mix(float(STRATOCUMULUS_TOP_NARROWING), float(CUMULUS_TOP_NARROWING), cumulus)), cellTop, height)),
  )

  const uncarved = profile.mul(strength).toConst()
  const density = float(0).toVar()

  // The billows only carve: outside the cells (most of what a ray crosses in a cumulus field) they are not read.
  If(uncarved.greaterThan(0), () => {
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
    // Billows finer than the pixel or the step would only shimmer: they fade to the noise's mean, which keeps the cover.
    const shownLumps = mix(
      float(SHAPE_NOISE_MEAN),
      lumps,
      saturate(
        float(VOLUME_SHAPE_TILE_KILOMETERS * HEAPED_BILLOW_TILE_SHARE * NOISE_FADE_TILE_SHARE)
          .div(footprintKilometers)
          .sub(1),
      ),
    )
    const rise = saturate(height.sub(cellBase).div(max(cellTop.sub(cellBase), 1e-3)))
    const erosion = float(1)
      .sub(shownLumps)
      .mul(VOLUME_CELL_EROSION)
      .mul(mix(float(HEAPED_BASE_EROSION_SHARE), float(HEAPED_TOP_EROSION_SHARE), rise))

    density.assign(max(uncarved.sub(erosion).mul(VOLUME_DENSITY_CONTRAST), 0))
  })

  return density as unknown as Node<'float'>
}

/**
 * What the detail noise does at a point `depth` densities inside a cloud (`CloudShading.cloudAt`): how much density it
 * erodes, and how its creases dim the light and its bumps gather it (about 1). Two reads near the camera, one farther, none deep inside. Why:
 * docs/spike/SPIKE.md, "Clouds: torn edges".
 *
 * @internal
 */
export const cloudDetail = (
  { textures, noisePoint, height, footprintKilometers }: CloudPoint & { textures: CloudNoiseTextures },
  { top, lumpiness }: CloudEnvelope,
  depth: Node<'float'>,
): { erosion: Node<'float'>; creases: Node<'float'> } => {
  // Detail finer than the pixel or the step would only shimmer: it fades out.
  const fade = (tileKilometers: number): Node<'float'> =>
    saturate(
      float(tileKilometers * NOISE_FADE_TILE_SHARE)
        .div(footprintKilometers)
        .sub(1),
    ).toConst() as unknown as Node<'float'>
  // Wisps at the base, billows above (Schneider 2015): the detail noise eats the base as it is, the top inverted.
  const rise = saturate(height.div(top).mul(VOLUME_BILLOW_RISE)).toConst()
  const carved = (noise: Node<'float'>): Node<'float'> => mix(noise, float(1).sub(noise), rise).sub(DETAIL_NOISE_MEAN) as unknown as Node<'float'>
  const read = (point: Node<'vec3'>, tileKilometers: number): Node<'float'> =>
    texture3D(textures.detail, point.div(tileKilometers)).level(float(0)).r as unknown as Node<'float'>
  // How far the noise eats, about its mean: the bumps (negative) and the creases between them.
  const relief = float(0).toVar()
  const erosion = float(0).toVar()

  If(depth.lessThan(VOLUME_DETAIL_REACH), () => {
    const coarseFade = fade(VOLUME_DETAIL_TILE_KILOMETERS)
    const fineFade = fade(VOLUME_FINE_TILE_KILOMETERS)

    If(coarseFade.greaterThan(0), () => {
      const coarse = read(noisePoint, VOLUME_DETAIL_TILE_KILOMETERS).toConst()

      relief.assign(carved(coarse).mul(coarseFade).mul(VOLUME_DETAIL_EROSION))
      If(fineFade.greaterThan(0), () => {
        const bent = noisePoint.add(vec3(coarse, depth.mul(0.5), coarse.negate()).mul(VOLUME_FINE_WARP_KILOMETERS))

        relief.addAssign(carved(read(bent, VOLUME_FINE_TILE_KILOMETERS)).mul(fineFade).mul(VOLUME_FINE_EROSION))
      })
      erosion.assign(relief.add(coarseFade.mul(VOLUME_DETAIL_EROSION * (DETAIL_NOISE_MEAN - VOLUME_DETAIL_FLOOR))))
      // A flat sheet is smooth: it is carved less, and so its creases are shallower.
      const share = mix(float(STRATUS_EROSION_SHARE), float(1), lumpiness).toConst()

      erosion.mulAssign(share)
      relief.mulAssign(share)
    })
  })
  // The creases fade towards the depth where the noise stops being read.
  const creases = float(1).sub(relief.mul(VOLUME_CREASE_SHADE).mul(saturate(float(1).sub(depth.div(VOLUME_DETAIL_REACH)))))

  return { erosion: erosion as unknown as Node<'float'>, creases: max(creases, 0).toConst() as unknown as Node<'float'> }
}
