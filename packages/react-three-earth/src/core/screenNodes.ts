import { Matrix4, type Camera, type PerspectiveCamera } from 'three'
import {
  float,
  Fn,
  fract,
  If,
  int,
  isBackgroundDepth,
  uv,
  getViewPosition,
  logarithmicDepthToViewZ,
  perspectiveDepthToViewZ,
  pow,
  max,
  screenCoordinate,
  uniform,
  vec2,
  vec4,
} from 'three/tsl'
import type { Node, TextureNode, UniformNode } from 'three/webgpu'

/**
 * Shader helpers for screen-space passes (render passes, fullscreen effects): the ray through a pixel, the distance in
 * the depth buffer, per-pixel noise and the phase function of droplets. The atmosphere, the translucent pass and
 * `@earthkit/clouds` build on these, so effects that use them line up with the sky and the haze exactly.
 */

/** A camera's matrices and clip planes as uniforms, copied from the camera at every render. */
export interface ScreenCameraNodes {
  readonly projectionMatrixInverse: UniformNode<'mat4', Matrix4>
  readonly worldMatrix: UniformNode<'mat4', Matrix4>
  readonly near: UniformNode<'float', number>
  readonly far: UniformNode<'float', number>
}

/**
 * Uniforms that follow `camera`, for a pass that reads the scene seen from it. three's `cameraProjectionMatrixInverse`
 * and `cameraWorldMatrix` follow the camera being rendered, which in a fullscreen pass is the pass's own, not the scene's.
 *
 * @example
 * ```ts
 * import { createScreenCameraNodes } from '@earthkit/globe/nodes'
 * import type { PerspectiveCamera } from 'three'
 *
 * declare const camera: PerspectiveCamera
 *
 * const { projectionMatrixInverse, worldMatrix, near, far } = createScreenCameraNodes(camera)
 * ```
 */
export const createScreenCameraNodes = (camera: Camera): ScreenCameraNodes => {
  const perspective = camera as PerspectiveCamera

  return {
    projectionMatrixInverse: uniform(new Matrix4()).onRenderUpdate((_frame, self) => void self.value.copy(camera.projectionMatrixInverse)),
    worldMatrix: uniform(new Matrix4()).onRenderUpdate((_frame, self) => void self.value.copy(camera.matrixWorld)),
    near: uniform(1).onRenderUpdate(() => perspective.near),
    far: uniform(1).onRenderUpdate(() => perspective.far),
  }
}

/**
 * The unit ray through `coordinates` (0 to 1 across the screen, as `screenUV`), in the camera's view axes. Its `z` is
 * negative; a view-space depth divided by it gives the distance along the ray.
 *
 * @example
 * ```ts
 * import { createScreenCameraNodes, screenViewDirection } from '@earthkit/globe/nodes'
 * import { screenUV } from 'three/tsl'
 * import type { PerspectiveCamera } from 'three'
 *
 * declare const camera: PerspectiveCamera
 *
 * const { projectionMatrixInverse } = createScreenCameraNodes(camera)
 * const viewDirection = screenViewDirection(screenUV, projectionMatrixInverse)
 * ```
 */
export const screenViewDirection = (coordinates: Node<'vec2'>, projectionMatrixInverse: Node<'mat4'>): Node<'vec3'> => {
  // Any point along the ray gives its direction; mid-range depth is defined for all depth modes.
  return getViewPosition(coordinates, float(0.5), projectionMatrixInverse).normalize() as Node<'vec3'>
}

/**
 * A view-axes direction turned into world axes (ECEF for the globe) by the camera's world matrix.
 *
 * @example
 * ```ts
 * import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection } from '@earthkit/globe/nodes'
 * import { screenUV } from 'three/tsl'
 * import type { PerspectiveCamera } from 'three'
 *
 * declare const camera: PerspectiveCamera
 *
 * const screenCamera = createScreenCameraNodes(camera)
 * const viewDirection = screenViewDirection(screenUV, screenCamera.projectionMatrixInverse)
 * const worldDirection = viewToWorldDirection(viewDirection, screenCamera.worldMatrix)
 * ```
 */
export const viewToWorldDirection = (viewDirection: Node<'vec3'>, worldMatrix: Node<'mat4'>): Node<'vec3'> => {
  return worldMatrix.mul(vec4(viewDirection, 0)).xyz.normalize() as Node<'vec3'>
}

/**
 * The view-space depth (`viewZ`, negative in front of the camera) of a depth-buffer value, matching how the renderer was
 * created: logarithmic, or standard and reversed perspective. The counterpart of `depthFromViewZ`.
 */
export const viewZFromDepth = Fn(
  (
    [depth, near, far]: [Node<'float'>, Node<'float'>, Node<'float'>],
    builder: { renderer: { reversedDepthBuffer?: boolean; logarithmicDepthBuffer?: boolean } },
  ) => {
    const { reversedDepthBuffer = false, logarithmicDepthBuffer = false } = builder.renderer

    return logarithmicDepthBuffer && !reversedDepthBuffer ? logarithmicDepthToViewZ(depth, near, far) : perspectiveDepthToViewZ(depth, near, far)
  },
) as unknown as (depth: Node<'float'>, near: Node<'float'>, far: Node<'float'>) => Node<'float'>

/**
 * A value from 0 to 1 per pixel, evenly spread between neighbours (Jimenez's interleaved gradient noise, 2014): cheap, no
 * texture, and it turns the banding of a few samples into fine grain. `offset` (0 to 1) moves it, for example by a
 * different share each frame so that frames blended together see different values.
 *
 * @example
 * ```ts
 * import { interleavedGradientNoise } from '@earthkit/globe/nodes'
 * import { uniform } from 'three/tsl'
 *
 * // A different offset each frame, so that the frames blended together see different grain.
 * const frameOffset = uniform(0)
 * const jitter = interleavedGradientNoise(frameOffset)
 * const startOfRay = jitter.mul(100)
 * ```
 */
export const interleavedGradientNoise = (offset?: Node<'float'>): Node<'float'> => {
  const noise = fract(screenCoordinate.xy.dot(vec2(0.06711056, 0.00583715))).mul(52.9829189)

  return fract(offset === undefined ? noise : noise.add(offset)) as Node<'float'>
}

/**
 * Henyey-Greenstein's phase function, per steradian: the share of light scattered at the angle whose cosine is `cosine`,
 * for an `asymmetry` from -1 (all backwards) through 0 (the same every way) to 1 (all forwards). Water droplets scatter
 * forwards, about 0.75 to 0.85.
 *
 * @example
 * ```ts
 * import { henyeyGreenstein } from '@earthkit/globe/nodes'
 * import { float } from 'three/tsl'
 *
 * // Water droplets scatter mostly forwards; the cosine is of the angle between the ray and the sun.
 * const cosine = float(0.9)
 * const phase = henyeyGreenstein(cosine, 0.8)
 * ```
 */
export const henyeyGreenstein = (cosine: Node<'float'>, asymmetry: number): Node<'float'> => {
  const squared = asymmetry * asymmetry

  return float((1 - squared) / (4 * Math.PI)).div(pow(max(float(1 + squared).sub(cosine.mul(2 * asymmetry)), 1e-4), 1.5)) as Node<'float'>
}

/**
 * Calls `visit` with the depth of each of the four pixels beside this one that holds geometry (not the background),
 * inside the shader's `If` for it. Only for a depth that is a texture to sample.
 *
 * @internal
 */
export const forEachNeighbouringDepth = (depthTexture: TextureNode, visit: (depth: Node<'float'>) => void): void => {
  const texel = vec2(1)
    .div(vec2(depthTexture.size(int(0)) as Node<'ivec2'>))
    .toConst()

  for (const [x, y] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const depth = depthTexture.sample(uv().add(texel.mul(vec2(x, y)))).x.toConst()

    If(isBackgroundDepth(depth).not(), () => visit(depth as Node<'float'>))
  }
}
