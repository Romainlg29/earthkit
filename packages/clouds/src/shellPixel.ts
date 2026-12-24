import { abs, dot, float, max, select, sqrt } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * How far from a pixel's centre the depth read for it may lie, in pixels: a multisampled depth keeps one of the pixel's
 * four samples, (1/8, 3/8) away.
 *
 * @internal
 */
export const DEPTH_SAMPLE_OFFSET_PIXELS = 0.4

/**
 * A pixel's ray and where it meets a cloud shell.
 *
 * @internal
 */
export interface ShellRay {
  cameraKilometers: Node<'vec3'>
  direction: Node<'vec3'>
  distanceKilometers: Node<'float'>
  /** A pixel's width at one kilometre, kilometres. */
  pixelPerKilometer: Node<'float'>
}

/**
 * What a pixel covers of the shell where its ray meets it.
 *
 * @internal
 */
export interface ShellPixel {
  point: Node<'vec3'>
  up: Node<'vec3'>
  /** Cosine and sine of the angle between the ray and the vertical; the cosine is kept from 0. */
  incidence: Node<'float'>
  slant: Node<'float'>
  /** The pixel's length on the shell along the ray, kilometres: longer at grazing angles. */
  footprintKilometers: Node<'float'>
}

/** @internal */
export const shellPixel = ({ cameraKilometers, direction, distanceKilometers, pixelPerKilometer }: ShellRay, inverseSquaredRadii: Node<'vec3'>): ShellPixel => {
  const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()
  const up = point.mul(inverseSquaredRadii).normalize().toConst()
  const incidence = max(abs(dot(direction, up)), 0.02).toConst()
  const slant = sqrt(max(float(1).sub(incidence.mul(incidence)), 0)).toConst()
  const footprintKilometers = distanceKilometers.mul(pixelPerKilometer).div(incidence).toConst()

  return { point, up, incidence, slant, footprintKilometers } as unknown as ShellPixel
}

/**
 * How much nearer than the ground on the ray its depth may read, kilometres, taken `offsetPixels` away. From orbit, on
 * ground seen at a slant, that is more than the clouds' height: compared as read, the ground cut them away in blocks.
 * None from under the shell (`above` false), where no ground lies behind it.
 *
 * @internal
 */
export const depthSlackKilometers = ({ slant, footprintKilometers }: ShellPixel, above: Node<'bool'>, offsetPixels: number): Node<'float'> => {
  return select(above, footprintKilometers.mul(slant).mul(offsetPixels), float(0)) as unknown as Node<'float'>
}
