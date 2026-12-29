import type { Node } from 'three/webgpu'
import { If, float, max, min, mix, pow, saturate, smoothstep, texture3D, vec3 } from 'three/tsl'
import {
  type CloudEnvelope,
  DETAIL_NOISE_MEAN,
  HEAPED_BASE_BILLOWS,
  HEAPED_BILLOW_REACH,
  HEAPED_BILLOW_TILE_KILOMETERS,
  HEAPED_CELL_EVOLUTION_SHARE,
  HEAPED_CELL_SOFTNESS,
  HEAPED_CELL_TILE_KILOMETERS,
  HEAPED_EDGE_KILOMETERS,
  HEAPED_FLANK_DENSITY,
  HEAPED_TOP_BILLOWS,
  SHAPE_NOISE_MEAN,
  STRATUS_BASE_SOFTNESS,
  STRATUS_SHAPE_FLOOR,
  STRATUS_TOP_NARROWING,
  VOLUME_BASE_LIFT,
  CUMULUS_LOWEST_TOP,
  CUMULUS_MEAN_DENSITY,
  CUMULUS_MEAN_DENSITY_POWER,
  STRATOCUMULUS_MEAN_DENSITY,
  VOLUME_MEAN_DENSITY,
  NOISE_FADE_TILE_SHARE,
  STRATOCUMULUS_LOWEST_TOP,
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
  VOLUME_DENSITY_CONTRAST,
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

/**
 * The clouds' mean density below their top, gaps included, against their densest.
 *
 * @internal
 */
export const cloudMeanDensity = ({ coverage, heaping, lumpiness }: CloudEnvelope): Node<'float'> => {
  const stratocumulus = coverage.mul(STRATOCUMULUS_MEAN_DENSITY)
  const cumulus = pow(coverage, CUMULUS_MEAN_DENSITY_POWER).mul(CUMULUS_MEAN_DENSITY)
  const heaped = mix(stratocumulus, cumulus, saturate(heaping.mul(2).sub(1)))

  return mix(coverage.mul(coverage).mul(VOLUME_MEAN_DENSITY), heaped, lumpiness) as unknown as Node<'float'>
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
 * How far inside its cloud the column at a point stands: over 0 in a cloud, 1 and more in its core. Read where the column meets the base.
 *
 * @internal
 */
export const heapedStrength = (
  { textures, noisePoint, height, evolving, thicknessKilometers }: Omit<HeapedCloudPoint, 'footprintKilometers'>,
  { coverage, upNoise }: Pick<CloudEnvelope, 'coverage' | 'upNoise'>,
): Node<'float'> => {
  const columnPoint = noisePoint.sub(upNoise.mul(height.mul(thicknessKilometers).mul(VOLUME_CELL_VERTICALITY))).toConst()
  const cellPoint = columnPoint.div(HEAPED_CELL_TILE_KILOMETERS).add(evolving.mul(HEAPED_CELL_EVOLUTION_SHARE)).add(0.37)
  const cell = texture3D(textures.cells, cellPoint).level(float(0)).r

  // The cells' values are spread evenly, so this leaves `coverage` of the columns in a cloud.
  return cell.sub(float(1).sub(coverage)).div(HEAPED_CELL_SOFTNESS).toConst() as unknown as Node<'float'>
}

/**
 * How high a heaped cell's top stands, as a share of the thickness, `inside` it (its saturated strength) under the clouds' `top`:
 * from its edge's (`STRATOCUMULUS_LOWEST_TOP` to `CUMULUS_LOWEST_TOP` with `cumulus`) up to `top` in its core, between a cone and a dome.
 *
 * @internal
 */
export const heapedCellTop = (inside: Node<'float'>, top: Node<'float'>, cumulus: Node<'float'>): Node<'float'> => {
  const rising = inside.mul(float(3).sub(inside)).mul(0.5)

  return top.mul(mix(mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), cumulus), float(1), rising)).toConst() as unknown as Node<'float'>
}

/**
 * Heaped clouds' density: how deep inside a single cloud the point is, against `HEAPED_EDGE_KILOMETERS`. A cell read where the column
 * meets the base says where a cloud stands and how far inside it the column is; the cloud rises with that to a rounded head, and billows push
 * its surface in and out, more towards the head. Stratocumulus' cells are broad and flat-topped, cumulus' tower. Why: docs/spike/SPIKE.md, "Clouds: the volume's shape".
 *
 * @internal
 */
export const heapedDensity = (
  { textures, noisePoint, height, evolving, thicknessKilometers, footprintKilometers }: HeapedCloudPoint,
  { coverage, top, upNoise, heaping }: CloudEnvelope,
): Node<'float'> => {
  // Stratocumulus (0) to cumulus (1): broad cells with flat tops, or towers rising from their cores to rounded heads.
  const cumulus = saturate(heaping.mul(2).sub(1)).toConst()
  const strength = heapedStrength({ textures, noisePoint, height, evolving, thicknessKilometers }, { coverage, upNoise })
  const density = float(0).toVar()

  // Outside the clouds (most of what a ray crosses in a cumulus field) the billows, which reach a little past them, are not read.
  If(strength.greaterThan(-HEAPED_BILLOW_REACH).and(coverage.greaterThan(0)), () => {
    const inside = saturate(strength).toConst()
    const cellTop = heapedCellTop(inside, top, cumulus)
    const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(inside))
    const lumps = texture3D(textures.shape, noisePoint.div(HEAPED_BILLOW_TILE_KILOMETERS).add(evolving).add(0.19)).level(float(0)).r
    // Billows finer than the pixel or the step would only shimmer: they fade to the noise's mean, which keeps the cover.
    const shownLumps = saturate(
      float(HEAPED_BILLOW_TILE_KILOMETERS * NOISE_FADE_TILE_SHARE)
        .div(footprintKilometers)
        .sub(1),
    )
    const rise = saturate(height.div(max(cellTop, 1e-3)))
    const pushed = lumps
      .sub(SHAPE_NOISE_MEAN)
      .mul(shownLumps)
      .mul(mix(float(HEAPED_BASE_BILLOWS), float(HEAPED_TOP_BILLOWS), rise))
      // Down to none at their reach outside the cell, where they stop being read: cut there, they ended in sheer walls.
      .mul(saturate(strength.div(HEAPED_BILLOW_REACH).add(1)))
    const edges = thicknessKilometers.div(HEAPED_EDGE_KILOMETERS).toConst()
    const underTop = cellTop.sub(height).mul(edges)
    const overBase = height.sub(cellBase).mul(edges)

    density.assign(max(min(min(strength.mul(HEAPED_FLANK_DENSITY), underTop).add(pushed), overBase), 0))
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
  { top, carving }: CloudEnvelope,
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

  If(depth.lessThan(VOLUME_DETAIL_REACH).and(carving.greaterThan(0)), () => {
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

      erosion.mulAssign(carving)
      relief.mulAssign(carving)
    })
  })
  // The creases fade towards the depth where the noise stops being read.
  const creases = float(1).sub(relief.mul(VOLUME_CREASE_SHADE).mul(saturate(float(1).sub(depth.div(VOLUME_DETAIL_REACH)))))

  return { erosion: erosion as unknown as Node<'float'>, creases: max(creases, 0).toConst() as unknown as Node<'float'> }
}
