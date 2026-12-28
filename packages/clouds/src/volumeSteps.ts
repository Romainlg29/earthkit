import type { Node } from 'three/webgpu'
import { ceil, clamp, float, max, min, select } from 'three/tsl'
import type { VolumeMarch, VolumeSampling } from './cloudMarchTypes.js'
import { VOLUME_FEWEST_STEPS, VOLUME_NEAR_STEP_KILOMETERS, VOLUME_NEAR_STEP_SHARE, VOLUME_SHORTEST_STEP_KILOMETERS } from './cloudNodes.js'
import { CLOUD_VOLUME_RANGE_METERS } from './cloudSettings.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'

/** The steps past the near stretch are about this long, kilometres: the volume's reach over the quality's steps. */
const farStepLength = (maximumSteps: number): number => CLOUD_VOLUME_RANGE_METERS / 1000 / maximumSteps

/**
 * The most steps a ray takes past its near stretch, on top of the quality's `maximumSteps`.
 *
 * @internal
 */
export const mostFarSteps = (nearStretchKilometers: number, maximumSteps: number): number =>
  Math.max(Math.ceil((CLOUD_VOLUME_RANGE_METERS / 1000 - nearStretchKilometers) / farStepLength(maximumSteps)), 0)

/**
 * The steps of the volumetric march over a ray: the quality's own over its near stretch, shorter near the camera, then even ones to its end.
 * Each pixel starts by its own share of a step (a fine grain). How: docs/spike/SPIKE.md, "Clouds: the volume's steps".
 *
 * @internal
 */
export const volumeSteps = (
  { start, end, pixelPerKilometer }: CloudRaySpan,
  nearStretchKilometers: number,
  maximumSteps: number,
): Pick<VolumeMarch, 'farStepKilometers' | 'length' | 'nearShare' | 'shareStep' | 'steps'> => {
  const length = min(end.sub(start), nearStretchKilometers).toConst()
  // Steps finer than half a pixel show nothing: a layer seen from high above it takes fewer. Placed storms keep theirs.
  const pixelShare = mostFarSteps(nearStretchKilometers, maximumSteps) > 0 ? 0.5 : 0
  const shortestStep = max(start.mul(pixelPerKilometer).mul(pixelShare), VOLUME_SHORTEST_STEP_KILOMETERS)
  const nearSteps = clamp(ceil(length.div(shortestStep)), Math.min(VOLUME_FEWEST_STEPS, maximumSteps), maximumSteps).toConst()
  const farLength = end.sub(start).sub(length).toConst()
  const farSteps = ceil(farLength.div(farStepLength(maximumSteps))).toConst()

  return {
    length,
    shareStep: float(1).div(nearSteps).toConst(),
    steps: nearSteps.add(farSteps).toConst(),
    farStepKilometers: farLength.div(max(farSteps, 1)).toConst(),
    // They start short level with the layer too: longer, the mist around the camera changed shade along a line.
    nearShare: min(nearSteps.mul(VOLUME_NEAR_STEP_KILOMETERS).div(length), VOLUME_NEAR_STEP_SHARE).toConst(),
  } as unknown as Pick<VolumeMarch, 'farStepKilometers' | 'length' | 'nearShare' | 'shareStep' | 'steps'>
}

/**
 * How far along the ray the march's step lies and how long it is, kilometres: lengthening over the near stretch (a `share` up to 1), even past it.
 *
 * @internal
 */
export const stepAlongRay = ({
  start,
  length,
  share,
  nearShare,
  shareStep,
  farStepKilometers,
}: VolumeSampling): { distance: Node<'float'>; wholeStep: Node<'float'> } => {
  const near = min(share, 1).toConst()
  const past = max(share.sub(1), 0).div(shareStep)
  const distance = start.add(length.mul(near.mul(nearShare).add(near.mul(near).mul(float(1).sub(nearShare))))).add(past.mul(farStepKilometers))
  const nearStep = length.mul(near.mul(float(2).sub(nearShare.mul(2))).add(nearShare)).mul(shareStep)

  return {
    distance: distance.toConst(),
    wholeStep: select(share.greaterThan(1), farStepKilometers, nearStep).toConst(),
  } as unknown as { distance: Node<'float'>; wholeStep: Node<'float'> }
}
