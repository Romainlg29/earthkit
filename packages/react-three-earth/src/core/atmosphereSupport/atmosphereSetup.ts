import type { WebGPURenderer } from 'three/webgpu'

import { AtmosphereTextureCache } from '../../atmosphere/AtmosphereTextureCache.js'

let sharedCache: AtmosphereTextureCache | null = null

/**
 * The texture cache `AtmosphereOptions.cache` asks for: none, the cache shared by every atmosphere, or the app's own.
 *
 * @internal
 */
export const resolveCache = (cache: boolean | AtmosphereTextureCache): AtmosphereTextureCache | null => {
  return cache === false ? null : cache === true ? (sharedCache ??= new AtmosphereTextureCache()) : cache
}

let warnedAboutDepthBuffer = false

/**
 * Warns once when the renderer's depth buffer cannot resolve the distances the haze needs.
 *
 * @internal
 */
export const warnAboutDepthBuffer = (renderer: WebGPURenderer): void => {
  // A logarithmic depth buffer resolves long ranges well too.
  if (renderer.reversedDepthBuffer || renderer.logarithmicDepthBuffer || warnedAboutDepthBuffer) return

  warnedAboutDepthBuffer = true
  console.warn('Atmosphere: create the renderer with `reversedDepthBuffer: true`, or the haze bands on distant terrain.')
}
