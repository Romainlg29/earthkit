import type { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { TextMesh } from '../../src/vector/worker/types.js'

/** Just enough of `WebGPURenderer` for the compositor. */
export const fakeRenderer = (): WebGPURenderer => {
  let target: RenderTarget | null = null
  let mrt: object | null = null

  return {
    autoClear: false,
    getRenderTarget: () => target,
    setRenderTarget: (next: RenderTarget | null) => void (target = next),
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getMRT: () => mrt,
    setMRT: (next: object | null) => void (mrt = next),
    getClearAlpha: () => 1,
    getClearColor: <Value>(color: Value) => color,
    setClearColor: () => {},
    render: () => {},
  } as unknown as WebGPURenderer
}

// Regions of 1/8 × 1/8 are textured at zoom 2 (tiles of 1/4).
export const tileCenter = [0.5, 0.5, 0.625, 0.625] // tile (2, 1)
export const neighbour = [0.625, 0.5, 0.75, 0.625] // tile (2, 1), next to tile (3, 1)
export const outOfReach = [0.25, 0.5, 0.375, 0.625] // tile (1, 1): tile (3, 1) is out of label reach
export const farAway = [0, 0, 0.125, 0.125] // tile (0, 3), far away

/** Labels for a fake tile: a region skips the redraw of tiles that show nothing. */
export const someLabels = {} as TextMesh
