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
import { strengthAt } from './cloudShadowTransmittance.js'
import { heapedCellTop, stratusDensity } from './cloudVolumeShape.js'
import { CLOUD_ASYMMETRY } from './shell.js'

/**
 * How many cells a ray reads, each step as long as the strength it lacks allows: from cloud to cloud, so a cloud's outline is one shape
 * rather than one per read height. Past the last, the ray is clear up to where the far layer starts.
 *
 * @internal
 */
export const NEAR_LAYER_READS = 10
/** How fast a cell's strength may change per kilometre across the ground (the cells' texture: 1.1 on average, 2.8 in 99 % of it), and up. */
const STRENGTH_GRADIENT_PER_KILOMETER = 1
const STRENGTH_RISE_PER_KILOMETER = 0.5
/** How much farther than that a step goes: more skips the cells' thin parts, less leaves grazing rays short of the clouds. */
const STEP_STRIDE = 1.2
const SMALLEST_STEP_KILOMETERS = 0.2
/** The least a step goes, as a share of the way already read: level rays reach the clouds 10 to 20 km out (`nearLayer.test.ts`), more skips small ones. */
const SMALLEST_STEP_SHARE = 0.15

/** The most a step comes down at once, as a share of the tallest cells' height: a steep ray reads their heads, then lower. */
const NEAR_LAYER_MOST_DESCENT = 0.45
/** How fast a cell's strength changes across the ground, per kilometre, for a pixel's blur. */
const STRENGTH_PER_KILOMETER = 0.7
/** The most a pixel blurs a cell's edge, in its strength: past it, the pixel spans much of a cell, and a wider edge would thin the cover. */
const MOST_BLUR = 0.5
/** A read fainter than this is a gap: the ray goes on to the next. */
const SMALLEST_WEIGHT = 0.01
/** The narrowest footprint the noise is filtered for, kilometres. */
const SMALLEST_FOOTPRINT_KILOMETERS = 0.01
/** How far a side's surface turns from the camera towards the sun. */
const SIDE_SUN_SHARE = 0.5
/** How far towards the sun a surface reads its own cloud, kilometres, and how deep that way is in the sun's light per kilometre inside. */
const SELF_SHADOW_KILOMETERS: readonly [number, number] = [0.3, 0.9]
const SELF_SHADOW_PER_KILOMETER = 4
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

/** Where a step of the near layer starts: how far along the ray, how fast the strength needed grows up there, how high the tallest cells reach. */
interface NearStep<Value> {
  distanceKilometers: Value
  growthPerKilometer: Value
  reachKilometers: Value
}

/**
 * How far the near layer steps from a read `margin` short of a cloud's strength (negative), kilometres, at the cosine `along` between the
 * ray and the up there: about as far as a cell can come nearer, at least `SMALLEST_STEP_SHARE` of the way read, and coming down, no
 * more than `NEAR_LAYER_MOST_DESCENT` of the tallest cells' reach at once, so a steep ray reads their heads and bases.
 *
 * @internal
 */
export const nearLayerStepKilometers = (
  margin: number,
  along: number,
  { distanceKilometers, growthPerKilometer, reachKilometers }: NearStep<number>,
): number => {
  const climbing = along >= 0
  const rise = climbing ? STRENGTH_RISE_PER_KILOMETER : Math.max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER)
  const rate = STRENGTH_GRADIENT_PER_KILOMETER * Math.sqrt(Math.max(1 - along * along, 0)) + Math.abs(along) * rise
  const step = Math.max(-margin / Math.max(rate, 1e-3), SMALLEST_STEP_KILOMETERS) * STEP_STRIDE
  const capped = climbing ? step : Math.min(step, (NEAR_LAYER_MOST_DESCENT * reachKilometers) / Math.max(-along, 1e-3))

  return Math.max(capped, distanceKilometers * SMALLEST_STEP_SHARE)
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
const stepKilometers = (
  margin: Node<'float'>,
  along: Node<'float'>,
  { distanceKilometers, growthPerKilometer, reachKilometers }: NearStep<Node<'float'>>,
): Node<'float'> => {
  const climbing = along.greaterThanEqual(0)
  const rise = select(climbing, float(STRENGTH_RISE_PER_KILOMETER), max(growthPerKilometer, STRENGTH_RISE_PER_KILOMETER))
  const rate = sqrt(max(float(1).sub(along.mul(along)), 0))
    .mul(STRENGTH_GRADIENT_PER_KILOMETER)
    .add(abs(along).mul(rise))
  const step = max(margin.negate().div(max(rate, 1e-3)), SMALLEST_STEP_KILOMETERS).mul(STEP_STRIDE)
  const capped = select(climbing, step, min(step, reachKilometers.mul(NEAR_LAYER_MOST_DESCENT).div(max(along.negate(), 1e-3))))

  return max(capped, distanceKilometers.mul(SMALLEST_STEP_SHARE)) as unknown as Node<'float'>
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
  /** How opaque the cloud is: its cell's edge across the ground, so its inside is solid however near its surface the read is. */
  opacity: Node<'float'>
  previous: { distanceKilometers: Node<'float'>; strength: Node<'float'>; margin: Node<'float'> }
}

/** What the near layer reads a ray against. */
interface NearTrace {
  envelope: CloudEnvelope
  ray: NearRay
}

/**
 * The cloud's surface where the ray meets it, from how high up its column that is (`rise`, 0 at its base, 1 at its head): a base faces
 * down, a side towards the camera and partly the sun (light spreads through a cell's flank), a head up. Read off the column alone, not a
 * slope between reads, so neighbouring pixels agree.
 */
const surfaceNormal = (
  shading: CloudShading,
  { up, along }: NearRead,
  direction: Node<'vec3'>,
  { rise, lumpiness }: { rise: Node<'float'>; lumpiness: Node<'float'> },
): Node<'vec3'> => {
  const flat = direction.sub(up.mul(along)).negate()
  const towardsSun = shading.sunDirection.sub(up.mul(dot(shading.sunDirection, up)))
  const across = flat
    .div(max(flat.length(), 1e-3))
    .add(towardsSun.div(max(towardsSun.length(), 1e-3)).mul(SIDE_SUN_SHARE))
    .toConst()
  const towardsCamera = across.div(max(across.length(), 1e-3))
  const upwards = rise.mul(2).sub(1).toConst()
  const side = towardsCamera.mul(sqrt(max(float(1).sub(upwards.mul(upwards)), 0))).add(up.mul(upwards))

  return normalize(mix(up, side, lumpiness).add(up.mul(1e-3))) as unknown as Node<'vec3'>
}

/** A read's distance along the ray, its cell's strength and how far over the strength its height needs that is. */
interface NearSample {
  distanceKilometers: Node<'float'>
  strength: Node<'float'>
  margin: Node<'float'>
}

/** How far inside a cloud a read is: its cell's edge at the strength it has over what its height needs, blurred by `blur`. */
const insideAt = (shading: CloudShading, read: Pick<NearRead, 'drifted' | 'height'>, envelope: CloudEnvelope, blur: Node<'float'>): Node<'float'> => {
  const margin = strengthAt(shading, read, envelope).sub(requiredStrength(read.height, envelope).strength)

  return saturate(margin.add(blur).div(blur.mul(2).add(1 / HEAPED_FLANK_DENSITY))) as unknown as Node<'float'>
}

/**
 * Where the ray crossed into the cloud between the read before (`outside`) and the read that met it: one more read where the margins
 * cross, then the crossing on the side of it that holds the edge, so neighbouring pixels meet the same surface whichever read met it.
 */
const crossInto = (shading: CloudShading, trace: NearTrace, { outside, met }: { outside: NearSample; met: NearSample }): NearSample => {
  const crossingOf = (from: NearSample, to: NearSample): Node<'float'> =>
    saturate(from.margin.div(min(from.margin.sub(to.margin), -1e-4))) as unknown as Node<'float'>
  const guess = mix(outside.distanceKilometers, met.distanceKilometers, crossingOf(outside, met)).toConst() as unknown as Node<'float'>
  const read = readAt(shading, trace.ray, guess)
  const strength = strengthAt(shading, read, trace.envelope).toConst() as unknown as Node<'float'>
  const between = { distanceKilometers: guess, strength, margin: strength.sub(requiredStrength(read.height, trace.envelope).strength) } as NearSample
  const beyond = between.margin.greaterThanEqual(0)
  const from = { distanceKilometers: select(beyond, outside.distanceKilometers, guess), strength: select(beyond, outside.strength, strength) }
  const to = { distanceKilometers: select(beyond, guess, met.distanceKilometers), strength: select(beyond, strength, met.strength) }
  const crossing = crossingOf(
    { ...from, margin: select(beyond, outside.margin, between.margin) } as unknown as NearSample,
    { ...to, margin: select(beyond, between.margin, met.margin) } as unknown as NearSample,
  )

  return {
    distanceKilometers: mix(from.distanceKilometers, to.distanceKilometers, crossing),
    strength: mix(from.strength, to.strength, crossing),
    margin: float(0),
  } as unknown as NearSample
}

/**
 * The share of the sun's light that reaches a point of a cloud's surface through the cloud: two reads of the cells towards the sun, as the
 * shadow reads them, darker the deeper that way runs inside the cloud, so a head's far side and the shaded flanks take the sky's light.
 */
const sunShadeAt = (shading: CloudShading, point: Node<'vec3'>, envelope: CloudEnvelope, blur: Node<'float'>): Node<'float'> => {
  const insideTowardsSun = (kilometers: number): Node<'float'> => {
    const towards = point.add(shading.sunDirection.mul(kilometers)).toConst() as unknown as Node<'vec3'>

    return insideAt(shading, { drifted: shading.driftedPoint(towards), height: heightAt(shading, towards) }, envelope, blur)
  }
  const [near, far] = SELF_SHADOW_KILOMETERS
  const opticalDepth = insideTowardsSun(near)
    .add(insideTowardsSun(far))
    .mul(((near + far) / 2) * SELF_SHADOW_PER_KILOMETER)

  return mix(float(1), opticalDepth.negate().exp(), envelope.lumpiness) as unknown as Node<'float'>
}

/** Writes the cloud a read met to `hit`: where the ray crossed into it between the reads, lit by its surface and the column above. */
const writeCloud = (shading: CloudShading, found: NearFound, trace: NearTrace, hit: CloudHit): void => {
  const { read, previous } = found
  const { top, lumpiness, heaping } = trace.envelope
  const { along, height } = read
  const met = { distanceKilometers: found.distanceKilometers, strength: found.strength, margin: found.margin } as NearSample
  const crossed = crossInto(shading, trace, { outside: previous as unknown as NearSample, met })
  const hasPrevious = previous.distanceKilometers.greaterThanEqual(0)
  const metKilometers = select(hasPrevious, crossed.distanceKilometers, met.distanceKilometers).toConst()
  // The cell where the ray crossed into it, so its light does not jump where the read that met it changes.
  const metStrength = select(hasPrevious, crossed.strength, met.strength).toConst() as unknown as Node<'float'>
  const cellTop = cellTopAt(metStrength, trace.envelope)
  const cellBase = top.mul(VOLUME_BASE_LIFT).mul(float(1).sub(saturate(metStrength)))
  const descending = along.lessThan(0)
  const point = trace.ray.cameraKilometers.add(trace.ray.direction.mul(metKilometers)).toConst() as unknown as Node<'vec3'>
  const rise = saturate(
    heightAt(shading, point)
      .sub(cellBase)
      .div(max(cellTop.sub(cellBase), 1e-3)),
  ).toConst() as unknown as Node<'float'>
  // A head seen from above is lit through its whole column; a base or a side, through the part above it.
  const column = select(descending, mix(top, cellTop.sub(cellBase), lumpiness), mix(top, cellTop, lumpiness).sub(height))
  const depth = saturate(max(column, 0).div(heapedTop(heaping))).toConst()
  // A head seen from above is a top, however thin, barely turned to the camera; from below, a side is lit more the higher up it is, a base
  // not at all.
  const normal = surfaceNormal(shading, read, trace.ray.direction, {
    rise: select(descending, mix(float(1), rise, 0.3), rise) as unknown as Node<'float'>,
    lumpiness,
  })
  const sideLit = sqrt(rise).mul(lumpiness)

  writeNearHit(
    shading,
    {
      distanceKilometers: metKilometers as unknown as Node<'float'>,
      point,
      depth: depth as unknown as Node<'float'>,
      weight: found.opacity,
      fromAbove: select(descending, mix(saturate(depth.mul(DOME_TOP_LIGHT_GAIN)), saturate(rise.add(0.5)), lumpiness), sideLit) as unknown as Node<'float'>,
      normal,
    },
    hit,
  )
  hit.sunShade?.assign(sunShadeAt(shading, point, trace.envelope, read.blur))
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

/** The near layer's reads along a ray, from `first`: steps from cloud to cloud until one is met; past the last, clear to the far layer's start. */
const traceClouds = (
  shading: CloudShading,
  trace: NearTrace,
  { first, reachKilometers, shown }: NearBand & { shown: (distanceKilometers: Node<'float'>) => Node<'bool'> },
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
    const solid = saturate(strength.add(read.blur).div(read.blur.mul(2).add(1 / HEAPED_FLANK_DENSITY)))

    If(weight.greaterThan(SMALLEST_WEIGHT), () => {
      const found = {
        read,
        distanceKilometers: distanceKilometers as unknown as Node<'float'>,
        strength,
        margin,
        opacity: mix(deck, max(edge, solid), envelope.lumpiness).mul(covered),
        previous,
      }

      writeCloud(shading, found as unknown as NearFound, trace, hit)
      Break()
    })
    previous.distanceKilometers.assign(distanceKilometers)
    previous.strength.assign(strength)
    previous.margin.assign(margin)
    distanceKilometers.addAssign(
      stepKilometers(margin, read.along, {
        distanceKilometers: distanceKilometers as unknown as Node<'float'>,
        growthPerKilometer: required.growth.div(shading.thicknessKilometers) as unknown as Node<'float'>,
        reachKilometers,
      }),
    )
  })
}

/**
 * The volume's own clouds without its march, where `'auto'` draws without the volume (`volumeLookKilometers` past its reach): up to ten
 * reads (a steep ray leaves the clouds after a few) of the columns the shadow reads, stepping from cloud to cloud where the ray crosses them near the camera. Writes the first cloud met
 * to `hit`. Why: docs/spike/SPIKE.md, "Clouds: a resolution that follows the GPU".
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
 * What draws a pixel's layer: where `'auto'` draws without the volume, the near layer first, then `findLayer` (the far layer, from its
 * usual start) only where it found nothing. Built only for `'auto'` (`CloudShading.drawsNearLayer`).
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
