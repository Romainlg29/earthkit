import { DataTexture, LinearFilter } from 'three'

/**
 * Bound until a coverage map loads: one clear texel.
 *
 * @internal
 */
export const PLACEHOLDER_TEXTURE = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)

// Filtered as the maps are, so that swapping one in never changes the shader's cache key.
PLACEHOLDER_TEXTURE.minFilter = LinearFilter
PLACEHOLDER_TEXTURE.magFilter = LinearFilter
PLACEHOLDER_TEXTURE.needsUpdate = true
