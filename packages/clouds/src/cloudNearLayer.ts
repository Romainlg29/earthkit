import type { Node } from 'three/webgpu'
import { Break, If, Loop, abs, dot, float, max, min, mix, normalize, pow, saturate, select, sqrt } from 'three/tsl'
import {
  type CloudEnvelope,
  type CloudHit,
  CUMULUS_LOWEST_TOP,
  DOME_TOP_LIGHT_GAIN,
  HEAPED_CELL_SOFTNESS,
  HEAPED_FLANK_DENSITY,
  SHAPE_NOISE_MEAN,
  STRATOCUMULUS_LOWEST_TOP,
  VOLUME_BASE_LIFT,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_SMALLEST_COVERAGE,
  heapedTop,
} from './cloudNodes.js'
import type { CloudPassFrame, CloudPixelRay } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'
import { SHADOW_CLOUDS_PER_KILOMETER, SHADOW_MOST_CLOUDS, strengthAt } from './cloudShadowTransmittance.js'
import { heapedCellTop, stratusDensity } from './cloudVolumeShape.js'
import { CLOUD_ASYMMETRY } from './shell.js'

/**
 * How many cells a ray reads, each step as long as the strength it lacks allows: from cloud to cloud, so a cloud's outline is one shape
 * rather than one per read height. One more read, towards the sun, gives the slope where it meets one.
 *
 * @internal
 */
export const NEAR_LAYER_READS = 3
/** How fast a cell's strength may change per kilometre across the ground (the cells' texture: 1.1 on average, 2.8 in 99 % of it), and up. */
const STRENGTH_GRADIENT_PER_KILOMETER = 1
const STRENGTH_RISE_PER_KILOMETER = 0.5
/** How much farther than that a step goes, climbing or level; coming down, `2 - |along|`, as a grazing ray meets the heads far out. */
const STEP_STRIDE = 1.5
const SMALLEST_STEP_KILOMETERS = 0.2

/** The most a step comes down at once, as a share of the tallest cells' height: a steep ray reads their heads, then lower. */
const NEAR_LAYER_MOST_DESCENT = 0.45
/** How fast a cell's strength changes across the ground, per kilometre, for a pixel's blur. */
const STRENGTH_PER_KILOMETER = 0.7
/** The most a pixel blurs a cell's edge, in its strength: past it, the pixel spans much of a cell, and a wider edge would thin the cover. */
const MOST_BLUR = 0.5
/** How far towards the sun a cell is read again for its slope, kilometres: about a head's radius. */
const SLOPE_KILOMETERS = 0.3
/** A read fainter than this is a gap: the ray goes on to the next. */
const SMALLEST_WEIGHT = 0.01
/** The narrowest footprint the noise is filtered for, kilometres. */
const SMALLEST_FOOTPRINT_KILOMETERS = 0.01
/** How far into the rest of the band its averaged clouds are drawn, as a share of it. */
const REST_DISTANCE_SHARE = 0.25
/** The most opaque a cloud the near layer meets is: under 1, so its optical depth stays finite. */
const MOST_OPACITY = 0.999

/**
 * The least strength (`heapedStrength`) a heaped cell needs to stand at `height` (a share of the thickness) under the clouds' `top`, at
 * `cumulus` 0 to 1 (`heapedCellTop`): above its base and under its head. A ray is inside a cloud where it reads more.
 *
 * @internal
 */
export const nearLayerRequiredStrength = (height: number, top: number, cumulus: number): number => {
  const lowest = STRATOCUMULUS_LOWEST_TOP + (CUMULUS_LOWEST_TOP - STRATOCUMULUS_LOWEST_TOP) * cumulus
  const rising = Math.min(Math.max((height / top - lowest) / (1 - lowest), 0), 1)

  return Math.max((3 - Math.sqrt(9 - 8 * rising)) / 2, 1 - height / (top * VOLUME_BASE_LIFT))
}

/**
 * How far the near layer steps from a read `margin` short of a cloud's strength (negative), kilometres, at the cosine `along` between the
 * ray and the up there, where the strength needed grows by `growthPerKilometer` up: about as far as a cell can come nearer, and coming
 * down, no more than `NEAR_LAYER_MOST_DESCENT` of the tallest cells' `reachKilometers` at once, so a steep ray reads their heads and bases.
 *
 * @internal
 */
export const nearLayerStepKilometers = (margin: number, along: number, growthPerKilometer: number, reachKilometers: number): number => {
  const climbing = along >= 0
  const rise = climbing ? STRENGTH_RISE_PER_KILOMETER : Math.max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER)
  const rate = STRENGTH_GRADIENT_PER_KILOMETER * Math.sqrt(Math.max(1 - along * along, 0)) + Math.abs(along) * rise
  const step = Math.max(-margin / Math.max(rate, 1e-3), SMALLEST_STEP_KILOMETERS) * (climbing ? STEP_STRIDE : 2 + along)

  return climbing ? step : Math.min(step, (NEAR_LAYER_MOST_DESCENT * reachKilometers) / Math.max(-along, 1e-3))
}

/**
 * How much the clouds past the last read cover, at the cells' `coverage`, over the `restKilometers` of the band after it: the chance of
 * meeting one, as the shadow averages the clouds a long ray meets.
 *
 * @internal
 */
export const nearLayerRestCover = (coverage: number, restKilometers: number): number => {
  return 1 - (1 - coverage) ** Math.min(Math.max(restKilometers, 0) * SHADOW_CLOUDS_PER_KILOMETER, SHADOW_MOST_CLOUDS)
}

/**
 * How much of a heaped cloud's edge covers a pixel at a `margin` over the strength its height needs (`nearLayerRequiredStrength`), when the
 * strength changes by `blur` across the pixel: the volume's flank (full at `1 / HEAPED_FLANK_DENSITY`) up close, spread evenly about the
 * edge farther, so the cover stays the cells'.
 *
 * @internal
 */
export const nearLayerEdge = (margin: number, blur: number): number => {
  return Math.min(Math.max((margin + blur) / (1 / HEAPED_FLANK_DENSITY + 2 * blur), 0), 1)
}

/** A read of the ray: where, how high in the layer (a share of its thickness), the up there and the cosine to it, the pixel's blur. */
interface NearRead {
  point: Node<'vec3'>
  drifted: Node<'vec3'>
  height: Node<'float'>
  up: Node<'vec3'>
  along: Node<'float'>
  blur: Node<'float'>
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

/** `nearLayerRequiredStrength` at a read, and how fast it grows per share of the thickness up there (negative by the bases). */
const requiredStrength = (height: Node<'float'>, { top, heaping }: CloudEnvelope): { strength: Node<'float'>; growth: Node<'float'> } => {
  const lowest = mix(float(STRATOCUMULUS_LOWEST_TOP), float(CUMULUS_LOWEST_TOP), saturate(heaping.mul(2).sub(1)))
  const span = top.mul(float(1).sub(lowest)).toConst()
  const share = height.sub(top.mul(lowest)).div(span).toConst()
  const root = sqrt(float(9).sub(saturate(share).mul(8))).toConst()
  const headNeed = float(3).sub(root).mul(0.5)
  const baseLift = top.mul(VOLUME_BASE_LIFT).toConst()
  const baseNeed = float(1).sub(height.div(baseLift))
  const headGrowth = select(share.greaterThan(0).and(share.lessThan(1)), float(2).div(root.mul(span)), float(0))

  return {
    strength: max(headNeed, baseNeed).toConst() as unknown as Node<'float'>,
    growth: select(baseNeed.greaterThan(headNeed), float(-1).div(baseLift), headGrowth).toConst() as unknown as Node<'float'>,
  }
}

/** `nearLayerStepKilometers`. */
const stepKilometers = (margin: Node<'float'>, along: Node<'float'>, growthPerKilometer: Node<'float'>, reachKilometers: Node<'float'>): Node<'float'> => {
  const climbing = along.greaterThanEqual(0)
  const rise = select(climbing, float(STRENGTH_RISE_PER_KILOMETER), max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER))
  const rate = sqrt(max(float(1).sub(along.mul(along)), 0))
    .mul(STRENGTH_GRADIENT_PER_KILOMETER)
    .add(abs(along).mul(rise))
  const step = max(margin.negate().div(max(rate, 1e-3)), SMALLEST_STEP_KILOMETERS).mul(select(climbing, float(STEP_STRIDE), along.add(2)))

  return select(climbing, step, min(step, reachKilometers.mul(NEAR_LAYER_MOST_DESCENT).div(max(along.negate(), 1e-3)))) as unknown as Node<'float'>
}

/** A point's height above the base, as a share of the thickness: its distance from the centre less the base's radius in its direction. */
const heightAt = (shading: CloudShading, point: Node<'vec3'>): Node<'float'> => {
  const radius = point.length()

  return radius
    .sub(radius.div(point.mul(shading.inverseBaseRadii).length()))
    .div(shading.thicknessKilometers)
    .toConst() as unknown as Node<'float'>
}

/** The read at `distanceKilometers` along the ray. */
const readAt = (shading: CloudShading, { cameraKilometers, direction, pixelPerKilometer }: NearRay, distanceKilometers: Node<'float'>): NearRead => {
  const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst() as unknown as Node<'vec3'>
  const up = point.mul(shading.inverseSquaredRadii).normalize().toConst()
  const along = dot(direction, up).toConst()
  // The pixel stretches along the ray as it grazes the layer: between its width and its length.
  const footprintKilometers = distanceKilometers.mul(pixelPerKilometer).div(max(abs(along), 0.02).sqrt())

  return {
    point,
    drifted: shading.driftedPoint(point),
    height: heightAt(shading, point),
    up,
    along,
    blur: min(footprintKilometers.mul(STRENGTH_PER_KILOMETER * 0.5), MOST_BLUR).toConst(),
  } as unknown as NearRead
}

/** What the near layer writes to `hit`: a cloud lit through `depth` of its column (against the clouds' top), as opaque as its `weight`. */
interface NearHit {
  distanceKilometers: Node<'float'>
  point: Node<'vec3'>
  depth: Node<'float'>
  weight: Node<'float'>
  fromAbove: Node<'float'>
  normal: Node<'vec3'>
}

const writeNearHit = (shading: CloudShading, { distanceKilometers, point, depth, weight, fromAbove, normal }: NearHit, hit: CloudHit): void => {
  // `cloudOpacity` inverted: the pixel is as opaque as the cloud covers it, however deep the light goes into it.
  const transmitted = pow(float(1).sub(min(weight, MOST_OPACITY)), 1 / 3)

  hit.distanceKilometers.assign(distanceKilometers)
  hit.point.assign(point)
  hit.opticalDepth.assign(depth.mul(shading.maximumOpticalDepth))
  hit.viewOpticalDepth.assign(
    float(1)
      .div(transmitted)
      .sub(1)
      .div(0.75 * (1 - CLOUD_ASYMMETRY)),
  )
  hit.fromAbove.assign(fromAbove)
  hit.normal.assign(normal)
  hit.volumeLook?.assign(1)
}

/** A read that met a cloud, and the read before it on the ray (at a negative distance when there was none). */
interface NearFound {
  read: NearRead
  distanceKilometers: Node<'float'>
  strength: Node<'float'>
  margin: Node<'float'>
  weight: Node<'float'>
  /** How fast the strength needed grows per share of the thickness up there (`requiredStrength`). */
  growth: Node<'float'>
  previous: { distanceKilometers: Node<'float'>; strength: Node<'float'>; margin: Node<'float'> }
}

/** What the near layer reads a ray against. */
interface NearTrace {
  envelope: CloudEnvelope
  ray: NearRay
}

/**
 * The cloud's surface where the ray meets it, outwards: the strength's slope across the ground (along the ray, from the read before, and
 * towards the sun, read once more) against how fast the strength needed grows up. A side faces across, a head up, a base down.
 */
const surfaceNormal = (shading: CloudShading, found: NearFound, { envelope, ray }: NearTrace): Node<'vec3'> => {
  const { read, distanceKilometers, strength, previous } = found
  const { up, along, point, height } = read
  const flat = ray.direction.sub(up.mul(along)).toConst()
  const horizontal = max(flat.length(), 1e-3).toConst()
  const rayAcross = flat.div(horizontal).toConst()
  const towardsSun = shading.sunDirection.sub(up.mul(dot(shading.sunDirection, up))).toConst()
  const sunAcross = towardsSun.div(max(towardsSun.length(), 1e-3)).toConst()
  const sunward = strengthAt(shading, { drifted: shading.driftedPoint(point.add(sunAcross.mul(SLOPE_KILOMETERS))), height }, envelope)
  const sunSlope = sunward.sub(strength).div(SLOPE_KILOMETERS).toConst()
  const travelled = distanceKilometers.sub(previous.distanceKilometers).mul(horizontal)
  const raySlope = select(previous.distanceKilometers.greaterThanEqual(0), strength.sub(previous.strength).div(max(travelled, 1e-3)), float(0))
  // The gradient from its slopes along two directions across the ground, along the ray's alone where they nearly agree.
  const cosine = dot(rayAcross, sunAcross).toConst()
  const gradient = sunAcross
    .mul(sunSlope)
    .add(rayAcross.sub(sunAcross.mul(cosine)).mul(raySlope.sub(cosine.mul(sunSlope)).div(max(float(1).sub(cosine.mul(cosine)), 0.25))))
  const outwards = up.mul(found.growth.div(shading.thicknessKilometers)).sub(gradient).toConst()

  return normalize(mix(up, outwards.div(max(outwards.length(), 1e-3)), envelope.lumpiness).add(up.mul(1e-3))) as unknown as Node<'vec3'>
}

/** Writes the cloud a read met to `hit`: where the ray crossed into it between the reads, lit by its surface and the column above. */
const writeCloud = (shading: CloudShading, found: NearFound, trace: NearTrace, hit: CloudHit): void => {
  const { read, distanceKilometers, strength, margin, previous } = found
  const { top, lumpiness, heaping } = trace.envelope
  const { up, along, height } = read
  const crossing = saturate(previous.margin.div(min(previous.margin.sub(margin), -1e-4)))
  const metKilometers = select(
    previous.distanceKilometers.greaterThanEqual(0),
    mix(previous.distanceKilometers, distanceKilometers, crossing),
    distanceKilometers,
  ).toConst()
  const cellTop = cellTopAt(strength, trace.envelope)
  const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(saturate(strength)))
  const descending = along.lessThan(0)
  // A head seen from above is lit through its whole column; a base or a side, through the part above it.
  const column = select(descending, mix(top, cellTop.sub(cellBase), lumpiness), mix(top, cellTop, lumpiness).sub(height))
  const depth = saturate(max(column, 0).div(heapedTop(heaping))).toConst()
  const normal = surfaceNormal(shading, found, trace)
  const facing = saturate(dot(normal, up).mul(0.5).add(0.5))

  writeNearHit(
    shading,
    {
      distanceKilometers: metKilometers as unknown as Node<'float'>,
      point: trace.ray.cameraKilometers.add(trace.ray.direction.mul(metKilometers)) as unknown as Node<'vec3'>,
      depth: depth as unknown as Node<'float'>,
      weight: found.weight,
      fromAbove: select(descending, saturate(depth.mul(DOME_TOP_LIGHT_GAIN)).mul(facing), facing.mul(lumpiness)) as unknown as Node<'float'>,
      normal,
    },
    hit,
  )
}

/** Where a ray may meet the clouds, kilometres along it, and how high the tallest cells stand. */
interface NearBand {
  first: Node<'float'>
  last: Node<'float'>
  reachKilometers: Node<'float'>
}

/** Where a ray may meet the clouds, kilometres: from where it rises over the lowest base (or comes down to the tallest head) to where it leaves them. */
const cloudBand = (shading: CloudShading, { envelope, ray }: NearTrace, { start, end }: { start: Node<'float'>; end: Node<'float'> }): NearBand => {
  const startPoint = ray.cameraKilometers.add(ray.direction.mul(start)).toConst() as unknown as Node<'vec3'>
  const along = dot(ray.direction, startPoint.mul(shading.inverseSquaredRadii).normalize()).toConst()
  const height = heightAt(shading, startPoint)
  const reach = cellTopAt(envelope.coverage.div(HEAPED_CELL_SOFTNESS), envelope)
  const climbing = along.greaterThanEqual(0)
  const kilometersPerShare = shading.thicknessKilometers.div(max(abs(along), 1e-4)).toConst()
  const before = select(climbing, envelope.top.mul(VOLUME_BASE_LIFT).sub(height), height.sub(reach))
  const within = select(climbing, reach.sub(height), height)

  return {
    first: start.add(max(before, 0).mul(kilometersPerShare)).toConst() as unknown as Node<'float'>,
    last: min(end, start.add(max(within, 0).mul(kilometersPerShare))).toConst() as unknown as Node<'float'>,
    reachKilometers: reach.mul(shading.thicknessKilometers).toConst() as unknown as Node<'float'>,
  }
}

/** Writes the clouds past the last read to `hit`, where no read met one: averaged over the rest of the band, as the shadow averages them. */
const writeRest = (shading: CloudShading, trace: NearTrace, { from, last }: { from: Node<'float'>; last: Node<'float'> }, hit: CloudHit): void => {
  const { coverage, top, heaping } = trace.envelope
  const restKilometers = max(last.sub(from), 0).toConst()
  // `nearLayerRestCover`.
  const cloudsMet = min(restKilometers.mul(SHADOW_CLOUDS_PER_KILOMETER), SHADOW_MOST_CLOUDS)
  const cover = float(1)
    .sub(pow(float(1).sub(saturate(coverage)), cloudsMet))
    .mul(coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0))
    .toConst()
  const distanceKilometers = from.add(restKilometers.mul(REST_DISTANCE_SHARE)).toConst()
  const point = trace.ray.cameraKilometers.add(trace.ray.direction.mul(distanceKilometers)).toConst()
  const up = point.mul(shading.inverseSquaredRadii).normalize().toConst() as unknown as Node<'vec3'>
  // A cell's mean column: half the clouds' top.
  const depth = saturate(top.mul(0.5).div(heapedTop(heaping))).toConst()

  If(cover.greaterThan(SMALLEST_WEIGHT), () => {
    writeNearHit(
      shading,
      {
        distanceKilometers: distanceKilometers as unknown as Node<'float'>,
        point: point as unknown as Node<'vec3'>,
        depth: depth as unknown as Node<'float'>,
        weight: cover as unknown as Node<'float'>,
        fromAbove: select(dot(trace.ray.direction, up).lessThan(0), saturate(depth.mul(DOME_TOP_LIGHT_GAIN)), float(0.25)) as unknown as Node<'float'>,
        normal: up,
      },
      hit,
    )
  })
}

/** The near layer's reads along a ray, from `first`: steps from cloud to cloud until one is met, then the rest of the band averaged. */
const traceClouds = (
  shading: CloudShading,
  trace: NearTrace,
  { first, last, reachKilometers, shown }: NearBand & { shown: (distanceKilometers: Node<'float'>) => Node<'bool'> },
  hit: CloudHit,
): void => {
  const { envelope, ray } = trace
  const distanceKilometers = float(first).toVar()
  const previous = { distanceKilometers: float(-1).toVar(), strength: float(0).toVar(), margin: float(0).toVar() }
  const covered = envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0)

  // A loop rather than inlined copies: the clouds' shader is the frame's largest to compile.
  Loop(NEAR_LAYER_READS, () => {
    If(shown(distanceKilometers as unknown as Node<'float'>).not(), () => {
      Break()
    })
    const read = readAt(shading, ray, distanceKilometers as unknown as Node<'float'>)
    const strength = strengthAt(shading, read, envelope).toConst() as unknown as Node<'float'>
    const required = requiredStrength(read.height, envelope)
    const margin = strength.sub(required.strength).toConst() as unknown as Node<'float'>
    const edge = saturate(margin.add(read.blur).div(read.blur.mul(2).add(1 / HEAPED_FLANK_DENSITY)))
    // Stratus is taken at its lumps' mean, with no read of its noise.
    const deck = saturate(stratusDensity(float(SHAPE_NOISE_MEAN) as unknown as Node<'float'>, read.height, envelope))
    const weight = mix(deck, edge, envelope.lumpiness).mul(covered).toConst() as unknown as Node<'float'>

    If(weight.greaterThan(SMALLEST_WEIGHT), () => {
      const found = { read, distanceKilometers: distanceKilometers as unknown as Node<'float'>, strength, margin, weight, growth: required.growth, previous }

      writeCloud(shading, found as unknown as NearFound, trace, hit)
      Break()
    })
    previous.distanceKilometers.assign(distanceKilometers)
    previous.strength.assign(strength)
    previous.margin.assign(margin)
    distanceKilometers.addAssign(
      stepKilometers(margin, read.along, required.growth.div(shading.thicknessKilometers) as unknown as Node<'float'>, reachKilometers),
    )
  })
  If(hit.distanceKilometers.lessThan(0).and(shown(distanceKilometers as unknown as Node<'float'>)), () => {
    writeRest(shading, trace, { from: distanceKilometers as unknown as Node<'float'>, last }, hit)
  })
}

/**
 * The volume's own clouds without its march, where `'auto'` draws without the volume (`volumeLookKilometers` past its reach): up to three
 * reads of the columns the shadow reads, stepping from cloud to cloud where the ray crosses them near the camera, then the clouds past
 * them averaged. Writes the first cloud met to `hit`. Why: docs/spike/SPIKE.md, "Clouds: a resolution that follows the GPU".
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
    const trace = {
      envelope: shading.volumeEnvelope(drifted, noise, localCoverage, heaping),
      ray: { cameraKilometers, direction, pixelPerKilometer },
    } as unknown as NearTrace
    const band = cloudBand(shading, trace, { start, end })
    // Past the look's end the far layer draws: each pixel by its jitter, as they hand over.
    const shown = (distanceKilometers: Node<'float'>): Node<'bool'> =>
      distanceKilometers.lessThan(band.last).and(shading.farWeight(distanceKilometers).lessThanEqual(jitter)) as unknown as Node<'bool'>

    traceClouds(shading, trace, { ...band, shown }, hit)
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
