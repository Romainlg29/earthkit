import type { Node } from 'three/webgpu'
import { type Atmosphere } from '@earthkit/globe'
import { type CloudEnvelope } from './cloudNodes.js'
import type { cloudNoiseTextures } from './noise.js'

/**
 * A pixel's ray through the layer's thickness, for `CloudMarch.marchThickness`.
 *
 * @internal
 */
export interface CloudThicknessRay {
  direction: Node<'vec3'>
  /** Where the march may start, kilometres (past the volume), and where the scene stops it. */
  startKilometers: Node<'float'>
  sceneKilometers: Node<'float'>
  /** The pixel's share of the fade band the far layer has taken over. */
  farJitter: Node<'float'>
  pixelPerKilometer: Node<'float'>
  /** How many pixels the thickness spans along the ray, and the most steps through it. */
  thicknessPixels: Node<'float'>
  maximumSteps: number
}

/**
 * A pixel's ray through the volume, for `CloudMarch.marchVolume`.
 *
 * @internal
 */
export interface CloudVolumeRay {
  direction: Node<'vec3'>
  /** Where the ray enters and leaves the layer, kilometres from the camera. */
  enter: Node<'float'>
  leave: Node<'float'>
  pixelPerKilometer: Node<'float'>
  atmosphere: Atmosphere | null
  maximumSteps: number
  /** The pixel's share of a step, moved each frame. */
  jitter: Node<'float'>
}

/**
 * A cloud's density once the detail noise has eaten into it, 0 to 1, and how its creases are lit (`LitVolumeColumn`).
 *
 * @internal
 */
export interface ErodedDensity {
  density: Node<'float'>
  creases: Node<'float'>
}

/**
 * What the thickness march found: where along the ray, how dense, between steps how long.
 *
 * @internal
 */
export interface CloudThicknessFind {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  pixelPerKilometer: Node<'float'>
  belowBase: Node<'bool'>
  hitDistance: Node<'float'>
  hitDensity: Node<'float'>
  stepKilometers: Node<'float'>
  /** How heaped the clouds are at the hit, 0 to 1. */
  heaping: Node<'float'>
}

/**
 * The volume's 3D noise textures.
 *
 * @internal
 */
export type CloudNoiseTextures = ReturnType<typeof cloudNoiseTextures>

/**
 * The sun, the Moon and the sky over the volume, the same along a ray.
 *
 * @internal
 */
export interface VolumeLights {
  sun: Node<'vec3'>
  sky: Node<'vec3'>
  moon: Node<'vec3'>
  sunDirection: Node<'vec3'>
  moonDirection: Node<'vec3'>
  sunLit: Node<'bool'>
  moonLit: Node<'bool'>
  sunCosine: Node<'float'>
  moonCosine: Node<'float'>
  sunScatteringCosine: Node<'float'>
  moonScatteringCosine: Node<'float'>
  sunPhases: Node<'float'>[]
  moonPhases: Node<'float'>[]
}

/**
 * One ray's volumetric march: what stays the same along it, and its shader variables.
 *
 * @internal
 */
export interface VolumeMarch {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  pixelPerKilometer: Node<'float'>
  jitter: Node<'float'>
  textures: CloudNoiseTextures
  coverageAlong: (distanceKilometers: Node<'float'>) => Node<'float'>
  heapingAlong: (distanceKilometers: Node<'float'>) => Node<'float'>
  noiseAlong: (distanceKilometers: Node<'float'>, footprintKilometers: Node<'float'>) => Node<'float'>
  up: Node<'vec3'>
  lights: VolumeLights
  start: Node<'float'>
  length: Node<'float'>
  steps: Node<'float'>
  shareStep: Node<'float'>
  nearShare: Node<'float'>
  /** The length of the steps past `length`, kilometres, where `share` is over 1. */
  farStepKilometers: Node<'float'>
  sunDrifted: Node<'vec3'>
  sunRise: Node<'float'>
  transmittance: Node<'float'>
  radiance: Node<'vec3'>
  weightedDistance: Node<'float'>
  /** `CloudVolume.seenKilometers`. */
  seenKilometers: Node<'float'>
  weights: Node<'float'>
  index: Node<'float'>
  share: Node<'float'>
  stride: Node<'float'>
  advance: Node<'float'>
  clearSteps: Node<'float'>
  part: Node<'float'>
  emptyParts: Node<'float'>
  partsLeft: Node<'float'>
}

/**
 * What `CloudMarch.volumeSample` reads of a march, whichever steps it takes.
 *
 * @internal
 */
export type VolumeSampling = Pick<
  VolumeMarch,
  | 'cameraKilometers'
  | 'coverageAlong'
  | 'direction'
  | 'farStepKilometers'
  | 'heapingAlong'
  | 'length'
  | 'nearShare'
  | 'noiseAlong'
  | 'part'
  | 'pixelPerKilometer'
  | 'share'
  | 'shareStep'
  | 'start'
>

/**
 * A step of the volumetric march: where it is, and the layer's clouds there.
 *
 * @internal
 */
export interface VolumeSample {
  distance: Node<'float'>
  step: Node<'float'>
  height: Node<'float'>
  drifted: Node<'vec3'>
  footprintKilometers: Node<'float'>
  envelope: CloudEnvelope
  inColumn: Node<'float'>
}

/**
 * A step in a cloud's column: its extinction, and where it reads the noise.
 *
 * @internal
 */
export interface VolumeColumn extends VolumeSample {
  columnExtinction: Node<'float'>
  noisePoint: Node<'vec3'>
}

/**
 * A step to light: `creases` scales its light: under 1 between the bumps the detail noise cuts, over 1 on them; `depth` is how deep
 * inside the cloud it is, in densities, before that noise.
 *
 * @internal
 */
export interface LitVolumeColumn extends VolumeColumn {
  creases: Node<'float'>
  depth: Node<'float'>
}
