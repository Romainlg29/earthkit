import type { Node, NodeBuilder } from 'three/webgpu'

import { bool, Discard, expression, Fn, fwidth, If, select } from 'three/tsl'

/**
 * A mask (`NodeMaterial.maskNode`) that also ends the shader where it discards: WebGPU runs a discarded fragment to the
 * end otherwise, textures and lighting included. For a material whose mask hides large areas; pass the mask it had.
 *
 * @example
 * ```ts
 * import { endDiscardedFragments } from '@earthkit/globe/nodes'
 * import { positionWorld } from 'three/tsl'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const material = new MeshStandardNodeMaterial()
 * material.maskNode = endDiscardedFragments(positionWorld.y.greaterThan(0))
 * ```
 */
export const endDiscardedFragments = (kept: Node<'bool'>): Node<'bool'> => {
  return Fn((_inputs: unknown, builder: NodeBuilder) => {
    const keep = bool(kept).toVar()

    // GLSL's discard ends the shader by itself.
    if ((builder.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true) {
      // Neighbours that are kept read this fragment's derivatives, for their textures' level of detail: 0 when it has none.
      const keptNeighbours = fwidth(select(keep, 0, 1)).toVar()

      If(keep.not().and(keptNeighbours.equal(0)), () => {
        Discard()
        // three's name for the fragment stage's result.
        expression('return output').toStack()
      })
    }

    return keep
  })() as unknown as Node<'bool'>
}
