import { describe, expect, it } from 'vitest'
import {
  CUMULUS_LOWEST_TOP,
  HEAPED_CELL_SOFTNESS,
  HEAPED_CELL_TILE_KILOMETERS,
  HEAPED_EDGE_KILOMETERS,
  VOLUME_BASE_LIFT,
  VOLUME_CELL_VERTICALITY,
  heapedTopShare,
} from '../src/cloudNodes.js'
import { NEAR_LAYER_ABOVE_HEIGHTS, NEAR_LAYER_BELOW_HEIGHTS, NEAR_LAYER_READS, nearLayerEdge } from '../src/cloudNearLayer.js'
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

describe("the near layer's reads", () => {
  const cells = cellValues()
  // A cumulus field's core, 1.5 km thick: the cells as `heapedDensity` stands them, without their billows.
  const [thicknessKilometers, coverage, cloudTop] = [1.5, 0.38, heapedTopShare(1)]
  const top = 0.85 * cloudTop
  const clamp = (value: number): number => Math.min(Math.max(value, 0), 1)
  /** How much cloud a point covers, at a height as a share of the thickness. */
  const cloudAt = (x: number, y: number, height: number): number => {
    const tile = (value: number): number => value / HEAPED_CELL_TILE_KILOMETERS + 0.37
    const strength =
      (sampleCells(cells, tile(x), tile(y), tile(-height * thicknessKilometers * VOLUME_CELL_VERTICALITY)) - (1 - coverage)) / HEAPED_CELL_SOFTNESS
    const inside = clamp(strength)
    const cellTop = top * (CUMULUS_LOWEST_TOP + (1 - CUMULUS_LOWEST_TOP) * inside * (3 - inside) * 0.5)
    const cellBase = top * VOLUME_BASE_LIFT * (1 - inside)
    const edges = thicknessKilometers / HEAPED_EDGE_KILOMETERS

    return nearLayerEdge(strength, 0) * clamp((cellTop - height) * edges) * clamp((height - cellBase) * edges)
  }
  /** The share of rays at `elevationDegrees` that meet a cloud, marched finely and read as the near layer reads them. */
  const cover = (elevationDegrees: number, fromAbove: boolean): { marched: number; read: number } => {
    const run = thicknessKilometers / Math.tan((elevationDegrees * Math.PI) / 180)
    const heights = fromAbove ? NEAR_LAYER_ABOVE_HEIGHTS : NEAR_LAYER_BELOW_HEIGHTS
    let [marched, read, seed] = [0, 0, 1]
    const random = (): number => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648
    const rays = 3000

    for (let ray = 0; ray < rays; ray++) {
      const [x, y, angle] = [random() * 120, random() * 120, random() * Math.PI * 2]
      const at = (height: number): number => {
        const along = (fromAbove ? 1 - height : height) * run

        return cloudAt(x + Math.cos(angle) * along, y + Math.sin(angle) * along, height)
      }
      let met = false

      for (let step = 0; step <= 200 && !met; step++) met = at(step / 200) > 0.01

      let found = false

      for (let index = 0; index < NEAR_LAYER_READS && !found; index++) found = at((heights.first + heights.step * index) * cloudTop) > 0.01

      marched += met ? 1 : 0
      read += found ? 1 : 0
    }

    return { marched: marched / rays, read: read / rays }
  }

  it('find most of the cover a march through the same cells finds, from below and from above', () => {
    for (const [elevationDegrees, least] of [
      [60, 0.85],
      [30, 0.8],
      [10, 0.7],
    ] as const) {
      for (const fromAbove of [false, true]) {
        const { marched, read } = cover(elevationDegrees, fromAbove)

        expect(read / marched).toBeGreaterThan(least)
        expect(read).toBeLessThanOrEqual(marched)
      }
    }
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
