import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three'

/** Texels along the ripples' texture, which tiles. */
export const RIPPLE_TEXTURE_SIZE = 128
/** The steepest slope a byte holds. */
export const RIPPLE_MAXIMUM_SLOPE = 4
/** The steepness the ripples are brought to, root mean square, before `rippleStrength`. */
const RIPPLE_SLOPE = 1
const WAVES = 26

/** A repeatable random number, 0 to 1. */
const randomAt = (index: number): number => {
  const value = Math.sin(index * 127.1 + 311.7) * 43758.5453

  return value - Math.floor(value)
}

/**
 * Tileable ripples: the slopes of many small waves from every side (red east, green north) and their height (blue). Whole
 * wave counts across the texture make it repeat without a seam.
 *
 * @internal
 */
export const createRippleTexture = (): DataTexture => {
  const size = RIPPLE_TEXTURE_SIZE
  const values = new Float32Array(size * size * 3)
  let squares = 0

  for (let wave = 0; wave < WAVES; wave++) {
    const angle = randomAt(wave) * Math.PI * 2
    const count = 3 + randomAt(wave + 100) ** 1.5 * 15
    const across = Math.round(Math.cos(angle) * count)
    const along = Math.round(Math.sin(angle) * count)
    const steepness = 1 / Math.hypot(across, along, 1) ** 0.35

    addWave(values, { across, along, steepness, phase: randomAt(wave + 200) * Math.PI * 2 })
  }

  for (let index = 0; index < values.length; index += 3) squares += values[index]! ** 2 + values[index + 1]! ** 2

  const scale = RIPPLE_SLOPE / Math.sqrt(squares / (size * size))
  const data = new Uint8Array(size * size * 4)

  for (let index = 0; index < size * size; index++) {
    data[index * 4] = toByte((values[index * 3]! * scale) / RIPPLE_MAXIMUM_SLOPE)
    data[index * 4 + 1] = toByte((values[index * 3 + 1]! * scale) / RIPPLE_MAXIMUM_SLOPE)
    data[index * 4 + 2] = toByte(values[index * 3 + 2]! / 6)
    data[index * 4 + 3] = 255
  }

  const map = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)

  map.name = 'InlandWaterRipples'
  map.wrapS = RepeatWrapping
  map.wrapT = RepeatWrapping
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.generateMipmaps = true
  map.anisotropy = 4
  map.needsUpdate = true

  return map
}

const toByte = (value: number): number => Math.round(Math.min(Math.max(value * 0.5 + 0.5, 0), 1) * 255)

/** One of the waves: its whole counts across and along the texture. */
interface RippleWave {
  across: number
  along: number
  steepness: number
  phase: number
}

const addWave = (values: Float32Array, { across, along, steepness, phase }: RippleWave): void => {
  const length = Math.hypot(across, along) || 1
  const step = (Math.PI * 2) / RIPPLE_TEXTURE_SIZE

  for (let row = 0; row < RIPPLE_TEXTURE_SIZE; row++) {
    for (let column = 0; column < RIPPLE_TEXTURE_SIZE; column++) {
      const at = (row * RIPPLE_TEXTURE_SIZE + column) * 3
      const turn = (column * across + row * along) * step + phase
      const slope = -Math.sin(turn) * steepness

      values[at]! += (slope * across) / length
      values[at + 1]! += (slope * along) / length
      values[at + 2]! += Math.cos(turn) * steepness
    }
  }
}
