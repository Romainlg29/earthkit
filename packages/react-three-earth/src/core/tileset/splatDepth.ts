import { BufferAttribute, InstancedBufferGeometry, NoBlending } from 'three'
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
const OUTLINE_CORNERS = 8
/** The distance to the corners of the octagon with the area of a circle of radius 1. */
const OUTLINE_RADIUS = Math.sqrt((2 * Math.PI) / (OUTLINE_CORNERS * Math.sin((2 * Math.PI) / OUTLINE_CORNERS)))
/** Of three's `GaussianSplat` (r187): the pixels' own variance added to a splat's, and the largest splat in pixels. */
const PIXEL_VARIANCE = 0.3
const LARGEST_SPLAT_PIXELS = 1024
/** How far outside the view, in clip space, a splat's centre may lie to be drawn. */
const CENTER_CLIP_LIMIT = 1.4

/** The storage buffers three's `GaussianSplat` (r187) keeps private: a splat's centre, covariance (six numbers over two) and colour. */
export interface SplatBuffers {
  centerRead: StorageBufferNode<'vec4'>
  covarianceARead: StorageBufferNode<'vec4'>
  covarianceBRead: StorageBufferNode<'vec4'>
  colorRead: StorageBufferNode<'uint'>
}

/** The outline of `count` splats: an octagon, as a square one showed on lone splats against the sky. */
export const createSplatDepthGeometry = (count: number): InstancedBufferGeometry => {
  const geometry = new InstancedBufferGeometry()
  const corners = new Float32Array(OUTLINE_CORNERS * 3)
  const triangles: number[] = []

  for (let corner = 0; corner < OUTLINE_CORNERS; corner++) {
    const angle = ((corner + 0.5) * 2 * Math.PI) / OUTLINE_CORNERS

    corners[corner * 3] = OUTLINE_RADIUS * Math.cos(angle)
    corners[corner * 3 + 1] = OUTLINE_RADIUS * Math.sin(angle)
    if (corner >= 2) triangles.push(0, corner - 1, corner)
  }

  geometry.setAttribute('position', new BufferAttribute(corners, 3))
  geometry.setIndex(triangles)
  geometry.instanceCount = count

  return geometry
}

/**
 * Writes the depth of splats, over `createSplatDepthGeometry`. Each outline is cut to where its splat covers
 * `DEPTH_COVERAGE`, so no fragment is discarded: the GPU can skip the hidden ones before shading.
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
    const corner = positionGeometry.xy.mul(radius.mul(largest)).toConst()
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

    const limit = center.w.mul(CENTER_CLIP_LIMIT)
    // Those three draws no colour for write no depth.
    const drawn = viewCenter.z.lessThan(-0.01).and(max(center.x.abs(), center.y.abs()).lessThanEqual(limit))

    // Outside the view for the others, and for one too faint.
    return select(coverage.greaterThan(DEPTH_COVERAGE).and(drawn), position, vec4(2, 2, 2, 1))
  })() as unknown as Node<'vec4'>
}
