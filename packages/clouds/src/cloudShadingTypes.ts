import type { Node } from 'three/webgpu'

/**
 * The octaves of `CloudShading.fractalNoise`: how many, from which corner of the noise (`offset`), how fast they drift
 * as the clouds reshape (`evolution`), each one's amplitude against the one before, and how many it is normalised over.
 *
 * @internal
 */
export interface CloudFractalOctaves {
  octaves: number
  offset: number
  evolution: number
  persistence: number
  normalizingOctaves?: number
}

/** Where a stretch of a ray starts and ends, kilometres from the camera. @internal */
export interface CloudSpan {
  start: Node<'float'>
  end: Node<'float'>
}

/** The rain over a point: the density of the cloud it falls from, 0 to 1, and how hard it falls, 0 to 1. @internal */
export interface CloudRain {
  core: Node<'float'>
  rain: Node<'float'>
}

/**
 * A pixel's ray through the layer, from `start` to `end` kilometres along it (`end` past `start`), and a pixel's width
 * at one kilometre: what `CloudShading.alongRay` reads a slowly changing field over.
 *
 * @internal
 */
export interface CloudRaySpan {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  start: Node<'float'>
  end: Node<'float'>
  pixelPerKilometer: Node<'float'>
  /** A ray no longer than this, kilometres, reads what changes slowly along it once, halfway, instead of three times. Default: never. */
  readOnceKilometers?: number
  /** For steps that mostly move forward along a long ray: reads at the steps' pace, no further apart than this, kilometres, nor than half the ray. */
  longestGapKilometers?: number
}
