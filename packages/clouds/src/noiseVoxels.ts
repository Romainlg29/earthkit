// The volumetric noise's texels, on the CPU: no three.js here, so the noise worker loads only this.

/** Internal: the shape noise's width, height and depth in texels. */
export const CLOUD_SHAPE_NOISE_SIZE = 64
/** Internal: the detail noise's width, height and depth in texels. */
export const CLOUD_DETAIL_NOISE_SIZE = 32

/** Internal: the cloud cells' width, height and depth in texels. */
export const CLOUD_CELLS_SIZE = 64

/** A noise texture's texels, `size`³ bytes, x fastest, then y, then z. */
export type CloudNoiseVoxels = Uint8Array<ArrayBuffer>

/** The three noise textures' texels. */
export interface CloudNoiseTexels {
  shape: CloudNoiseVoxels
  detail: CloudNoiseVoxels
  cells: CloudNoiseVoxels
}

/** What the noise worker answers: the textures' texels, or why it failed. */
export type CloudNoiseResponse = CloudNoiseTexels | { error: string }

/**
 * Internal: fills the noise textures' texels, stretched: about a second of work on a desktop CPU.
 *
 * @example
 * // no-check
 * // Usage sketch, as the noise worker does: fillCloudNoise({ shape: new Uint8Array(64 ** 3), detail: new Uint8Array(32 ** 3), cells: new Uint8Array(64 ** 3) })
 */
export const fillCloudNoise = ({ shape, detail, cells }: CloudNoiseTexels): void => {
  for (const slice of cloudNoiseSlices(shape, CLOUD_SHAPE_NOISE_SIZE, shapeNoise)) slice()

  for (const slice of cloudNoiseSlices(detail, CLOUD_DETAIL_NOISE_SIZE, detailNoise)) slice()

  for (const slice of cloudNoiseSlices(cells, CLOUD_CELLS_SIZE, cellNoise)) slice()

  stretchVoxels(shape)
  stretchVoxels(detail)
  equalizeVoxels(cells)
}

/**
 * Internal: one function per z slice of `voxels`, each filling it from `noise` over the unit cube, so the caller can
 * spread the work over time.
 *
 * @example
 * // no-check
 * // Usage sketch: for (const slice of cloudNoiseSlices(voxels, 32, detailNoise)) slice()
 */
export const cloudNoiseSlices = (voxels: CloudNoiseVoxels, size: number, noise: (x: number, y: number, z: number) => number): (() => void)[] => {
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
 * in a narrow band, which the shader's thresholds would otherwise have to be tuned to. Internal.
 *
 * @example
 * // no-check
 * // Usage sketch: stretchVoxels(shapeVoxels)
 */
export const stretchVoxels = (voxels: CloudNoiseVoxels): void => {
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
 * `stretchVoxels`. Internal.
 *
 * @example
 * // no-check
 * // Usage sketch: const value = shapeNoise(0.25, 0.5, 0.75)
 */
export const shapeNoise = (x: number, y: number, z: number): number => {
  const perlin = (periodicPerlin(x, y, z, 4) * 1 + periodicPerlin(x, y, z, 8) * 0.5 + periodicPerlin(x, y, z, 16) * 0.25) / 1.75
  const worley4 = periodicWorley(x, y, z, 4)
  const worley8 = periodicWorley(x, y, z, 8)
  const worley16 = periodicWorley(x, y, z, 16)
  const worley32 = periodicWorley(x, y, z, 32)
  const billows = worley4 * 0.625 + worley8 * 0.25 + worley16 * 0.125
  const carving = worley8 * 0.625 + worley16 * 0.25 + worley32 * 0.125
  const perlinWorley = lerp(billows, 1, saturate(perlin * 0.5 + 0.5))

  return inverseLerp(carving - 1, 1, perlinWorley)
}

/**
 * Internal: the detail noise at a point of the unit cube, 0 to 1: Worley noise 4, 8 and 16 cells across.
 *
 * @example
 * // no-check
 * // Usage sketch: const value = detailNoise(0.25, 0.5, 0.75)
 */
export const detailNoise = (x: number, y: number, z: number): number => {
  return worleyOctaves(x, y, z, 4)
}

/**
 * Internal: the clouds' cells at a point of the unit cube, 0 to 1: how deep in its nearest blob the point is, 0 between them
 * and up to 1 at a blob's middle. Blobs of two sizes, each of its own radius, bent out of round. The layer cuts through
 * them, so each cut is a cloud standing alone, whose size follows from where it is cut.
 *
 * @example
 * // no-check
 * // Usage sketch: const value = cellNoise(0.25, 0.5, 0.75)
 */
export const cellNoise = (x: number, y: number, z: number): number => {
  largeBlobs ??= createBlobs(4)
  smallBlobs ??= createBlobs(8)
  const bentX = x + periodicPerlin(x, y, z, 8) * CELL_BEND
  const bentY = y + periodicPerlin(y, z, x, 8) * CELL_BEND
  const bentZ = z + periodicPerlin(z, x, y, 8) * CELL_BEND

  return Math.max(periodicBlobs(bentX, bentY, bentZ, largeBlobs), periodicBlobs(bentX, bentY, bentZ, smallBlobs)) * 4
}

let largeBlobs: Blobs | undefined
let smallBlobs: Blobs | undefined

/** How far the cells' outlines are bent, in tiles. */
const CELL_BEND = 0.05

/**
 * Internal: spreads the texels' values evenly over 0 to 255, keeping their order: a threshold at a value then leaves that
 * share of the texels under it, so a cover is met.
 *
 * @example
 * // no-check
 * // Usage sketch: equalizeVoxels(cellVoxels)
 */
export const equalizeVoxels = (voxels: CloudNoiseVoxels): void => {
  const histogram = new Uint32Array(256)

  for (const value of voxels) histogram[value]!++

  const spread = new Uint8Array(256)
  let under = 0

  for (let value = 0; value < 256; value++) {
    spread[value] = Math.round(((under + histogram[value]! / 2) / voxels.length) * 255)
    under += histogram[value]!
  }

  for (let index = 0; index < voxels.length; index++) voxels[index] = spread[voxels[index]!]!
}

/** Three octaves of inverted Worley noise (1 at the cells' feature points), from `cells` across by doubles. */
const worleyOctaves = (x: number, y: number, z: number, cells: number): number => {
  return periodicWorley(x, y, z, cells) * 0.625 + periodicWorley(x, y, z, cells * 2) * 0.25 + periodicWorley(x, y, z, cells * 4) * 0.125
}

/**
 * Internal: inverted Worley noise over the unit cube, `cells` cells across, repeating at its sides: 1 at a feature point,
 * 0 a cell away.
 *
 * @example
 * // no-check
 * // Usage sketch: const value = periodicWorley(0.25, 0.5, 0.75, 8)
 */
export const periodicWorley = (x: number, y: number, z: number, cells: number): number => {
  const px = x * cells
  const py = y * cells
  const pz = z * cells
  const cx = Math.floor(px)
  const cy = Math.floor(py)
  const cz = Math.floor(pz)
  const seedX = latticeSeed(cells, 0)
  const seedY = latticeSeed(cells, 1)
  const seedZ = latticeSeed(cells, 2)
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
        const fx = ix + hash(wx, wy, wz, seedX) - px
        const fy = iy + hash(wx, wy, wz, seedY) - py
        const fz = iz + hash(wx, wy, wz, seedZ) - pz
        const distance = fx * fx + fy * fy + fz * fz

        if (distance < nearest) nearest = distance
      }
    }
  }

  return saturate(1 - Math.sqrt(nearest))
}

/** Spheres of radii of their own, one in each of `cells` cells across the unit cube, repeating at its sides: how deep inside the nearest, in tiles, 0 outside. */
const periodicBlobs = (x: number, y: number, z: number, { cells, spheres }: Blobs): number => {
  const cx = Math.floor(x * cells)
  const cy = Math.floor(y * cells)
  const cz = Math.floor(z * cells)
  let deepest = 0

  for (let iz = cz - 1; iz <= cz + 1; iz++) {
    for (let iy = cy - 1; iy <= cy + 1; iy++) {
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        const sphere = 4 * (modulo(ix, cells) + cells * (modulo(iy, cells) + cells * modulo(iz, cells)))
        const fx = ix + spheres[sphere]! - x * cells
        const fy = iy + spheres[sphere + 1]! - y * cells
        const fz = iz + spheres[sphere + 2]! - z * cells
        const radius = spheres[sphere + 3]!
        const squared = fx * fx + fy * fy + fz * fz

        if (squared < radius * radius) deepest = Math.max(deepest, (radius - Math.sqrt(squared)) / cells)
      }
    }
  }

  return deepest
}

interface Blobs {
  cells: number
  /** Each cell's sphere: where in the cell, 0 to 1 along each axis, and its radius, in cells. Worked out once: hashed per texel, they took most of the time. */
  spheres: Float64Array
}

const createBlobs = (cells: number): Blobs => {
  const spheres = new Float64Array(4 * cells ** 3)

  for (let index = 0; index < cells ** 3; index++) {
    const ix = index % cells
    const iy = Math.floor(index / cells) % cells
    const iz = Math.floor(index / cells ** 2)

    for (let axis = 0; axis < 3; axis++) spheres[4 * index + axis] = hash(ix, iy, iz, latticeSeed(cells, 4 + axis))

    spheres[4 * index + 3] = lerp(SMALLEST_BLOB_RADIUS, LARGEST_BLOB_RADIUS, hash(ix, iy, iz, latticeSeed(cells, 7)))
  }

  return { cells, spheres }
}

/** The blobs' radii, in cells: under one, so that a point's own cell and those around it hold all that reach it. */
const SMALLEST_BLOB_RADIUS = 0.35
const LARGEST_BLOB_RADIUS = 0.95

/**
 * Internal: Perlin gradient noise over the unit cube, `period` lattice cells across, repeating at its sides: about -1 to 1.
 *
 * @example
 * // no-check
 * // Usage sketch: const value = periodicPerlin(0.25, 0.5, 0.75, 4)
 */
export const periodicPerlin = (x: number, y: number, z: number, period: number): number => {
  const px = x * period
  const py = y * period
  const pz = z * period
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const z0 = Math.floor(pz)
  const tx = px - x0
  const ty = py - y0
  const tz = pz - z0
  const gradientSeed = latticeSeed(period, 3)
  const corner = (dx: number, dy: number, dz: number): number => {
    const ix = modulo(x0 + dx, period)
    const iy = modulo(y0 + dy, period)
    const iz = modulo(z0 + dz, period)
    // A gradient towards one of the cube's twelve edges, as Perlin's improved noise picks them.
    const gradient = Math.floor(hash(ix, iy, iz, gradientSeed) * 12)
    const offsetX = tx - dx
    const offsetY = ty - dy
    const offsetZ = tz - dz
    const [gx, gy, gz] = GRADIENTS[gradient]!

    return gx * offsetX + gy * offsetY + gz * offsetZ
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
  [1, 1, 0],
  [-1, 1, 0],
  [1, -1, 0],
  [-1, -1, 0],
  [1, 0, 1],
  [-1, 0, 1],
  [1, 0, -1],
  [-1, 0, -1],
  [0, 1, 1],
  [0, -1, 1],
  [0, 1, -1],
  [0, -1, -1],
]

/** The part of `hash` a lattice size and a channel give, the same for every cell. */
const latticeSeed = (size: number, channel: number): number => {
  return Math.imul(size, 0x165667b1) ^ Math.imul(channel + 1, 0x27d4eb2d)
}

/** A deterministic value in [0, 1) for a lattice cell and a `latticeSeed`. */
const hash = (x: number, y: number, z: number, seed: number): number => {
  let mixed = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ seed

  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d)
  mixed = Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39)
  mixed ^= mixed >>> 15

  return (mixed >>> 0) / 4294967296
}

/** An integer wrapped to 0 up to `period`, on 32-bit integers: once a remainder is -0, V8 divides floats, four times slower. */
const modulo = (value: number, period: number): number => {
  const remainder = ((value | 0) % (period | 0)) | 0

  return remainder < 0 ? (remainder + period) | 0 : remainder
}

const fade = (parameter: number): number => {
  return parameter * parameter * parameter * (parameter * (parameter * 6 - 15) + 10)
}

const lerp = (from: number, to: number, parameter: number): number => {
  return from + (to - from) * parameter
}

const saturate = (value: number): number => {
  return Math.min(Math.max(value, 0), 1)
}

/** Where `value` lies from `low` (0) to `high` (1), unclamped. */
const inverseLerp = (low: number, high: number, value: number): number => {
  return (value - low) / (high - low)
}
