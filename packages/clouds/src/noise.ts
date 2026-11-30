import { Data3DTexture, LinearFilter, RedFormat, RepeatWrapping, UnsignedByteType } from 'three'

/**
 * Tileable 3D noise for the volumetric clouds (`quality: 'ultra'`), generated once per page on the CPU: the library
 * ships no texture and fetches none.
 *
 * - The shape noise (`CLOUD_SHAPE_NOISE_SIZE`³ texels): Perlin-Worley, billowy Perlin noise whose low values are carved
 *   by cells of Worley noise, so the clouds' lumps are rounded cauliflower heads rather than smooth blobs.
 * - The detail noise (`CLOUD_DETAIL_NOISE_SIZE`³ texels): Worley noise in three octaves, which erodes the clouds' edges
 *   into wisps.
 *
 * Both repeat seamlessly along each axis, so the shader tiles them over the globe at any scale.
 */
export const CLOUD_SHAPE_NOISE_SIZE = 64
export const CLOUD_DETAIL_NOISE_SIZE = 32

/** The noise textures, one channel each, empty until `generateCloudNoise` fills them. */
export interface CloudNoiseTextures {
  shape: Data3DTexture
  detail: Data3DTexture
}

/** A noise texture's texels, `size`³ bytes, x fastest, then y, then z. */
export type CloudNoiseVoxels = Uint8Array<ArrayBuffer>

let shared: CloudNoiseTextures | null = null
let generating: Promise<CloudNoiseTextures> | null = null

/** The page's noise textures, created empty on first use; shared by every `Clouds` (half a megabyte in all). */
export function cloudNoiseTextures(): CloudNoiseTextures {
  shared ??= { shape: createNoiseTexture(CLOUD_SHAPE_NOISE_SIZE), detail: createNoiseTexture(CLOUD_DETAIL_NOISE_SIZE) }
  return shared
}

/**
 * Fills the page's noise textures, once: resolves when they are ready, generating them in slices of about
 * `budgetMilliseconds` between which the page keeps running (under a second of work in all on a desktop).
 */
export function generateCloudNoise(budgetMilliseconds = 6): Promise<CloudNoiseTextures> {
  generating ??= (async () => {
    const textures = cloudNoiseTextures()
    const slices = [
      ...cloudNoiseSlices(textures.shape.image.data as CloudNoiseVoxels, CLOUD_SHAPE_NOISE_SIZE, shapeNoise),
      ...cloudNoiseSlices(textures.detail.image.data as CloudNoiseVoxels, CLOUD_DETAIL_NOISE_SIZE, detailNoise),
    ]
    let start = performance.now()
    for (const slice of slices) {
      slice()
      if (performance.now() - start > budgetMilliseconds) {
        await new Promise(resolve => setTimeout(resolve, 0))
        start = performance.now()
      }
    }
    stretchVoxels(textures.shape.image.data as CloudNoiseVoxels)
    stretchVoxels(textures.detail.image.data as CloudNoiseVoxels)
    textures.shape.needsUpdate = true
    textures.detail.needsUpdate = true
    return textures
  })()
  // A failed generation is tried again by the next Clouds installed.
  generating.catch(() => {
    generating = null
  })
  return generating
}

function createNoiseTexture(size: number): Data3DTexture {
  const texture = new Data3DTexture(new Uint8Array(size * size * size), size, size, size)
  texture.format = RedFormat
  texture.type = UnsignedByteType
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.wrapR = RepeatWrapping
  texture.unpackAlignment = 1
  texture.needsUpdate = true
  return texture
}

/** One function per z slice of `voxels`, each filling it from `noise` over the unit cube. */
export function cloudNoiseSlices(voxels: CloudNoiseVoxels, size: number, noise: (x: number, y: number, z: number) => number): (() => void)[] {
  const slices: (() => void)[] = []
  for (let z = 0; z < size; z++) {
    slices.push(() => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const value = noise((x + 0.5) / size, (y + 0.5) / size, (z + 0.5) / size)
          voxels[x + size * (y + size * z)] = Math.round(Math.min(Math.max(value, 0), 1) * 255)
        }
      }
    })
  }
  return slices
}

/**
 * Stretches the texels' values so that the darkest and the brightest percent span 0 to 255: the noises bunch up
 * in a narrow band, which the shader's thresholds would otherwise have to be tuned to.
 */
export function stretchVoxels(voxels: CloudNoiseVoxels): void {
  const histogram = new Uint32Array(256)
  for (const value of voxels) histogram[value]!++
  const percentile = (share: number): number => {
    let count = 0
    for (let value = 0; value < 256; value++) {
      count += histogram[value]!
      if (count >= voxels.length * share) return value
    }
    return 255
  }
  const low = percentile(0.01)
  const high = Math.max(percentile(0.99), low + 1)
  for (let index = 0; index < voxels.length; index++) voxels[index] = Math.round(saturate((voxels[index]! - low) / (high - low)) * 255)
}

/**
 * The shape noise at a point of the unit cube, 0 to 1: three octaves of Perlin noise (4, 8 and 16 cells across),
 * lifted by Worley noise of the same scale into billows, then carved by finer Worley octaves; about 0.7 to 0.95 before
 * `stretchVoxels`.
 */
export function shapeNoise(x: number, y: number, z: number): number {
  const perlin = (periodicPerlin(x, y, z, 4) * 1 + periodicPerlin(x, y, z, 8) * 0.5 + periodicPerlin(x, y, z, 16) * 0.25) / 1.75
  const worley4 = periodicWorley(x, y, z, 4)
  const worley8 = periodicWorley(x, y, z, 8)
  const worley16 = periodicWorley(x, y, z, 16)
  const worley32 = periodicWorley(x, y, z, 32)
  const billows = worley4 * 0.625 + worley8 * 0.25 + worley16 * 0.125
  const carving = worley8 * 0.625 + worley16 * 0.25 + worley32 * 0.125
  const perlinWorley = remap(saturate(perlin * 0.5 + 0.5), 0, 1, billows, 1)
  return remap(perlinWorley, carving - 1, 1, 0, 1)
}

/** The detail noise at a point of the unit cube, 0 to 1: Worley noise 4, 8 and 16 cells across. */
export function detailNoise(x: number, y: number, z: number): number {
  return worleyOctaves(x, y, z, 4)
}

/** Three octaves of inverted Worley noise (1 at the cells' feature points), from `cells` across by doubles. */
export function worleyOctaves(x: number, y: number, z: number, cells: number): number {
  return periodicWorley(x, y, z, cells) * 0.625 + periodicWorley(x, y, z, cells * 2) * 0.25 + periodicWorley(x, y, z, cells * 4) * 0.125
}

/** Inverted Worley noise over the unit cube, `cells` cells across, repeating at its sides: 1 at a feature point, 0 a cell away. */
export function periodicWorley(x: number, y: number, z: number, cells: number): number {
  const px = x * cells
  const py = y * cells
  const pz = z * cells
  const cx = Math.floor(px)
  const cy = Math.floor(py)
  const cz = Math.floor(pz)
  let nearest = Infinity
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx
        const iy = cy + dy
        const iz = cz + dz
        // The feature point of the cell, from its index wrapped to the cube, so the noise repeats.
        const wx = modulo(ix, cells)
        const wy = modulo(iy, cells)
        const wz = modulo(iz, cells)
        const fx = ix + hash(wx, wy, wz, cells, 0) - px
        const fy = iy + hash(wx, wy, wz, cells, 1) - py
        const fz = iz + hash(wx, wy, wz, cells, 2) - pz
        const distance = fx * fx + fy * fy + fz * fz
        if (distance < nearest) nearest = distance
      }
    }
  }
  return saturate(1 - Math.sqrt(nearest))
}

/** Perlin gradient noise over the unit cube, `period` lattice cells across, repeating at its sides: about -1 to 1. */
export function periodicPerlin(x: number, y: number, z: number, period: number): number {
  const px = x * period
  const py = y * period
  const pz = z * period
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const z0 = Math.floor(pz)
  const tx = px - x0
  const ty = py - y0
  const tz = pz - z0
  const corner = (dx: number, dy: number, dz: number): number => {
    const ix = modulo(x0 + dx, period)
    const iy = modulo(y0 + dy, period)
    const iz = modulo(z0 + dz, period)
    // A gradient towards one of the cube's twelve edges, as Perlin's improved noise picks them.
    const gradient = Math.floor(hash(ix, iy, iz, period, 3) * 12)
    const u = tx - dx
    const v = ty - dy
    const w = tz - dz
    const [gx, gy, gz] = GRADIENTS[gradient]!
    return gx * u + gy * v + gz * w
  }
  const sx = fade(tx)
  const sy = fade(ty)
  const sz = fade(tz)
  const x00 = lerp(corner(0, 0, 0), corner(1, 0, 0), sx)
  const x10 = lerp(corner(0, 1, 0), corner(1, 1, 0), sx)
  const x01 = lerp(corner(0, 0, 1), corner(1, 0, 1), sx)
  const x11 = lerp(corner(0, 1, 1), corner(1, 1, 1), sx)
  return lerp(lerp(x00, x10, sy), lerp(x01, x11, sy), sz)
}

const GRADIENTS: readonly (readonly [number, number, number])[] = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
]

/** A deterministic value in [0, 1) for a lattice cell, a lattice size and a channel. */
function hash(x: number, y: number, z: number, size: number, channel: number): number {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(size, 0x165667b1) ^ Math.imul(channel + 1, 0x27d4eb2d)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

function modulo(value: number, period: number): number {
  return ((value % period) + period) % period
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function saturate(value: number): number {
  return Math.min(Math.max(value, 0), 1)
}

/** Maps `value` from [low, high] to [newLow, newHigh], unclamped. */
function remap(value: number, low: number, high: number, newLow: number, newHigh: number): number {
  return newLow + ((value - low) / (high - low)) * (newHigh - newLow)
}
