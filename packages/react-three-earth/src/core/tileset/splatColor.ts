import { clamp, Fn, hash, If, instanceIndex, sRGBTransferEOTF, varyingProperty, vec4 } from 'three/tsl'
import type { Node, StorageBufferNode } from 'three/webgpu'

/**
 * Splats fainter than this are thinned out: a capture seen from some way off lays hundreds of layers on a pixel, most
 * under a tenth of its colour and many under a hundredth, and blending each costs the GPU as much as an opaque one.
 */
const FAINTEST_COVERAGE = 0.02

/**
 * three's vertex shader of splats (r187), with fewer and fuller faint splats: one of coverage `c` is kept with the
 * chance `c / FAINTEST_COVERAGE`, always the same ones, and drawn at that coverage, so their sum stays the same. It also
 * makes the colour linear, once per splat rather than per pixel. `order` gives the splat each instance draws.
 */
export const thinSplats = (vertexNode: Node<'vec4'>, order: StorageBufferNode<'uint'>): Node<'vec4'> => {
  return Fn(() => {
    const position = vertexNode.toVar()
    // The varying three's vertex and fragment shaders share: nodes of one name are one.
    const color = varyingProperty('vec4', 'vSplatColor')
    const coverage = color.w.toVar()

    If(coverage.lessThan(FAINTEST_COVERAGE), () => {
      If(coverage.lessThanEqual(hash(order.element(instanceIndex)).mul(FAINTEST_COVERAGE)), () => {
        position.assign(vec4(2, 2, 2, 1))
      })
      coverage.assign(FAINTEST_COVERAGE)
    })
    color.assign(vec4(sRGBTransferEOTF(clamp(color.xyz, 0, 1)) as unknown as Node<'vec3'>, coverage))

    return position
  })() as unknown as Node<'vec4'>
}
