import type { Node } from 'three/webgpu'
import { Break, If, Loop, abs, dot, float, max, min, mix, normalize, saturate, select, texture3D, vec3 } from 'three/tsl'
import {
  type CloudEnvelope,
  type CloudHit,
  CUMULUS_LOWEST_TOP,
  DOME_TOP_LIGHT_GAIN,
  HEAPED_EDGE_KILOMETERS,
  HEAPED_FLANK_DENSITY,
  STRATOCUMULUS_LOWEST_TOP,
  VOLUME_BASE_LIFT,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_EVOLUTION_SHARE,
  VOLUME_SHAPE_TILE_KILOMETERS,
  VOLUME_SMALLEST_COVERAGE,
  heapedTop,
} from './cloudNodes.js'
import type { CloudPassFrame, CloudPixelRay } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'
import { strengthAt } from './cloudShadowTransmittance.js'
import { stratusDensity } from './cloudVolumeShape.js'
import { cloudNoiseTextures } from './noise.js'

/**
 * How many times a ray is read, and where: the first height and the step between the next ones, as shares of the clouds' top (`heapedTop`),
 * from below (near the bases, then among the taller cells' sides) and from above (among the heads, then lower); from inside the layer, shares
 * of the way out of it. Three reads find 85 to 95 % of the cover a march through the same cells finds at 30 degrees and steeper, three quarters at 10.
 *
 * @internal
 */
export const NEAR_LAYER_READS = 3
/** @internal */
export const NEAR_LAYER_BELOW_HEIGHTS = { first: 0.1, step: 0.2 }
/** @internal */
export const NEAR_LAYER_ABOVE_HEIGHTS = { first: 0.6, step: -0.225 }
const INSIDE_SHARES = { first: 0.05, step: 0.225 }
/** How fast a cell's strength changes across the ground, per kilometre: measured on the cells' texture (0.31 of its values per kilometre, over `HEAPED_CELL_SOFTNESS`). */
const STRENGTH_PER_KILOMETER = 0.7
/** The most a pixel blurs a cell's edge, in its strength: past it, the pixel spans much of a cell, and a wider edge would thin the cover. */
const MOST_BLUR = 0.5
/** How far towards the sun a head's height is read again for its slope, kilometres: about a head's radius. */
const SLOPE_KILOMETERS = 0.3
/** A read fainter than this is a gap: the ray goes on to the next. */
const SMALLEST_WEIGHT = 0.01
/** The narrowest footprint the noise is filtered for, kilometres. */
const SMALLEST_FOOTPRINT_KILOMETERS = 0.01

/**
 * How much of a heaped cloud's edge covers a pixel at a cell's `strength` (`heapedStrength`), when the strength changes by `blur` across the
 * pixel: the volume's flank (full at `1 / HEAPED_FLANK_DENSITY`) up close, spread evenly about the edge farther, so the cover stays the cells'.
 *
 * @internal
 */
export const nearLayerEdge = (strength: number, blur: number): number => {
  return Math.min(Math.max((strength + blur) / (1 / HEAPED_FLANK_DENSITY + 2 * blur), 0), 1)
}

/** What a read of the volume's column finds: how much cloud covers the pixel, how deep it is (against the clouds' top), how high up it is met, its cell. */
interface NearColumn {
  weight: Node<'float'>
  depth: Node<'float'>
  rise: Node<'float'>
  cellTop: Node<'float'>
  strength: Node<'float'>
}

/** A read of the ray: where, how high in the layer (a share of its thickness), and the cosine between the ray and the up there. */
interface NearRead {
  point: Node<'vec3'>
  drifted: Node<'vec3'>
  height: Node<'float'>
  up: Node<'vec3'>
  incidence: Node<'float'>
  blur: Node<'float'>
  /** Whether the ray goes down there, onto the heads, and whether a cloud met there shows its side (a read past the first, going up) rather than its base. */
  descending: Node<'bool'>
  side: Node<'bool'>
}

/** A heaped cell's top at a strength, as a share of the thickness: `heapedDensity`'s `cellTop`. */
const cellTopAt = (strength: Node<'float'>, { top, heaping }: CloudEnvelope): Node<'float'> => {
  const inside = saturate(strength)
  const rising = inside.mul(float(3).sub(inside)).mul(0.5)
  const lowest = mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), saturate(heaping.mul(2).sub(1)))

  return top.mul(mix(lowest, float(1), rising)).toConst() as unknown as Node<'float'>
}

/** The volume's column at a read: the heaped cell's from its strength, the stratus deck's from its lumps where the clouds are flat. */
const nearColumn = (shading: CloudShading, read: NearRead, envelope: CloudEnvelope): NearColumn => {
  const { drifted, height, blur, side } = read
  const strength = strengthAt(shading, { drifted, height }, envelope).toConst() as unknown as Node<'float'>
  const inside = saturate(strength)
  const cellTop = cellTopAt(strength, envelope)
  const cellBase = envelope.top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(inside)).toConst()
  const edges = shading.thicknessKilometers.div(HEAPED_EDGE_KILOMETERS).toConst()
  const edge = saturate(strength.add(blur).div(blur.mul(2).add(1 / HEAPED_FLANK_DENSITY)))
  const weight = edge
    .mul(saturate(cellTop.sub(height).mul(edges)))
    .mul(saturate(height.sub(cellBase).mul(edges)))
    .toVar()
  // A side shows the cloud above where it is met; a base or a head, the whole column.
  const depth = cellTop.sub(select(side, height, cellBase)).toVar()
  const rise = saturate(height.sub(cellBase).div(max(cellTop.sub(cellBase), 1e-3))).toVar()
  const { lumpiness } = envelope

  If(lumpiness.lessThan(1), () => {
    const noisePoint = drifted.add(vec3(shading.seedOffset.zxy).mul(VOLUME_SHAPE_TILE_KILOMETERS))
    const evolving = vec3(0, 0, shading.evolution.mul(VOLUME_EVOLUTION_SHARE))
    const lumps = texture3D(cloudNoiseTextures().shape, noisePoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(evolving)).level(float(0)).r
    const deck = saturate(stratusDensity(lumps, height, envelope))

    weight.assign(mix(deck, weight, lumpiness))
    depth.assign(mix(envelope.top.sub(select(side, height, float(0))), depth, lumpiness))
    rise.assign(mix(saturate(height.div(envelope.top)), rise, lumpiness))
  })

  return {
    weight,
    depth: saturate(depth.div(heapedTop(envelope.heaping)))
      .mul(weight)
      .toConst(),
    rise,
    cellTop,
    strength,
  } as unknown as NearColumn
}

/** The read at `distanceKilometers` along the ray. */
const readAt = (
  shading: CloudShading,
  { cameraKilometers, direction, pixelPerKilometer }: { cameraKilometers: Node<'vec3'>; direction: Node<'vec3'>; pixelPerKilometer: Node<'float'> },
  distanceKilometers: Node<'float'>,
  later: Node<'bool'>,
): NearRead => {
  const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()
  // Height above the base: the point's distance from the centre less the base's radius in its direction.
  const radius = point.length()
  const height = radius
    .sub(radius.div(point.mul(shading.inverseBaseRadii).length()))
    .div(shading.thicknessKilometers)
    .toConst()
  const up = point.mul(shading.inverseSquaredRadii).normalize().toConst()
  const along = dot(direction, up).toConst()
  const incidence = max(abs(along), 0.02).toConst()
  // The pixel stretches along the ray as it grazes the layer: between its width and its length.
  const footprintKilometers = distanceKilometers.mul(pixelPerKilometer).div(incidence.sqrt())

  return {
    point,
    drifted: shading.driftedPoint(point),
    height,
    up,
    incidence,
    blur: min(footprintKilometers.mul(STRENGTH_PER_KILOMETER * 0.5), MOST_BLUR).toConst(),
    descending: along.lessThan(0),
    side: along.greaterThanEqual(0).and(later),
  } as unknown as NearRead
}

/** A head's normal: tilted by its slope towards the sun, read once more there, so the sides turned from it shade. */
const headNormal = (shading: CloudShading, read: NearRead, column: NearColumn, envelope: CloudEnvelope): Node<'vec3'> => {
  const { up, height } = read
  const towardsSun = shading.sunDirection.sub(up.mul(dot(shading.sunDirection, up))).toConst()
  const across = towardsSun.div(max(towardsSun.length(), 1e-3)).toConst()
  const drifted = shading.driftedPoint(read.point.add(across.mul(SLOPE_KILOMETERS)))
  const sunwardTop = cellTopAt(strengthAt(shading, { drifted, height }, envelope), envelope)
  const slope = sunwardTop.sub(column.cellTop).mul(shading.thicknessKilometers.div(SLOPE_KILOMETERS)).mul(envelope.lumpiness)

  return normalize(up.sub(across.mul(slope))) as unknown as Node<'vec3'>
}

/** Writes the cloud a read found to `hit`, lit as the volume lights its bases, sides and heads. */
const writeNearHit = (
  shading: CloudShading,
  { read, column, envelope }: { read: NearRead; column: NearColumn; envelope: CloudEnvelope },
  hit: CloudHit,
): void => {
  const { point, up, incidence, descending, side } = read

  hit.point.assign(point)
  hit.opticalDepth.assign(column.depth.mul(shading.maximumOpticalDepth))
  hit.viewOpticalDepth.assign(hit.opticalDepth.div(incidence))
  hit.fromAbove.assign(select(descending, saturate(column.depth.mul(DOME_TOP_LIGHT_GAIN)), select(side, column.rise, float(0))))
  hit.normal.assign(up)
  hit.volumeLook.assign(1)
  If(descending, () => {
    hit.normal.assign(headNormal(shading, read, column, envelope))
  })
}

/**
 * The volume's own clouds in a sheet, where `'auto'` draws without the volume (`volumeLookKilometers` past its reach): the columns the shadow
 * reads, at up to three points where the ray crosses the layer, with no march. Writes the first cloud met to `hit`. Why: docs/spike/SPIKE.md,
 * "Clouds: a resolution that follows the GPU".
 */
const findNearLayer = (
  shading: CloudShading,
  { view, jitter }: Pick<CloudPassFrame, 'view' | 'jitter'>,
  { direction, sceneKilometers, pixelPerKilometer }: Pick<CloudPixelRay, 'direction' | 'sceneKilometers' | 'pixelPerKilometer'>,
  hit: CloudHit,
): void => {
  const { cameraKilometers } = view
  const slab = shading.slabSegment(view, direction)
  const enter = max(slab.enter, 0).toConst()

  If(slab.hits.and(slab.leave.greaterThan(enter)).and(enter.lessThan(shading.volumeLookKilometers)).and(enter.lessThan(sceneKilometers)), () => {
    const entryFootprint = max(enter.mul(pixelPerKilometer), SMALLEST_FOOTPRINT_KILOMETERS)
    const heaping = shading.heaping(shading.driftedPoint(cameraKilometers.add(direction.mul(enter))), entryFootprint).toConst() as unknown as Node<'float'>
    const cloudTop = heapedTop(heaping).toConst()
    const above = view.scaledOffsetTop.greaterThan(0)
    const below = view.scaledOffsetBase.lessThan(0)
    // Shares of the way through the layer: from below and above, of heights along it, which change about evenly with the distance.
    const firstShare = select(
      below,
      cloudTop.mul(NEAR_LAYER_BELOW_HEIGHTS.first),
      select(above, float(1).sub(cloudTop.mul(NEAR_LAYER_ABOVE_HEIGHTS.first)), float(INSIDE_SHARES.first)),
    ).toConst()
    const shareStep = select(
      below,
      cloudTop.mul(NEAR_LAYER_BELOW_HEIGHTS.step),
      select(above, cloudTop.mul(-NEAR_LAYER_ABOVE_HEIGHTS.step), float(INSIDE_SHARES.step)),
    ).toConst()
    const distanceAt = (share: Node<'float'>): Node<'float'> => mix(enter, slab.leave, share).toConst() as unknown as Node<'float'>
    // The clouds' envelope changes over kilometres: read once, at the middle read.
    const middleKilometers = distanceAt(firstShare.add(shareStep.mul((NEAR_LAYER_READS - 1) / 2)) as unknown as Node<'float'>)
    const middle = cameraKilometers.add(direction.mul(middleKilometers)).toConst()
    const footprintKilometers = max(middleKilometers.mul(pixelPerKilometer), SMALLEST_FOOTPRINT_KILOMETERS).toConst() as unknown as Node<'float'>
    const drifted = shading.driftedPoint(middle)
    const localCoverage = shading.localCoverage(middle, drifted, footprintKilometers).toConst() as unknown as Node<'float'>
    const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
    const envelope = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const volumeEndKilometers = shading.volumeEndKilometers(jitter).toConst()
    const ray = { cameraKilometers, direction, pixelPerKilometer }

    If(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE), () => {
      // A loop rather than inlined copies: the clouds' shader is the frame's largest to compile.
      Loop(NEAR_LAYER_READS, ({ i }) => {
        const distanceKilometers = distanceAt(firstShare.add(shareStep.mul(float(i))) as unknown as Node<'float'>)
        // Before the volume's end the volume draws, past the look's the far layer: each pixel by its jitter, as they hand over.
        const shown = distanceKilometers
          .lessThan(sceneKilometers)
          .and(distanceKilometers.greaterThan(volumeEndKilometers))
          .and(shading.farWeight(distanceKilometers).lessThanEqual(jitter))

        If(shown, () => {
          const read = readAt(shading, ray, distanceKilometers, i.greaterThan(0))
          const column = nearColumn(shading, read, envelope)

          If(column.weight.greaterThan(SMALLEST_WEIGHT), () => {
            hit.distanceKilometers.assign(distanceKilometers)
            writeNearHit(shading, { read, column, envelope }, hit)
            Break()
          })
        })
      })
    })
  })
}

/**
 * What draws a pixel's layer: where `'auto'` draws without the volume, the near layer first, then `findLayer` (the far layer) only where it
 * found nothing, behind it.
 *
 * @internal
 */
export const nearLayerThen = (
  shading: CloudShading,
  { pass, pixel, hit }: { pass: CloudPassFrame; pixel: CloudPixelRay; hit: CloudHit },
  findLayer: () => void,
): (() => void) => {
  if (!shading.drawsNearLayer) return findLayer

  return () => {
    If(shading.volumeLookKilometers.greaterThan(shading.volumeRangeKilometers), () => findNearLayer(shading, pass, pixel, hit))
    If(hit.distanceKilometers.lessThan(0), findLayer)
  }
}
