import type { Camera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import { backgroundCompilationsPending } from '../backgroundCompilation.js'
import type { Earth } from '../Earth.js'

/**
 * A camera this close to the Earth's centre has not been placed: a fresh three.js camera starts near the origin,
 * deep inside the planet (the polar radius is 6357 km).
 */
const UNPLACED_CAMERA_DISTANCE_METERS = 6_000_000

/**
 * True while a camera is still where a fresh three.js camera starts, near the Earth's centre (or there is none yet).
 *
 * @hot
 * @internal
 */
export const isNearEarthCenter = (camera: Camera | null): boolean => {
  if (camera === null) return true

  camera.updateMatrixWorld()
  const elements = camera.matrixWorld.elements
  const x = elements[12]!
  const y = elements[13]!
  const z = elements[14]!

  // Not `Math.hypot`: it allocates on every call, and this runs every frame.
  return x * x + y * y + z * z < UNPLACED_CAMERA_DISTANCE_METERS * UNPLACED_CAMERA_DISTANCE_METERS
}

/**
 * `Earth.isLoading`: tilesets, terrain tiles or imagery loading or waiting, plugins loading, shaders compiling in the background
 * (once `compilationRenderer` is set), or the atmosphere generating.
 *
 * @internal
 */
export const earthIsLoading = ({ terrain, tilesets, plugins, atmosphere }: Earth, compilationRenderer: WebGPURenderer | null): boolean => {
  if (terrain?.loading === true || tilesets.loading) return true

  if (plugins.loading) return true

  // Shaders compiling in the background: what they draw is not on screen yet.
  if (compilationRenderer !== null && (backgroundCompilationsPending() > 0 || terrain?.waitingForFirstCompile === true || tilesets.waitingForFirstCompile)) {
    return true
  }

  // A failed generation leaves the atmosphere off for good: it must not hold `idle` back.
  return atmosphere !== null && atmosphere.generating && atmosphere.context.texturesReady.value !== 1
}

/**
 * Resolves on the earth's next `load` event.
 *
 * @internal
 */
export const nextLoadEvent = (earth: Earth): Promise<void> => {
  return new Promise<void>(resolve => {
    const onLoad = (): void => {
      earth.removeEventListener('load', onLoad)
      resolve()
    }

    earth.addEventListener('load', onLoad)
  })
}
