import type { Node } from 'three/webgpu'
import { Break, If, Loop, asin, clamp, exp, float, max, min, mix, mx_noise_float, saturate, select, smoothstep, vec3 } from 'three/tsl'
import type { CloudPassFrame, CloudPixelRay } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'
import { type CloudHit, type CloudViewNodes, NOISE_GAIN, SMALLEST_OCTAVE_PIXELS, loopBound, EARTH_RADIUS_KILOMETERS } from './cloudNodes.js'
import { COVERAGE_NOISE_SPREAD } from './shell.js'
import { depthSlackKilometers, shellPixel } from './shellPixel.js'

/**
 * The most steps through a layer of cirrus: thin ice, whose fibres show more than its depth.
 *
 * @internal
 */
export const MOST_CIRRUS_STEPS = 8
/** The fewest steps where the thickness shows, and how far apart they stand before a ray takes more, kilometres. */
const FEWEST_CIRRUS_STEPS = 3
const CIRRUS_STEP_KILOMETERS = 1.5
/** How fast the steps lengthen along a long ray (`g` in `marchCirrus`), and the length that takes it all, kilometres. */
const CIRRUS_STEP_GROWTH = 12
const CIRRUS_GROWTH_KILOMETERS = 120
/** How slanted the rays are, as lengths over the layer's thickness, over which details finer than two steps fade out (`marchCirrus`). */
const CIRRUS_SOFTENING_SLANTS = [2, 6] as const
/** How much of a step the dither moves the samples: all of it showed as a comb at a third of the resolution. */
const CIRRUS_JITTER = 0.5
/** How long a ray through the layer reads the coverage once: it changes over tens of kilometres at its finest. */
const COVERAGE_ONCE_KILOMETERS = 30
/** The fibres' coarsest octave, as shares of `cloudSizeMeters`: long along the wind, narrow across it. */
const FIBRE_LENGTH_SHARE = 1
const FIBRE_WIDTH_SHARE = 0.06
/** The noise reads, in their order: the patches' octaves, then, where there may be ice, two slow swirls and the fibres' octaves. */
const SWIRLS = 2
const PATCH_OCTAVES = 2
const FIBRE_OCTAVES = 5
const FIRST_FIBRE = PATCH_OCTAVES + SWIRLS
const PATCH_PERSISTENCE = 0.5
const FIBRE_PERSISTENCE = 0.72
/** How far the swirls bend the fibres north and south, and how wide they are, as shares of `cloudSizeMeters`: the wide, then the narrow one. */
const SWIRL_REACHES = [0.55, 0.14] as const
const SWIRL_SIZES = [1.7, 0.45] as const
/** How much of the clouds' noise is soft patches, and how much fibres: their squares add up to 1, so `coverage` holds. */
const PATCH_WEIGHT = 0.78
const FIBRE_WEIGHT = 0.63
/** The ice falling out of the layer trails behind it, where the wind is weaker: how far over the thickness, kilometres. */
const TRAIL_KILOMETERS = 7
/** The share of the thickness the ice at one place fills, and how far its height wanders. */
const STRAND_THICKNESS = 0.3
const STRAND_WANDER = 0.34

/** Scales a fractal's sum so that it spreads as `COVERAGE_NOISE_SPREAD` over its amplitudes. */
const fractalScale = (octaves: number, persistence: number): number => (NOISE_GAIN * (1 - persistence)) / (1 - persistence ** octaves) / COVERAGE_NOISE_SPREAD

/** The point the fibres are read at, before their bend: longitude along the wind, kilometres north across it, over their sizes. `drifted` with east downwind. */
const fibrePoint = (
  { drifted, trailKilometers }: Pick<CirrusPoint, 'drifted' | 'trailKilometers'>,
  size: Node<'float'>,
  width: Node<'float'>,
): Node<'vec3'> => {
  const radius = max(drifted.xy.length(), 1).toConst()
  const longitude = vec3(drifted.xy, 0).div(radius).mul(EARTH_RADIUS_KILOMETERS)
  const eastward = vec3(drifted.y.negate(), drifted.x, 0).div(radius)
  const north = asin(clamp(drifted.z.div(drifted.length()), -1, 1)).mul(EARTH_RADIUS_KILOMETERS)

  return longitude
    .add(eastward.mul(trailKilometers ?? 0))
    .div(size.mul(FIBRE_LENGTH_SHARE))
    .add(vec3(0, 0, north.div(width)))
    .toConst() as unknown as Node<'vec3'>
}

/**
 * Cirrus' density at a drifted point, 0 to 1, and how high in the layer its ice stands there: fibres drawn out along the
 * wind and bent by slow swirls, in soft patches. docs/spike/SPIKE.md, "Clouds: cirrus".
 *
 * @internal
 */
export const cirrusField = (shading: CloudShading, at: CirrusPoint): { density: Node<'float'>; strandHeight: Node<'float'> } => {
  const { drifted, localCoverage, footprintKilometers } = at
  const size = shading.cloudSizeKilometers
  const width = size.mul(FIBRE_WIDTH_SHARE).toConst() as unknown as Node<'float'>
  const alongFibres = fibrePoint(
    { ...at, drifted: shading.fibreTurn.mul(drifted).toConst() as unknown as Node<'vec3'> },
    size as unknown as Node<'float'>,
    width,
  )
  const bend = float(0).toVar()
  const wander = float(0).toVar()
  // How far over the threshold the noise is, in spreads: the patches', then the fibres' with them.
  const margin = float(0.5).sub(shading.coverageThreshold(localCoverage)).div(COVERAGE_NOISE_SPREAD).toVar()
  const frequency = float(1).toVar()
  const amplitude = float(PATCH_WEIGHT * fractalScale(PATCH_OCTAVES, PATCH_PERSISTENCE)).toVar()

  // One noise read in one loop for the three fields: shader compilers inline every read, and five more made the pass take
  // tens of seconds to compile on a software renderer.
  Loop(loopBound(FIRST_FIBRE + FIBRE_OCTAVES), ({ i }) => {
    const index = float(i).toConst()
    const isFibre = index.greaterThanEqual(FIRST_FIBRE).toConst()
    const swirls = index.greaterThanEqual(PATCH_OCTAVES).and(isFibre.not()).toConst()
    const firstSwirl = index.equal(PATCH_OCTAVES).toConst()

    // The fibres add at most their weight: where even that stays clear, neither they nor their swirls are read.
    If(firstSwirl.and(margin.lessThan(-FIBRE_WEIGHT / COVERAGE_NOISE_SPREAD / 2)), () => {
      Break()
    })
    If(index.equal(FIRST_FIBRE), () => {
      frequency.assign(1)
      amplitude.assign(FIBRE_WEIGHT * fractalScale(FIBRE_OCTAVES, FIBRE_PERSISTENCE))
    })
    const octaveKilometers = select(isFibre, width.mul(2), size).div(frequency)
    const shown = saturate(octaveKilometers.div(footprintKilometers.mul(SMALLEST_OCTAVE_PIXELS)).sub(1)).toConst()

    // The octaves left are finer still.
    If(isFibre.and(shown.lessThanEqual(0)), () => {
      Break()
    })
    const swirlSize = size.mul(select(firstSwirl, SWIRL_SIZES[0], SWIRL_SIZES[1]))
    const patchPoint = select(swirls, drifted.div(swirlSize), drifted.div(size).mul(frequency))
    const bent = alongFibres.add(vec3(0, 0, bend.mul(size).div(width))).mul(frequency)
    const corner = shading.seedOffset.yzx.add(vec3(index.mul(17.13), index.mul(31.71), index.mul(7.37).add(shading.evolution.mul(select(isFibre, 0, 0.5)))))
    const noise = mx_noise_float(select(isFibre, bent, patchPoint).add(corner)).toConst()

    If(swirls, () => {
      bend.addAssign(noise.mul(select(firstSwirl, SWIRL_REACHES[0], SWIRL_REACHES[1])))
      wander.addAssign(noise.mul(STRAND_WANDER))
    }).Else(() => {
      margin.addAssign(noise.mul(shown).mul(amplitude))
      frequency.mulAssign(2)
      amplitude.mulAssign(select(isFibre, FIBRE_PERSISTENCE, PATCH_PERSISTENCE))
    })
  })
  // No outline: the ice thins out over most of its width.
  const thick = saturate(margin.mul(0.55).add(0.28)).toConst()

  return {
    density: thick
      .mul(thick)
      .mul(float(3).sub(thick.mul(2)))
      .mul(saturate(shading.coverage.mul(50)))
      .toConst() as unknown as Node<'float'>,
    strandHeight: saturate(wander.add(0.5)) as unknown as Node<'float'>,
  }
}

/** Where `cirrusField` is read. */
interface CirrusPoint {
  drifted: Node<'vec3'>
  localCoverage: Node<'float'>
  footprintKilometers: Node<'float'>
  trailKilometers?: Node<'float'>
}

/** A pixel's ray through a layer of cirrus. */
interface CirrusRay extends CloudRaySpan {
  /** The pixel's share of a step, moved each frame, and how many steps. */
  jitter: Node<'float'>
  steps: Node<'float'>
  view: CloudViewNodes
}

/**
 * How high in the layer a ray is at a distance, 0 to 1. From the camera's own height over the base, which is in double
 * precision, and the way from there: more exact than the difference of two radii of thousands of kilometres, and without
 * their square roots.
 */
const heightAlongRay = (shading: CloudShading, view: CloudViewNodes, direction: Node<'vec3'>): ((distanceKilometers: Node<'float'>) => Node<'float'>) => {
  const scaledDirection = direction.mul(shading.inverseBaseRadii).toConst()
  const directionSquared = scaledDirection.dot(scaledDirection).toConst()
  const alongTwice = view.scaledCameraBase.dot(scaledDirection).mul(2).toConst()
  const scale = float(EARTH_RADIUS_KILOMETERS / 2)
    .div(shading.thicknessKilometers)
    .toConst()

  return distance =>
    saturate(
      distance
        .mul(alongTwice.add(distance.mul(directionSquared)))
        .add(view.scaledOffsetBase)
        .mul(scale),
    ) as unknown as Node<'float'>
}

/**
 * Cirrus through its thickness, into `hit`: the ice gathered over a few steps from where the ray enters the layer to where
 * it leaves it (`start`, `end`), at its mean distance. The steps lengthen with the distance, as the ray may run for
 * hundreds of kilometres along the layer.
 */
const marchCirrus = (shading: CloudShading, ray: CirrusRay, hit: CloudHit): void => {
  const { cameraKilometers, direction, start, end, pixelPerKilometer, jitter, steps, view } = ray
  const length = end.sub(start).toConst()

  If(length.greaterThan(0), () => {
    const coverageAlong = shading.weatherAlongRay({ ...ray, readOnceKilometers: COVERAGE_ONCE_KILOMETERS })
    // The count before it is rounded: the detail left out follows it, so that none shows a ring where the count changes.
    const evenSteps = clamp(length.div(CIRRUS_STEP_KILOMETERS), min(steps, FEWEST_CIRRUS_STEPS), steps).toConst()
    const growth = saturate(length.div(CIRRUS_GROWTH_KILOMETERS)).mul(CIRRUS_STEP_GROWTH).toConst()
    // How much finer than a step the details left may be. Slanted rays keep none under two steps, often no fibre: they would show as a ripple.
    const detail = mix(
      SMALLEST_OCTAVE_PIXELS * 2,
      SMALLEST_OCTAVE_PIXELS / 2,
      smoothstep(CIRRUS_SOFTENING_SLANTS[0], CIRRUS_SOFTENING_SLANTS[1], length.div(shading.thicknessKilometers)),
    ).toConst()
    const depth = float(0).toVar()
    const weightedDistance = float(0).toVar()

    const heightAlong = heightAlongRay(shading, view, direction)

    Loop(loopBound(MOST_CIRRUS_STEPS), ({ i }) => {
      If(float(i).greaterThanEqual(steps), () => {
        Break()
      })
      const share = float(i).add(jitter).div(steps).toConst()
      // Distances a share u of the ray away: (u + g u²) / (1 + g), so a step there is (1 + 2 g u) / (1 + g) of an even one.
      const distance = start.add(length.mul(share.add(share.mul(share).mul(growth)).div(growth.add(1)))).toConst() as unknown as Node<'float'>
      const step = length
        .mul(share.mul(growth).mul(2).add(1).div(growth.add(1)))
        .div(steps)
        .toConst()
      const point = cameraKilometers.add(direction.mul(distance)).toConst() as unknown as Node<'vec3'>
      const height = heightAlong(distance).toConst()
      const footprintKilometers = max(distance.mul(pixelPerKilometer), step.mul(steps).div(evenSteps).div(detail)).toConst() as unknown as Node<'float'>
      const fallen = float(1).sub(height)
      const { density, strandHeight } = cirrusField(shading, {
        drifted: shading.driftedPoint(point),
        localCoverage: coverageAlong(distance),
        footprintKilometers,
        trailKilometers: fallen.mul(fallen).mul(TRAIL_KILOMETERS) as unknown as Node<'float'>,
      })
      // The ice fills a share of the thickness about its height there, and the whole of it upwards adds up to the density,
      // which a single step takes as it is.
      const away = height.sub(mix(float(STRAND_THICKNESS), float(1 - STRAND_THICKNESS), strandHeight)).div(STRAND_THICKNESS)
      const profile = exp(away.mul(away).negate()).div(STRAND_THICKNESS * Math.sqrt(Math.PI))
      const here = density
        .mul(select(steps.greaterThan(1), profile, 1))
        .mul(step)
        .div(shading.thicknessKilometers)
        .toConst()

      depth.addAssign(here)
      weightedDistance.addAssign(here.mul(distance))
    })
    If(depth.greaterThan(1e-4), () => {
      const distance = weightedDistance.div(depth).toConst()
      const point = cameraKilometers.add(direction.mul(distance)).toConst()
      const up = point.mul(shading.inverseSquaredRadii).normalize().toConst()
      const incidence = max(direction.dot(up).abs(), 0.02).toConst()

      hit.distanceKilometers.assign(distance)
      hit.point.assign(point)
      hit.viewOpticalDepth.assign(depth.mul(shading.maximumOpticalDepth))
      hit.opticalDepth.assign(hit.viewOpticalDepth.mul(incidence))
      // Ice this thin is lit alike from both sides.
      hit.fromAbove.assign(select(direction.dot(up).lessThan(0), saturate(depth.mul(incidence).mul(4)), float(0)))
      hit.normal.assign(up)
    })
  })
}

/**
 * A pixel's cirrus into `hit`, up to the scene (whose depth is read up to `depthOffsetPixels` away): in one step from far above, where the thickness does not show (`cirrusSteps`).
 *
 * @internal
 */
export const findCirrus = (shading: CloudShading, pass: CloudPassFrame, pixel: CloudPixelRay & { depthOffsetPixels: number }, hit: CloudHit): void => {
  const { cameraKilometers, cirrusSteps } = pass.view
  const { direction, sceneKilometers, pixelPerKilometer } = pixel
  const slab = shading.slabSegment(pass.view, direction)

  If(slab.hits.and(slab.leave.greaterThan(0)), () => {
    const start = max(slab.enter, 0).toConst() as unknown as Node<'float'>
    const seen = shellPixel({ cameraKilometers, direction, distanceKilometers: start, pixelPerKilometer }, shading.inverseSquaredRadii)
    const slackKilometers = depthSlackKilometers(seen, pass.view.scaledOffsetTop.greaterThan(0), pixel.depthOffsetPixels)
    const end = min(slab.leave, sceneKilometers.add(slackKilometers)).toConst()
    const steps = min(cirrusSteps, max(end.sub(start).div(CIRRUS_STEP_KILOMETERS).ceil(), FEWEST_CIRRUS_STEPS)).toConst() as unknown as Node<'float'>
    const jitter = select(steps.greaterThan(1), pass.jitter.sub(0.5).mul(CIRRUS_JITTER).add(0.5), 0.5) as unknown as Node<'float'>

    marchCirrus(shading, { cameraKilometers, direction, start, end, pixelPerKilometer, jitter, steps, view: pass.view }, hit)
  })
}
