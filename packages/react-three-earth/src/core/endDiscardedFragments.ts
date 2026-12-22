import type { Node, NodeBuilder } from 'three/webgpu'

import { bool, Discard, expression, float, Fn, If, select, wgslFn } from 'three/tsl'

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
      // A kept fragment of the same 2 by 2 block reads this one's values, for its textures' level of detail.
      const blockDiffers = (blockDifference as unknown as (value: Node<'float'>) => Node<'float'>)(select(keep, float(0), float(1)) as Node<'float'>).toVar()

      If(keep.not().and(blockDiffers.equal(0)), () => {
        Discard()
        // three's name for the fragment stage's result.
        expression('return output').toStack()
      })
    }

    return keep
  })() as unknown as Node<'bool'>
}

/**
 * 0 where a value is the same over the whole 2 by 2 block of fragments. Fine derivatives: a coarse one may take a single
 * difference for the block and miss the fragment across the diagonal.
 */
const blockDifference = wgslFn(`
fn blockDifference(value: f32) -> f32 {
  let across = dpdxFine(value);

  return abs(across) + abs(dpdyFine(value)) + abs(dpdyFine(abs(across)));
}
`)
