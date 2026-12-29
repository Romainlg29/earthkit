import type { Node } from 'three/webgpu'
import { Break, If, Loop, dot, float, max, min, mix, saturate, select, sqrt, vec3 } from 'three/tsl'
import {
  type CloudEnvelope,
  type CloudHit,
  HEAPED_CELL_SOFTNESS,
  HEAPED_FLANK_DENSITY,
  SHAPE_NOISE_MEAN,
  VOLUME_BASE_LIFT,
  VOLUME_CLOUD_OCTAVES,
  VOLUME_SMALLEST_COVERAGE,
} from './cloudNodes.js'
import { type NearRead, type NearTrace, cellTopAt, heightAt, readAt, requiredStrength, stepKilometers } from './cloudNearReads.js'
import { NEAR_FAINT_VIEW_OPTICAL_DEPTH, type NearFound, writeCloud } from './cloudNearSurface.js'
import type { CloudPassFrame, CloudPixelRay } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'
import { strengthAt } from './cloudShadowTransmittance.js'
import { stratusDensity } from './cloudVolumeShape.js'

/**
 * How many cells a ray reads, each step as long as the strength it lacks allows: from cloud to cloud, so a cloud's outline is one shape
 * rather than one per read height. Past the last, the ray is clear up to where the far layer starts.
 *
 * @internal
 */
export const NEAR_LAYER_READS = 10
/** A read fainter than this is a gap: the ray goes on to the next. */
const SMALLEST_WEIGHT = 0.01
/** How far a level ray goes before it reads the envelope again, kilometres: as the volume reads the weather again every 25 km. */
const ENVELOPE_KILOMETERS = 20
/** The narrowest footprint the noise is filtered for, kilometres. */
const SMALLEST_FOOTPRINT_KILOMETERS = 0.01

/** Where a ray may meet the clouds, kilometres along it, and how high the tallest cells stand. */
interface NearBand {
  first: Node<'float'>
  last: Node<'float'>
  reachKilometers: Node<'float'>
}

/**
 * Where a ray may meet the clouds, kilometres: from where it rises over the highest base (a cell's edge; from lower, the steps miss how fast
 * a base's need falls) or comes down to the tallest head, to where it leaves them.
 */
const cloudBand = (shading: CloudShading, { envelope, ray }: NearTrace, { start, end }: { start: Node<'float'>; end: Node<'float'> }): NearBand => {
  const startPoint = ray.cameraKilometers.add(ray.direction.mul(start)).toConst() as unknown as Node<'vec3'>
  const along = dot(ray.direction, startPoint.mul(shading.inverseSquaredRadii).normalize()).toConst()
  const height = heightAt(shading, startPoint)
  const reach = cellTopAt(envelope.coverage.div(HEAPED_CELL_SOFTNESS), envelope)
  const radius = startPoint.length().toConst()
  // Kilometres up `change` along the ray, which the ground curving away lifts by d² / 2R: the roots in their stable forms.
  const spread = (change: Node<'float'>): Node<'float'> => along.mul(along).add(change.mul(2).div(radius)) as unknown as Node<'float'>
  const upTo = (share: Node<'float'>): Node<'float'> => {
    const change = max(share.sub(height), 0).mul(shading.thicknessKilometers)

    return change.mul(2).div(max(along.add(sqrt(spread(change))), 1e-6)) as unknown as Node<'float'>
  }
  const downTo = (share: Node<'float'>): { reaches: Node<'bool'>; kilometers: Node<'float'> } => {
    const change = min(share.sub(height), 0).mul(shading.thicknessKilometers)
    const spreadDown = spread(change).toConst()

    return {
      reaches: spreadDown.greaterThanEqual(0) as unknown as Node<'bool'>,
      kilometers: change.mul(-2).div(max(along.negate().add(sqrt(max(spreadDown, 0))), 1e-6)) as unknown as Node<'float'>,
    }
  }
  const down = downTo(reach)
  const base = downTo(float(0) as unknown as Node<'float'>)
  // A falling ray that never comes down to the bases rises out through the heads again.
  const outThroughHeads = radius.mul(along.negate().add(sqrt(spread(max(reach.sub(height), 0).mul(shading.thicknessKilometers)))))
  const climbing = along.greaterThanEqual(0)
  const before = select(climbing, upTo(envelope.top.mul(VOLUME_BASE_LIFT)), select(down.reaches, down.kilometers, float(1e9)))
  const within = select(climbing, upTo(reach), select(base.reaches, base.kilometers, outThroughHeads))

  return {
    first: start.add(before).toConst() as unknown as Node<'float'>,
    last: min(end, start.add(within)).toConst() as unknown as Node<'float'>,
    reachKilometers: reach.mul(shading.thicknessKilometers).toConst() as unknown as Node<'float'>,
  }
}

/** The clouds' envelope over a point: the weather, the type and the cover, which change over kilometres. */
const envelopeAt = (shading: CloudShading, point: Node<'vec3'>, footprintKilometers: Node<'float'>): CloudEnvelope => {
  const drifted = shading.driftedPoint(point)
  const heaping = shading.heaping(drifted, footprintKilometers).toConst() as unknown as Node<'float'>
  const localCoverage = shading.localCoverage(point, drifted, footprintKilometers).toConst() as unknown as Node<'float'>
  const noise = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>

  return shading.volumeEnvelope(drifted, noise, localCoverage, heaping)
}

/** `envelope` as variables, so a level ray can read it again farther out. */
const envelopeVariables = (envelope: CloudEnvelope): CloudEnvelope => {
  return {
    coverage: float(envelope.coverage).toVar(),
    top: float(envelope.top).toVar(),
    heaping: float(envelope.heaping).toVar(),
    lumpiness: float(envelope.lumpiness).toVar(),
    carving: float(envelope.carving).toVar(),
    upNoise: vec3(envelope.upNoise).toVar(),
  } as unknown as CloudEnvelope
}

/** Reads the envelope again where a level ray has gone `ENVELOPE_KILOMETERS` past where it was last read. */
const followEnvelope = (
  shading: CloudShading,
  { envelope, ray }: NearTrace,
  { read, distanceKilometers, readKilometers }: { read: NearRead; distanceKilometers: Node<'float'>; readKilometers: Node<'float'> },
): void => {
  If(distanceKilometers.sub(readKilometers).greaterThan(ENVELOPE_KILOMETERS), () => {
    const footprintKilometers = max(distanceKilometers.mul(ray.pixelPerKilometer), SMALLEST_FOOTPRINT_KILOMETERS) as unknown as Node<'float'>
    const next = envelopeAt(shading, read.point, footprintKilometers)

    envelope.coverage.assign(next.coverage)
    envelope.top.assign(next.top)
    envelope.heaping.assign(next.heaping)
    envelope.lumpiness.assign(next.lumpiness)
    envelope.carving.assign(next.carving)
    envelope.upNoise.assign(next.upNoise)
    readKilometers.assign(distanceKilometers)
  })
}

/** The near layer's reads along a ray, from `first`: steps from cloud to cloud until one is met; past the last, clear to the far layer's start. */
const traceClouds = (
  shading: CloudShading,
  trace: NearTrace,
  {
    first,
    reachKilometers,
    shown,
    envelopeKilometers,
  }: NearBand & { shown: (distanceKilometers: Node<'float'>) => Node<'bool'>; envelopeKilometers: Node<'float'> },
  hit: CloudHit,
): void => {
  const { envelope, ray } = trace
  const distanceKilometers = float(first).toVar()
  const readKilometers = float(envelopeKilometers).toVar()
  const previous = { distanceKilometers: float(-1).toVar(), strength: float(0).toVar(), margin: float(0).toVar() }

  // A loop rather than inlined copies: the clouds' shader is the frame's largest to compile.
  Loop(NEAR_LAYER_READS, () => {
    If(shown(distanceKilometers as unknown as Node<'float'>).not(), () => {
      Break()
    })
    const read = readAt(shading, ray, distanceKilometers as unknown as Node<'float'>)

    followEnvelope(shading, trace, {
      read,
      distanceKilometers: distanceKilometers as unknown as Node<'float'>,
      readKilometers: readKilometers as unknown as Node<'float'>,
    })
    const covered = envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).select(1, 0)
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
      stepKilometers(margin, read.along, required.growth.div(shading.thicknessKilometers) as unknown as Node<'float'>, reachKilometers),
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
    const startPoint = cameraKilometers.add(direction.mul(start)).toConst() as unknown as Node<'vec3'>
    const footprintKilometers = max(start.mul(pixelPerKilometer), SMALLEST_FOOTPRINT_KILOMETERS).toConst() as unknown as Node<'float'>
    const trace = {
      envelope: envelopeVariables(envelopeAt(shading, startPoint, footprintKilometers)),
      ray: { cameraKilometers, direction, pixelPerKilometer },
    } as unknown as NearTrace
    const band = cloudBand(shading, trace, { start, end })
    // Past the look's end the far layer draws: each pixel by its jitter, as they hand over.
    const shown = (distanceKilometers: Node<'float'>): Node<'bool'> =>
      distanceKilometers.lessThan(band.last).and(shading.farWeight(distanceKilometers).lessThanEqual(jitter)) as unknown as Node<'bool'>

    traceClouds(shading, trace, { ...band, shown, envelopeKilometers: start }, hit)
  })
}

/**
 * What draws a pixel's layer: where `'auto'` draws without the volume, the near layer first, then `findLayer` (the far layer, from its
 * usual start) where it found nothing or only a faint rim. Built only for `'auto'` (`CloudShading.drawsNearLayer`).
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
    const nearKilometers = float(hit.distanceKilometers).toVar()

    If(hit.viewOpticalDepth.lessThan(NEAR_FAINT_VIEW_OPTICAL_DEPTH), findLayer)
    // The far layer met a cloud behind the rim: it is lit as its own.
    If(hit.distanceKilometers.notEqual(nearKilometers), () => {
      hit.volumeLook?.assign(0)
      hit.sunShade?.assign(1)
    })
  }
}
