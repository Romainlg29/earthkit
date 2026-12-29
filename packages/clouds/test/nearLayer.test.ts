import { describe, expect, it } from 'vitest'
import { Clouds } from '../src/index.js'
import {
  CUMULUS_LOWEST_TOP,
  HEAPED_CELL_SOFTNESS,
  HEAPED_CELL_TILE_KILOMETERS,
  HEAPED_EDGE_KILOMETERS,
  VOLUME_BASE_LIFT,
  VOLUME_CELL_VERTICALITY,
  heapedTopShare,
} from '../src/cloudNodes.js'
import { NEAR_LAYER_READS, nearLayerEdge, nearLayerRequiredStrength, nearLayerStepKilometers } from '../src/cloudNearLayer.js'
import { CloudVolumeReach } from '../src/cloudVolumeReach.js'
import { CLOUD_CELLS_SIZE, cellNoise, cloudNoiseSlices, equalizeVoxels } from '../src/noiseVoxels.js'

/** The cells' texture as the noise worker fills it, values 0 to 1. */
const cellValues = (): Float32Array => {
  const cells = new Uint8Array(CLOUD_CELLS_SIZE ** 3)

  for (const slice of cloudNoiseSlices(cells, CLOUD_CELLS_SIZE, cellNoise)) slice()

  equalizeVoxels(cells)

  return Float32Array.from(cells, value => value / 255)
}

describe('nearLayerEdge', () => {
  const cells = cellValues()
  /** The near layer's mean cover over the cells at `coverage`, their strength blurred by `blur` across a pixel. */
  const meanCover = (coverage: number, blur: number): number => {
    let sum = 0

    for (const cell of cells) sum += nearLayerEdge((cell - (1 - coverage)) / HEAPED_CELL_SOFTNESS, blur)

    return sum / cells.length
  }

  it("covers as much of the layer as the volume's cells, up close and blurred far away", () => {
    for (const coverage of [0.2, 0.38, 0.7]) {
      // Up close, the volume's flank: a little under the cells' share, as the volume's own soft rims.
      expect(meanCover(coverage, 0)).toBeGreaterThan(coverage - 0.06)
      expect(meanCover(coverage, 0)).toBeLessThanOrEqual(coverage)

      for (const blur of [0.1, 0.25, 0.5]) expect(Math.abs(meanCover(coverage, blur) - coverage)).toBeLessThan(0.06)
    }
  })

  it('is clear outside a cell and full in its core', () => {
    expect(nearLayerEdge(-0.01, 0)).toBe(0)
    expect(nearLayerEdge(0.5, 0)).toBe(1)
    expect(nearLayerEdge(0, 10)).toBeCloseTo(0.5, 2)
  })
})

/** The cells' value at a point of their tile, 0 to 1 a side, read as the GPU does: trilinear, repeating. */
const sampleCells = (cells: Float32Array, x: number, y: number, z: number): number => {
  const size = CLOUD_CELLS_SIZE
  const [fx, fy, fz] = [x * size - 0.5, y * size - 0.5, z * size - 0.5]
  const [x0, y0, z0] = [Math.floor(fx), Math.floor(fy), Math.floor(fz)]
  const wrap = (index: number): number => ((index % size) + size) % size
  let sum = 0

  for (let corner = 0; corner < 8; corner++) {
    const [dx, dy, dz] = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1]
    const weight = (dx ? fx - x0 : 1 - fx + x0) * (dy ? fy - y0 : 1 - fy + y0) * (dz ? fz - z0 : 1 - fz + z0)

    sum += weight * cells[wrap(z0 + dz) * size * size + wrap(y0 + dy) * size + wrap(x0 + dx)]!
  }

  return sum
}

/** Whether a fine march (50 m steps) over `chord` kilometres meets a cloud. */
const marchFinds = (at: (along: number) => number, chord: number): boolean => {
  const steps = Math.ceil(chord / 0.05)

  for (let step = 0; step <= steps; step++) if (at((step / steps) * chord) > 0.01) return true

  return false
}

const fieldCells = cellValues()
// A cumulus field's core, 1.5 km thick: the cells as `heapedDensity` stands them, without their billows.
const [thicknessKilometers, coverage, cloudTop] = [1.5, 0.38, heapedTopShare(1)]
const top = 0.85 * cloudTop
const clamp = (value: number): number => Math.min(Math.max(value, 0), 1)
const cellTopAt = (strength: number): number => top * (CUMULUS_LOWEST_TOP + (1 - CUMULUS_LOWEST_TOP) * clamp(strength) * (3 - clamp(strength)) * 0.5)
/** A cell's strength at a point, at a height as a share of the thickness. */
const strengthAt = (x: number, y: number, height: number): number => {
  const tile = (value: number): number => value / HEAPED_CELL_TILE_KILOMETERS + 0.37

  return (sampleCells(fieldCells, tile(x), tile(y), tile(-height * thicknessKilometers * VOLUME_CELL_VERTICALITY)) - (1 - coverage)) / HEAPED_CELL_SOFTNESS
}
/** How much cloud a point covers, as the volume stands its cells. */
const cloudAt = (x: number, y: number, height: number): number => {
  const strength = strengthAt(x, y, height)
  const cellBase = top * VOLUME_BASE_LIFT * (1 - clamp(strength))
  const edges = thicknessKilometers / HEAPED_EDGE_KILOMETERS

  return nearLayerEdge(strength, 0) * clamp((cellTopAt(strength) - height) * edges) * clamp((height - cellBase) * edges)
}

/** A straight ray through the layer: from a point at `height` (a share of the thickness), `slope` shares up per kilometre, for `chord` km. */
interface Ray {
  x: number
  y: number
  angle: number
  height: number
  slope: number
  chord: number
}

const rayAt = (startHeight: number, elevationDegrees: number, { x, y, angle }: Pick<Ray, 'x' | 'y' | 'angle'>): Ray => {
  const slope = Math.tan((elevationDegrees * Math.PI) / 180) / thicknessKilometers
  const exit = slope > 0 ? (1 - startHeight) / slope : slope < 0 ? -startHeight / slope : Infinity

  return { x, y, angle, height: startHeight, slope, chord: Math.min(exit, 100) }
}

/** The near layer's reads along a ray, as the shader steps them: whether one meets a cloud. */
const trace = ({ x, y, angle, height, slope, chord }: Ray): { found: boolean } => {
  const along = Math.sin(Math.atan(slope * thicknessKilometers))
  const reach = cellTopAt(coverage / HEAPED_CELL_SOFTNESS)
  const kilometersPerShare = 1 / Math.max(Math.abs(slope), 1e-9)
  const before = slope >= 0 ? top * VOLUME_BASE_LIFT - height : height - reach
  const last = Math.min(chord, Math.max(slope >= 0 ? reach - height : height, 0) * kilometersPerShare)
  let distance = Math.max(before, 0) * kilometersPerShare

  for (let read = 0; read < NEAR_LAYER_READS && distance < last; read++) {
    const readHeight = height + distance * slope
    const margin = strengthAt(x + Math.cos(angle) * distance, y + Math.sin(angle) * distance, readHeight) - nearLayerRequiredStrength(readHeight, top, 1)

    if (nearLayerEdge(margin, 0) > 0.01) return { found: true }

    const growth = (nearLayerRequiredStrength(readHeight + 1e-4, top, 1) - nearLayerRequiredStrength(readHeight, top, 1)) / 1e-4

    distance += nearLayerStepKilometers(margin, along, {
      distanceKilometers: distance,
      growthPerKilometer: growth / thicknessKilometers,
      reachKilometers: reach * thicknessKilometers,
    })
  }

  return { found: false }
}

const random = (seed: { value: number }): number => (seed.value = (seed.value * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648
/** Whether the march meets a cloud along the ray, up to `lengthKilometers`. */
const marches = (ray: Ray, lengthKilometers = ray.chord): boolean =>
  marchFinds(along => cloudAt(ray.x + Math.cos(ray.angle) * along, ray.y + Math.sin(ray.angle) * along, ray.height + along * ray.slope), lengthKilometers)

/**
 * The share of rays that meet a cloud before the far layer takes over, marched finely through the layer, and as the near layer reads them:
 * from `startHeight` (a share of the thickness: 0 from below, 1 from above) at `elevationDegrees`, at most 100 km.
 */
const cover = (startHeight: number, elevationDegrees: number): { marched: number; read: number } => {
  const seed = { value: 1 }
  let [marched, read] = [0, 0]
  const rays = 1000

  for (let index = 0; index < rays; index++) {
    const ray = rayAt(startHeight, elevationDegrees, { x: random(seed) * 120, y: random(seed) * 120, angle: random(seed) * Math.PI * 2 })
    const { found } = trace(ray)

    marched += marches(ray) ? 1 : 0
    read += found ? 1 : 0
  }

  return { marched: marched / rays, read: read / rays }
}

/** In one column of pixels, those the reads find clear with one they find cloudy within 4 pixels above and below. */
const holesIn = (found: boolean[]): number => {
  let holes = 0

  for (let row = 0; row < found.length; row++) {
    const near = (sign: number): boolean => [1, 2, 3, 4].some(offset => found[row + sign * offset] === true)

    if (found[row] !== true && near(1) && near(-1)) holes++
  }

  return holes
}

/**
 * Over views 20° tall and 17° wide, the pixels inside a cloud's outline that the reads find clear (`holesIn`): the stripes flat reads at
 * fixed heights leave across a tall cloud. Against the pixels the march finds cloudy.
 */
const stripes = (startHeight: number, elevationDegrees: number): { marched: number; holes: number } => {
  const seed = { value: 11 }
  let [marched, holes] = [0, 0]

  for (let view = 0; view < 6; view++) {
    const [x, y, azimuth] = [random(seed) * 120, random(seed) * 120, random(seed) * Math.PI * 2]

    for (let column = 0; column < 20; column++) {
      const found: boolean[] = []

      for (let row = 0; row < 90; row++) {
        const ray = rayAt(startHeight, elevationDegrees + (row / 90 - 0.5) * 20, { x, y, angle: azimuth + (column / 20 - 0.5) * 0.3 })

        found.push(trace(ray).found)
        marched += marches(ray) ? 1 : 0
      }

      holes += holesIn(found)
    }
  }

  return { marched, holes }
}

describe("the near layer's reads", () => {
  it('find most of the cover a march through the same cells finds, from below and from above', () => {
    // 99, 99 and 97 % from below; 93, 92 and 89 % from above.
    for (const [elevationDegrees, belowLeast, aboveLeast] of [
      [60, 0.95, 0.9],
      [30, 0.95, 0.88],
      [10, 0.9, 0.82],
    ] as const) {
      for (const startHeight of [0, 1]) {
        const { marched, read } = cover(startHeight, startHeight === 0 ? elevationDegrees : -elevationDegrees)

        expect(read / marched).toBeGreaterThan(startHeight === 0 ? belowLeast : aboveLeast)
        expect(read).toBeLessThanOrEqual(marched)
      }
    }
  })

  it('read near the camera on grazing rays and inside the layer, and leave the clouds past the last read to the far layer', { timeout: 30_000 }, () => {
    // Against a march over the whole chord (up to 100 km), where the far layer draws only past 70 % of the look (140 km): the clouds the
    // reads find within their 10 to 20 km. 94, 95, 88, 88, 94, 96 and 69 %; level near the heads, the clouds missed are 8 to 18 km out.
    for (const [startHeight, elevationDegrees, least] of [
      [0, 2, 0.88],
      [0, 5, 0.9],
      [1, -3, 0.83],
      [0.3, 0, 0.84],
      [0.3, 3, 0.89],
      [0.3, -3, 0.91],
      [0.6, 0, 0.64],
    ] as const) {
      const { marched, read } = cover(startHeight, elevationDegrees)

      expect(read / marched).toBeGreaterThan(least)
      expect(read).toBeLessThanOrEqual(marched)
    }
  })

  it('see a tall cloud as one shape, not a stack of flat ones', { timeout: 30_000 }, () => {
    for (const [startHeight, elevationDegrees] of [
      [0, 30],
      [0, 15],
      [1, -30],
      [1, -12],
      [0.3, 0],
      [0.6, -3],
    ] as const) {
      const { marched, holes } = stripes(startHeight, elevationDegrees)

      // Under 0.3 % but from above at 12°, 2.9 %, where the steps reach the heads far out and skip their thin parts.
      expect(holes / marched).toBeLessThan(0.035)
    }
  })
})

describe('nearLayerStepKilometers', () => {
  it('steps at least a share of the way already read, so level rays reach the clouds farther out', () => {
    const step = { growthPerKilometer: 0, reachKilometers: 1.5 }

    expect(nearLayerStepKilometers(-0.1, 0, { ...step, distanceKilometers: 0 })).toBeCloseTo(0.24, 5)
    expect(nearLayerStepKilometers(-0.1, 0, { ...step, distanceKilometers: 10 })).toBeCloseTo(1.5, 5)
    expect(nearLayerStepKilometers(-2, 0, { ...step, distanceKilometers: 10 })).toBeCloseTo(2.4, 5)
  })
})

describe('CloudVolumeReach', () => {
  const uniform = (): { value: number } => ({ value: 0 })

  it("keeps the volume's look while its reach fades to nothing, and never less than the reach", () => {
    const range = uniform()
    const look = uniform()
    const reach = new CloudVolumeReach(range as never, look as never)

    reach.follow(200, 0, 200)
    expect([range.value, look.value]).toEqual([200, 200])
    reach.follow(0, 200, 200)
    for (let frame = 0; frame < 600 && reach.advance(1 / 60) === 1; frame++) expect(look.value).toBe(200)

    expect([range.value, look.value]).toEqual([0, 200])
    // A layer that keeps no look (placed storms) follows the reach.
    reach.follow(50, 0, 0)
    expect(look.value).toBe(50)
  })
})

describe('Clouds.drawsNearLayer', () => {
  it("builds the near layer only for 'auto', which may give the volume up", () => {
    const drawsNearLayer = (clouds: Clouds): boolean => (clouds as unknown as { shading: { drawsNearLayer: boolean } }).shading.drawsNearLayer

    expect(drawsNearLayer(new Clouds())).toBe(true)
    expect(drawsNearLayer(new Clouds({ quality: 'ultra' }))).toBe(false)
  })
})
