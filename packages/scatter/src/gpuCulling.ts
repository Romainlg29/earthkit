import { Frustum, Matrix4, Vector4, type Camera } from 'three'
import { uniform } from 'three/tsl'
import type { ComputeNode, WebGPURenderer } from 'three/webgpu'

import { CullingPool } from './cullingPool.js'
import type { CullingAttributeNames, CullingLayout, CullingUniforms } from './cullingShared.js'

export { CullingHandle, CullingPool } from './cullingPool.js'
export { RangeAllocator, type CullingAttributeNames, type CullingLayout, type CullingUniforms } from './cullingShared.js'

// Per-object culling on the GPU (WebGPU only): each variant's objects in pooled buffers (`cullingPool.ts`), tested once a
// frame in one compute call (`cullingKernels.ts`) against the frustum and their fade, the survivors packed per level of
// detail into each tile's indirect draw arguments: off-screen objects cost no vertices or fragments, same draw calls.

const frustum = new Frustum()

/**
 * Internal: the culling of one scatter: its pools (one per variant), its frustum, its compute call.
 * @example
 * // no-check
 * const culling = new GpuCulling(renderer, uniforms, names)
 * const pool = culling.pool(0, layout)
 */
export class GpuCulling {
  readonly pools: (CullingPool | null)[] = []
  /**
   * The view frustum's side planes in view space (inward normal in xyz, distance in w). Not its near and far planes:
   * the sides meet at the camera, so they already leave out what is behind it, the fade leaves out what is too far,
   * and the sides read the same whatever the depth convention (reversed, logarithmic).
   */
  protected readonly planes = Array.from({ length: 4 }, () => uniform(new Vector4()))
  protected readonly kernels: ComputeNode[] = []
  /** What the last call culled for: skipped when neither the camera nor any tile changed since. */
  protected readonly lastProjection = new Matrix4()
  protected lastVersion = -1
  /** Bumped whenever a tile is added, moved or removed, or a setting the culling reads changes. */
  version = 0

  constructor(
    readonly renderer: WebGPURenderer,
    readonly uniforms: CullingUniforms,
    readonly names: CullingAttributeNames,
  ) {}

  /** The pool for a variant, built anew when its layout changed (its tiles must all have been released). */
  pool(variant: number, layout: CullingLayout): CullingPool {
    let pool = this.pools[variant] ?? null

    if (pool !== null && !sameLayout(pool.layout, layout)) {
      pool.dispose()
      pool = null
    }

    if (pool === null) {
      pool = new CullingPool(layout, { renderer: this.renderer, uniforms: this.uniforms, planes: this.planes, names: this.names })
      this.pools[variant] = pool
    }

    return pool
  }

  /**
   * Culls the tiles queued this frame (`CullingPool.queue`), in one compute call. `camera` gives the frustum; nothing is
   * dispatched when neither it nor any tile changed since the last call.
   * @hot
   */
  run(renderer: WebGPURenderer, camera: Camera): void {
    let anyQueued = false
    // The same tiles, counts and model-view matrices as last time (a tile shown again may hold counts from another
    // view; the earth may move under a still camera), the same projection, nothing placed or moved since.
    let changed = this.lastVersion !== this.version || !this.lastProjection.equals(camera.projectionMatrix)

    for (const pool of this.pools) {
      if (pool === null) continue

      if (pool.queuedChunks() > 0) anyQueued = true

      // Each pool compares (and keeps) its own queue: every one is checked, so each keeps this frame's.
      if (pool.queueChanged()) changed = true
    }

    const unchanged = !changed

    if (unchanged || !anyQueued) {
      for (const pool of this.pools) pool?.clearQueue()

      return
    }

    this.lastVersion = this.version
    this.lastProjection.copy(camera.projectionMatrix)
    frustum.setFromProjectionMatrix(camera.projectionMatrix)
    for (let index = 0; index < 4; index++) {
      const plane = frustum.planes[index]!

      this.planes[index]!.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    }

    const kernels = this.kernels

    kernels.length = 0
    for (const pool of this.pools) pool?.collect(kernels)

    if (kernels.length > 0) void renderer.compute(kernels)
  }

  dispose(): void {
    for (const pool of this.pools) pool?.dispose()

    this.pools.length = 0
  }
}

/**
 * Internal: whether a renderer can cull on the GPU: WebGPU, initialised, with indirect draws that start past the first instance.
 * @example
 * // no-check
 * const culls = settings.gpuCulling && supportsGpuCulling(renderer)
 */
export const supportsGpuCulling = (renderer: WebGPURenderer | undefined): boolean => {
  if (renderer === undefined || !renderer.hasInitialized()) return false

  const backend = renderer.backend as { isWebGPUBackend?: boolean }
  // Not under a velocity output (temporal anti-aliasing, motion blur): three would copy each mesh's whole pooled
  // matrices every frame for the previous positions, which the packing reorders anyway.
  const mrt = (renderer as { getMRT?: () => { has?: (name: string) => boolean } | null }).getMRT?.()

  if (mrt?.has?.('velocity') === true) return false

  return backend.isWebGPUBackend === true && renderer.hasFeature('indirect-first-instance')
}

const sameLayout = (first: CullingLayout, second: CullingLayout): boolean => {
  return (
    first.impostor === second.impostor &&
    first.shadow === second.shadow &&
    first.levels.length === second.levels.length &&
    first.levels.every((level, index) => level.count === second.levels[index]!.count && level.indexed === second.levels[index]!.indexed) &&
    first.switches.length === second.switches.length &&
    first.switches.every((each, index) => each === second.switches[index]) &&
    first.attributeNames.length === second.attributeNames.length &&
    first.attributeNames.every((name, index) => name === second.attributeNames[index])
  )
}
