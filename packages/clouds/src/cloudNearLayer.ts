import type { Node } from 'three/webgpu'
import { Break, If, Loop, abs, dot, float, max, min, mix, normalize, pow, saturate, select } from 'three/tsl'
import {
  type CloudEnvelope,
  type CloudHit,
  type CloudViewNodes,
  DOME_TOP_LIGHT_GAIN,
  HEAPED_EDGE_KILOMETERS,
  HEAPED_FLANK_DENSITY,
  SHAPE_NOISE_MEAN,
  VOLUME_BASE_LIFT,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_SMALLEST_COVERAGE,
  heapedTop,
} from './cloudNodes.js'
import type { CloudPassFrame, CloudPixelRay } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'
import { SHADOW_CLOUDS_PER_KILOMETER, SHADOW_MOST_CLOUDS, strengthAt } from './cloudShadowTransmittance.js'
import { heapedCellTop, stratusDensity } from './cloudVolumeShape.js'

/**
 * How many times a ray is read, and where: the first height and the step between the next ones, as shares of the clouds' top (`heapedTop`),
 * from below (near the bases, then among the taller cells' sides) and from above (among the heads, then lower); from inside the layer, shares
 * of the way out of it. From below and inside, no read is farther from the span's start than `NEAR_LAYER_FARTHEST_KILOMETERS` times
 * `NEAR_LAYER_FARTHEST_GROWTH` to its index; from above, a grazing ray only meets the heads far out, where it comes down to them.
 *
 * @internal
 */
export const NEAR_LAYER_READS = 3
/** @internal */
export const NEAR_LAYER_BELOW_HEIGHTS = { first: 0.1, step: 0.2 }
/** @internal */
export const NEAR_LAYER_ABOVE_HEIGHTS = { first: 0.6, step: -0.225 }
/** @internal */
export const NEAR_LAYER_INSIDE_SHARES = { first: 0.05, step: 0.225 }
/** The farthest the first read is from the span's start, kilometres, and how much farther each next one may be (1, 4, 16 km: a ray 10° from the layer is read whole). */
const NEAR_LAYER_FARTHEST_KILOMETERS = 1
const NEAR_LAYER_FARTHEST_GROWTH = 4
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
/** How far into the rest of the span its averaged clouds are drawn, as a share of it. */
const REST_DISTANCE_SHARE = 0.25
/** Where the rest of the span starts past the last read, kilometres: about the clear sky between two cells, so a steep ray's gaps stay clear. */
const REST_GAP_KILOMETERS = 4

/**
 * How far from the span's start (`spanKilometers` long) read `index` is, at its `share` of the span: no farther than its farthest, but `fromAbove`.
 *
 * @internal
 */
export const nearLayerReadOffset = (share: number, spanKilometers: number, index: number, fromAbove: boolean): number => {
  return Math.min(share * spanKilometers, fromAbove ? Infinity : NEAR_LAYER_FARTHEST_KILOMETERS * NEAR_LAYER_FARTHEST_GROWTH ** index)
}

/**
 * How much the clouds past the last read cover, at the cells' `coverage`, over the `restKilometers` of the ray after it, past its farthest:
 * the chance of meeting one, as the shadow averages the clouds a long ray meets.
 *
 * @internal
 */
export const nearLayerRestCover = (coverage: number, restKilometers: number): number => {
  return 1 - (1 - coverage) ** Math.min(Math.max(restKilometers - REST_GAP_KILOMETERS, 0) * SHADOW_CLOUDS_PER_KILOMETER, SHADOW_MOST_CLOUDS)
}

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

/** A ray the near layer reads. */
interface NearRay {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  pixelPerKilometer: Node<'float'>
}

/** A heaped cell's top at a strength under `envelope`. */
const cellTopAt = (strength: Node<'float'>, { top, heaping }: CloudEnvelope): Node<'float'> => {
  return heapedCellTop(saturate(strength) as unknown as Node<'float'>, top, saturate(heaping.mul(2).sub(1)) as unknown as Node<'float'>)
}

/** The volume's column at a read: the heaped cell's from its strength, the stratus deck's at its lumps' mean where the clouds are flat. */
const nearColumn = (shading: CloudShading, read: NearRead, envelope: CloudEnvelope): NearColumn => {
  const { drifted, height, blur, side } = read
  const { lumpiness } = envelope
  const strength = strengthAt(shading, { drifted, height }, envelope).toConst() as unknown as Node<'float'>
  const cellTop = cellTopAt(strength, envelope)
  const cellBase = envelope.top
    .mul(VOLUME_BASE_LIFT)
    .mul(float(1).sub(saturate(strength)))
    .toConst()
  const edges = shading.thicknessKilometers.div(HEAPED_EDGE_KILOMETERS).toConst()
  const edge = saturate(strength.add(blur).div(blur.mul(2).add(1 / HEAPED_FLANK_DENSITY)))
  const heapedWeight = edge.mul(saturate(cellTop.sub(height).mul(edges))).mul(saturate(height.sub(cellBase).mul(edges)))
  const deck = saturate(stratusDensity(float(SHAPE_NOISE_MEAN) as unknown as Node<'float'>, height, envelope))
  const weight = mix(deck, heapedWeight, lumpiness).mul(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0)).toConst()
  // A side shows the cloud above where it is met; a base or a head, the whole column.
  const depth = mix(envelope.top.sub(select(side, height, float(0))), cellTop.sub(select(side, height, cellBase)), lumpiness)
  const heapedRise = saturate(height.sub(cellBase).div(max(cellTop.sub(cellBase), 1e-3)))

  return {
    weight,
    depth: saturate(depth.div(heapedTop(envelope.heaping)))
      .mul(weight)
      .toConst(),
    rise: mix(saturate(height.div(envelope.top)), heapedRise, lumpiness).toConst(),
    cellTop,
  } as unknown as NearColumn
}

/** The read at `distanceKilometers` along the ray. */
const readAt = (
  shading: CloudShading,
  { cameraKilometers, direction, pixelPerKilometer }: NearRay,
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

/** Writes the cloud a read found to `hit`, lit as the volume lights its bases, sides and heads; `normal` tilts a head's where `tilted`. */
const writeNearHit = (
  shading: CloudShading,
  { read, column, distanceKilometers, tilted }: { read: NearRead; column: NearColumn; distanceKilometers: Node<'float'>; tilted: Node<'bool'> },
  hit: CloudHit,
  normal: () => Node<'vec3'>,
): void => {
  const { point, up, incidence, descending, side } = read

  hit.distanceKilometers.assign(distanceKilometers)
  hit.point.assign(point)
  hit.opticalDepth.assign(column.depth.mul(shading.maximumOpticalDepth))
  hit.viewOpticalDepth.assign(hit.opticalDepth.div(incidence))
  hit.fromAbove.assign(select(descending, saturate(column.depth.mul(DOME_TOP_LIGHT_GAIN)), select(side, column.rise, float(0))))
  hit.normal.assign(up)
  hit.volumeLook?.assign(1)
  If(descending.and(tilted), () => {
    hit.normal.assign(normal())
  })
}

/** The part of a ray the near layer draws, kilometres: from where the volume ends (or the layer starts) to the look's end, the layer's or the scene's. */
interface NearSpan {
  start: Node<'float'>
  end: Node<'float'>
}

/** Where read `index` goes along the span: its share of it, towards the height it reads, no farther than its farthest. */
const readPlacement = (view: CloudViewNodes, cloudTop: Node<'float'>, { start, end }: NearSpan): ((index: Node<'float'>) => Node<'float'>) => {
  const above = view.scaledOffsetTop.greaterThan(0)
  const below = view.scaledOffsetBase.lessThan(0)
  const pick = (key: 'first' | 'step', aboveShare: Node<'float'>): Node<'float'> =>
    select(
      below,
      cloudTop.mul(NEAR_LAYER_BELOW_HEIGHTS[key]),
      select(above, aboveShare, float(NEAR_LAYER_INSIDE_SHARES[key])),
    ).toConst() as unknown as Node<'float'>
  const firstShare = pick('first', float(1).sub(cloudTop.mul(NEAR_LAYER_ABOVE_HEIGHTS.first)) as unknown as Node<'float'>)
  const shareStep = pick('step', cloudTop.mul(-NEAR_LAYER_ABOVE_HEIGHTS.step) as unknown as Node<'float'>)
  const span = end.sub(start).toConst()

  return index => {
    const farthest = select(above, float(1e9), pow(float(NEAR_LAYER_FARTHEST_GROWTH), index).mul(NEAR_LAYER_FARTHEST_KILOMETERS))

    return start.add(min(firstShare.add(shareStep.mul(index)).mul(span), farthest)).toConst() as unknown as Node<'float'>
  }
}

/** The clouds past the last read, where no read met one: how far along, and how much they cover, averaged as the shadow averages them. */
const restOfSpan = ({ coverage }: CloudEnvelope, end: Node<'float'>, lastKilometers: Node<'float'>): { distance: Node<'float'>; cover: Node<'float'> } => {
  const restKilometers = end.sub(lastKilometers).sub(REST_GAP_KILOMETERS).toConst()
  // `nearLayerRestCover`.
  const cloudsMet = min(max(restKilometers, 0).mul(SHADOW_CLOUDS_PER_KILOMETER), SHADOW_MOST_CLOUDS)

  return {
    distance: lastKilometers.add(max(restKilometers, 0).mul(REST_DISTANCE_SHARE).add(REST_GAP_KILOMETERS)).toConst() as unknown as Node<'float'>,
    cover: float(1)
      .sub(pow(float(1).sub(saturate(coverage)), cloudsMet))
      .mul(coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0))
      .toConst() as unknown as Node<'float'>,
  }
}

/**
 * The volume's own clouds in a sheet, where `'auto'` draws without the volume (`volumeLookKilometers` past its reach): the columns the shadow
 * reads, at up to three points where the ray crosses the layer near the camera, then the clouds past them averaged, with no march. Writes the
 * first cloud met to `hit`. Why: docs/spike/SPIKE.md, "Clouds: a resolution that follows the GPU".
 */
const findNearLayer = (
  shading: CloudShading,
  { view, jitter }: Pick<CloudPassFrame, 'view' | 'jitter'>,
  { direction, sceneKilometers, pixelPerKilometer }: Pick<CloudPixelRay, 'direction' | 'sceneKilometers' | 'pixelPerKilometer'>,
  hit: CloudHit,
): void => {
  const { cameraKilometers } = view
  const slab = shading.slabSegment(view, direction)
  // From where the volume ends, so a fade leaves no gap between them.
  const start = max(max(slab.enter, 0), shading.volumeEndKilometers(jitter)).toConst() as unknown as Node<'float'>
  const end = min(min(slab.leave, sceneKilometers), shading.volumeLookKilometers).toConst() as unknown as Node<'float'>

  If(slab.hits.and(end.greaterThan(start)), () => {
    const startPoint = cameraKilometers.add(direction.mul(start)).toConst()
    const footprintKilometers = max(start.mul(pixelPerKilometer), SMALLEST_FOOTPRINT_KILOMETERS).toConst() as unknown as Node<'float'>
    // The weather, the type and the clouds' envelope change over kilometres: read once, where the span starts.
    const drifted = shading.driftedPoint(startPoint)
    const heaping = shading.heaping(drifted, footprintKilometers).toConst() as unknown as Node<'float'>
    const localCoverage = shading.localCoverage(startPoint, drifted, footprintKilometers).toConst() as unknown as Node<'float'>
    const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>
    const envelope = shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
    const distanceAt = readPlacement(view, heapedTop(heaping).toConst() as unknown as Node<'float'>, { start, end })
    const ray = { cameraKilometers, direction, pixelPerKilometer } as unknown as NearRay
    // Past the look's end the far layer draws: each pixel by its jitter, as they hand over.
    const shown = (distanceKilometers: Node<'float'>): Node<'bool'> =>
      distanceKilometers.lessThan(end).and(shading.farWeight(distanceKilometers).lessThanEqual(jitter)) as unknown as Node<'bool'>

    const rest = restOfSpan(envelope, end, distanceAt(float(NEAR_LAYER_READS - 1) as unknown as Node<'float'>))

    // A loop rather than inlined copies: the clouds' shader is the frame's largest to compile. Its last turn is the rest of the span.
    Loop(NEAR_LAYER_READS + 1, ({ i }) => {
      const isRest = i.equal(NEAR_LAYER_READS)
      const distanceKilometers = select(isRest, rest.distance, distanceAt(float(i) as unknown as Node<'float'>)).toConst() as unknown as Node<'float'>

      If(shown(distanceKilometers), () => {
        const read = readAt(shading, ray, distanceKilometers, i.greaterThan(0) as unknown as Node<'bool'>)
        const cells = nearColumn(shading, read, envelope)
        const restDepth = saturate(envelope.top.div(heapedTop(envelope.heaping))).mul(rest.cover)
        const column = {
          weight: select(isRest, rest.cover, cells.weight).toConst(),
          depth: select(isRest, restDepth, cells.depth),
          rise: select(isRest, float(0.5), cells.rise),
          cellTop: cells.cellTop,
        } as unknown as NearColumn

        If(column.weight.greaterThan(SMALLEST_WEIGHT), () => {
          writeNearHit(shading, { read, column, distanceKilometers, tilted: isRest.not() }, hit, () => headNormal(shading, read, column, envelope))
          Break()
        })
      })
    })
  })
}

/**
 * What draws a pixel's layer: where `'auto'` draws without the volume, the near layer first, then `findLayer` (the far layer) only where it
 * found nothing, behind it. Built only for `'auto'` (`CloudShading.drawsNearLayer`).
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
