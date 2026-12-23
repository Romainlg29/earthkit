import type { Atmosphere } from '@earthkit/globe'
import type { RenderPassInputs } from '@earthkit/globe/plugin'
import type { Vector2 } from 'three'
import type { Node, UniformNode } from 'three/webgpu'
import type { CloudHit, CloudViewNodes } from './cloudNodes.js'

/**
 * One build's render-pass inputs and the nodes that hold for every pixel of it.
 *
 * @internal
 */
export interface CloudPassFrame extends RenderPassInputs {
  projectionMatrixInverse: Node<'mat4'>
  worldMatrix: Node<'mat4'>
  near: Node<'float'>
  far: Node<'float'>
  view: CloudViewNodes
  focal: Node<'float'>
  alongRay: ReturnType<Atmosphere['createAerialPerspectiveAlongRay']> | null
  thicknessSteps: number
  volumetricSteps: number
  resolutionScale: number
  frameOffset: UniformNode<'vec2', Vector2>
  jitter: Node<'float'>
  farStartKilometers: Node<'float'>
  /** How far along the ray the clouds a pixel shows are, kilometres (`NO_CLOUD_KILOMETERS` for none): set as they are drawn. */
  cloudKilometers: Node<'float'>
}

/**
 * A pixel's ray: where on the screen it is cast, its direction in view and world axes, how far the scene is along it,
 * and a pixel's width at one kilometre.
 *
 * @internal
 */
export interface CloudPixelRay {
  rayCoordinates: Node<'vec2'>
  viewDirection: Node<'vec3'>
  direction: Node<'vec3'>
  sceneKilometers: Node<'float'>
  pixelPerKilometer: Node<'float'>
}

/**
 * Where a pixel's ray is cast on the screen and its direction in view axes.
 *
 * @internal
 */
export type CloudRayAim = Pick<CloudPixelRay, 'rayCoordinates' | 'viewDirection'>

/**
 * What the sheet finds: where the ray meets the mid-height shell, the cloud there, and the pixels to step through.
 *
 * @internal
 */
export interface CloudSheetFind {
  sheet: { hits: Node<'bool'>; near: Node<'float'>; far: Node<'float'> }
  hit: CloudHit
  marchPixels: Node<'float'>
}
