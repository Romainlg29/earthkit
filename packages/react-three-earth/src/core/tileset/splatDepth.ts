import { NoBlending } from 'three'
import {
  cameraProjectionMatrix,
  cameraViewport,
  dot,
  Fn,
  highpModelViewMatrix,
  instanceIndex,
  log,
  max,
  min,
  positionGeometry,
  select,
  sqrt,
  unpackUnorm4x8,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { NodeMaterial, type Node, type StorageBufferNode } from 'three/webgpu'

/** Coverage from which a splat writes depth: low, so that splats which only add up to a solid surface write it too. */
const DEPTH_COVERAGE = 0.35
/** Half the side of the square with the area of a circle of radius 1. */
const SQUARE_HALF_SIDE = Math.sqrt(Math.PI) / 2
/** Of three's `GaussianSplat` (r187): its quad's half side, the pixels' own variance added to a splat's, the largest splat in pixels. */
const QUAD_HALF_SIDE = 2
const PIXEL_VARIANCE = 0.3
const LARGEST_SPLAT_PIXELS = 1024

/** The storage buffers three's `GaussianSplat` (r187) keeps private: a splat's centre, covariance (six numbers over two) and colour. */
export interface SplatBuffers {
  centerRead: StorageBufferNode<'vec4'>
  covarianceARead: StorageBufferNode<'vec4'>
  covarianceBRead: StorageBufferNode<'vec4'>
  colorRead: StorageBufferNode<'uint'>
}

/**
 * Writes the depth of splats, over the quad three draws them with. Each quad is cut to where its splat covers
 * `DEPTH_COVERAGE`, so no fragment is discarded: the GPU skips the hidden ones, and shades none.
 */
export const createSplatDepthMaterial = (buffers: SplatBuffers): NodeMaterial => {
  const material = new NodeMaterial()

  material.name = 'SplatDepth'
  material.vertexNode = splatDepthPosition(buffers)
  material.colorNode = vec4(0)
  // Drawn among the blended objects, after the splats' colour.
  material.transparent = true
  material.blending = NoBlending
  material.colorWrite = false
  material.depthWrite = true
  material.fog = false
  material.forceSinglePass = true

  return material
}

/** The projected covariance is three's (Zwicker et al. 2001, the affine approximation of perspective), its root a Cholesky factor. */
const splatDepthPosition = ({ centerRead, covarianceARead, covarianceBRead, colorRead }: SplatBuffers): Node<'vec4'> => {
  return Fn(() => {
    // Not in the sorted order: depth has none.
    const viewCenter = highpModelViewMatrix.mul(vec4(centerRead.element(instanceIndex).xyz, 1)).toConst()
    const covarianceA = covarianceARead.element(instanceIndex).toConst()
    const covarianceB = covarianceBRead.element(instanceIndex).toConst()
    const covariance = (vector: Node<'vec3'>): Node<'vec3'> =>
      vec3(
        dot(vector, covarianceA.xyz),
        dot(vector, vec3(covarianceA.y, covarianceA.w, covarianceB.x)),
        dot(vector, vec3(covarianceA.z, covarianceB.x, covarianceB.y)),
      ).toConst()
    // How the splat's own axes move it on the screen, in pixels.
    const inverseDepth = max(viewCenter.z.negate(), 0.01).reciprocal().toConst()
    const focalPixels = cameraViewport.zw.mul(0.5).mul(cameraProjectionMatrix.mul(vec4(1, 1, 0, 0)).xy)
    const perPixel = focalPixels.mul(inverseDepth).toConst()
    const slope = viewCenter.xy.mul(inverseDepth).toConst()
    const across = vec4(1, 0, slope.x, 0).mul(highpModelViewMatrix).xyz.mul(perPixel.x).toConst()
    const upward = vec4(0, 1, slope.y, 0).mul(highpModelViewMatrix).xyz.mul(perPixel.y).toConst()
    const covarianceAcross = covariance(across)
    const varianceAcross = dot(covarianceAcross, across).toConst()
    const shared = dot(covarianceAcross, upward).toConst()
    const varianceUpward = dot(covariance(upward), upward).toConst()
    const widenedAcross = varianceAcross.add(PIXEL_VARIANCE).toConst()
    const widenedUpward = varianceUpward.add(PIXEL_VARIANCE).toConst()
    const area = varianceAcross.mul(varianceUpward).sub(shared.mul(shared))
    const widenedArea = widenedAcross.mul(widenedUpward).sub(shared.mul(shared)).toConst()
    // A splat thinner than a pixel is spread over it, and fainter for it.
    const coverage = (unpackUnorm4x8(colorRead.element(instanceIndex)) as unknown as Node<'vec4'>).w.mul(sqrt(max(area, 0).div(widenedArea))).toConst()
    const radius = sqrt(max(log(coverage.div(DEPTH_COVERAGE)).mul(2), 0))
    const largest = min(sqrt(widenedAcross.add(widenedUpward)).reciprocal().mul(LARGEST_SPLAT_PIXELS), 1)
    const corner = positionGeometry.xy.mul(radius.mul(largest).mul(SQUARE_HALF_SIDE / QUAD_HALF_SIDE)).toConst()
    const rootAcross = sqrt(widenedAcross).toConst()
    const offsetPixels = vec2(
      corner.x.mul(rootAcross),
      corner.x
        .mul(shared)
        .add(corner.y.mul(sqrt(widenedArea)))
        .div(rootAcross),
    )
    const center = cameraProjectionMatrix.mul(viewCenter).toConst()
    const position = center.add(vec4(offsetPixels.mul(2).div(cameraViewport.zw).mul(center.w), 0, 0))

    // Outside the view for one too faint, or behind the camera.
    return select(coverage.greaterThan(DEPTH_COVERAGE).and(viewCenter.z.lessThan(-0.01)), position, vec4(2, 2, 2, 1))
  })() as unknown as Node<'vec4'>
}
