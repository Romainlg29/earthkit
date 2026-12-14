import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three'

/** The foam's bubbly cells across one tile of the foam texture. */
export const FOAM_TEXTURE_CELLS = 16
/** The foam texture's texels a side. */
export const FOAM_TEXTURE_SIZE = 256
/** Lattice cells across a tile for the swirl's first octave: it warps the cells, about 5 cells a feature. */
const SWIRL_PERIOD = 3

/**
 * The foam's pattern as a tiling texture, built once on the CPU so that a fragment reads it in one lookup instead of
 * evaluating cellular and fractal noise (which cost most of the sea's frame on a CPU renderer). Per texel:
 *
 * red, the density at which foam covers the texel (low between the bubbles, so thinning foam clears into a web, then
 * wisps); green, smooth noise around 0.5 for the wind's streaks. `FOAM_TEXTURE_CELLS` cells across a seamless tile.
 * @example
 * import { createFoamTexture } from '@earthkit/water/nodes'
 *
 * // Build once and share: the pattern costs about a tenth of a second on the CPU.
 * const foamTexture = createFoamTexture()
 */
export const createFoamTexture = (size = FOAM_TEXTURE_SIZE): DataTexture => {
  const texture = new DataTexture(createFoamTextureData(size), size, size, RGBAFormat, UnsignedByteType)

  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  texture.name = 'WaveFoamPattern'

  return texture
}

const foamTextureData = new Map<number, Uint8Array>()

/**
 * Internal. The foam texture's texels (RGBA, 8 bits), worked out once per size and shared: about a tenth of a second's work.
 * @example
 * // no-check
 * // const texels = createFoamTextureData(256) // RGBA bytes, shared per size
 */
export const createFoamTextureData = (size = FOAM_TEXTURE_SIZE): Uint8Array => {
  const cached = foamTextureData.get(size)

  if (cached !== undefined) return cached

  const data = new Uint8Array(size * size * 4)
  const points = cellPoints(FOAM_TEXTURE_CELLS, 1)

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const textureX = column / size
      const textureY = row / size
      const swirl = fractalNoise(textureX, textureY, SWIRL_NOISE)
      // The cells, warped by the swirl (in cells), as the procedural foam was.
      const cells = worley(textureX * FOAM_TEXTURE_CELLS + swirl * 1.5, textureY * FOAM_TEXTURE_CELLS + swirl * 1.5, FOAM_TEXTURE_CELLS, points)
      const pattern = (1 - cells) * 0.75 + swirl * 0.2 + 0.1
      const streak = fractalNoise(textureX, textureY, STREAK_NOISE)
      const offset = (row * size + column) * 4

      data[offset] = toByte(pattern)
      data[offset + 1] = toByte(streak * 0.5 + 0.5)
      data[offset + 2] = 0
      data[offset + 3] = 255
    }
  }

  foamTextureData.set(size, data)

  return data
}

const toByte = (value: number): number => {
  return Math.round(Math.min(Math.max(value, 0), 1) * 255)
}

/** A seeded random number from 0 to 1 for integer coordinates (a hash, so the texture is the same everywhere). */
const hash = (x: number, y: number, seed: number): number => {
  let mixed = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2147483647)

  mixed = Math.imul(mixed ^ (mixed >>> 13), 1274126177)
  mixed ^= mixed >>> 16

  return (mixed >>> 0) / 4294967296
}

/** One feature point per cell of a `cells`-wide grid, within the cell. */
const cellPoints = (cells: number, seed: number): Float32Array => {
  const points = new Float32Array(cells * cells * 2)

  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      points[(y * cells + x) * 2] = x + hash(x, y, seed)
      points[(y * cells + x) * 2 + 1] = y + hash(x, y, seed + 1)
    }
  }

  return points
}

/** The distance to the nearest feature point, in cells, 0 to about 1, wrapping over `cells`. */
const worley = (x: number, y: number, cells: number, points: Float32Array): number => {
  const cellX = Math.floor(x)
  const cellY = Math.floor(y)
  let nearest = Infinity

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const neighbourX = cellX + dx
      const neighbourY = cellY + dy
      const wrappedX = ((neighbourX % cells) + cells) % cells
      const wrappedY = ((neighbourY % cells) + cells) % cells
      const index = (wrappedY * cells + wrappedX) * 2
      const pointX = points[index]! + (neighbourX - wrappedX)
      const pointY = points[index + 1]! + (neighbourY - wrappedY)

      nearest = Math.min(nearest, Math.hypot(pointX - x, pointY - y))
    }
  }

  return Math.min(nearest, 1)
}

/** Gradient noise on a lattice `period` cells across the tile, wrapping, about -1 to 1. */
const gradientNoise = (textureX: number, textureY: number, period: number, seed: number): number => {
  const x = textureX * period
  const y = textureY * period
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const corner = (cx: number, cy: number): number => {
    const wx = ((cx % period) + period) % period
    const wy = ((cy % period) + period) % period
    const angle = hash(wx, wy, seed) * 2 * Math.PI

    return Math.cos(angle) * (x - cx) + Math.sin(angle) * (y - cy)
  }
  const fade = (parameter: number): number => parameter * parameter * parameter * (parameter * (parameter * 6 - 15) + 10)
  const sx = fade(fx)
  const sy = fade(fy)
  const bottom = corner(x0, y0) + (corner(x0 + 1, y0) - corner(x0, y0)) * sx
  const top = corner(x0, y0 + 1) + (corner(x0 + 1, y0 + 1) - corner(x0, y0 + 1)) * sx

  return (bottom + (top - bottom) * sy) * Math.SQRT2
}

/** A fractal noise's lattice: `period` cells across the tile for its first octave, its octave count and its seed. */
interface FractalNoiseLayers {
  period: number
  octaves: number
  seed: number
}

/** The swirl that warps the cells. */
const SWIRL_NOISE: FractalNoiseLayers = { period: SWIRL_PERIOD, octaves: 3, seed: 7 }
/** The streaks the wind blows the foam into. */
const STREAK_NOISE: FractalNoiseLayers = { period: 2, octaves: 2, seed: 13 }

/** `octaves` of gradient noise, each twice the frequency and half the amplitude of the last, about -1 to 1. */
const fractalNoise = (textureX: number, textureY: number, { period, octaves, seed }: FractalNoiseLayers): number => {
  let sum = 0
  let amplitude = 1
  let total = 0

  for (let octave = 0; octave < octaves; octave++) {
    sum += gradientNoise(textureX, textureY, period * 2 ** octave, seed + octave) * amplitude
    total += amplitude
    amplitude /= 2
  }

  return sum / total
}
