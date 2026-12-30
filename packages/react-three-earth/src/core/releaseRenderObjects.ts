import type { Object3D } from 'three'

/**
 * Frees what three's WebGPU renderer keeps for an object it drew: its render objects, held by the object's material while
 * that material lives on. A tile's mesh that shares a material and only disposes its geometry otherwise stays reachable,
 * with all its buffers (0.9 GB a minute in the city example). Dispose the geometry first, then call this.
 *
 * @internal
 */
export const releaseRenderObjects = (object: Object3D): void => {
  ;(object as unknown as { dispatchEvent(event: { type: 'dispose' }): void }).dispatchEvent({ type: 'dispose' })
}
