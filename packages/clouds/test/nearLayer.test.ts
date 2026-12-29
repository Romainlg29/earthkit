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
import {
  NEAR_LAYER_ABOVE_HEIGHTS,
  NEAR_LAYER_BELOW_HEIGHTS,
  NEAR_LAYER_INSIDE_SHARES,
  NEAR_LAYER_READS,
  nearLayerEdge,
  nearLayerReadOffset,
  nearLayerRestCover,
} from '../src/cloudNearLayer.js'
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

/** Whether the near layer's reads, at `offset(index)` kilometres, meet a cloud. */
const readsFind = (at: (along: number) => number, offset: (index: number) => number): boolean => {
  for (let index = 0; index < NEAR_LAYER_READS; index++) if (at(offset(index)) > 0.01) return true

  return false
}

const fieldCells = cellValues()
// A cumulus field's core, 1.5 km thick: the cells as `heapedDensity` stands them, without their billows.
const [thicknessKilometers, coverage, cloudTop] = [1.5, 0.38, heapedTopShare(1)]
const top = 0.85 * cloudTop
const clamp = (value: number): number => Math.min(Math.max(value, 0), 1)
/** How much cloud a point covers, at a height as a share of the thickness. */
const cloudAt = (x: number, y: number, height: number): number => {
  const tile = (value: number): number => value / HEAPED_CELL_TILE_KILOMETERS + 0.37
  const strength =
    (sampleCells(fieldCells, tile(x), tile(y), tile(-height * thicknessKilometers * VOLUME_CELL_VERTICALITY)) - (1 - coverage)) / HEAPED_CELL_SOFTNESS
  const inside = clamp(strength)
  const cellTop = top * (CUMULUS_LOWEST_TOP + (1 - CUMULUS_LOWEST_TOP) * inside * (3 - inside) * 0.5)
  const cellBase = top * VOLUME_BASE_LIFT * (1 - inside)
  const edges = thicknessKilometers / HEAPED_EDGE_KILOMETERS

  return nearLayerEdge(strength, 0) * clamp((cellTop - height) * edges) * clamp((height - cellBase) * edges)
}
/**
 * The share of rays that meet a cloud, marched finely through the layer, and as the near layer reads them: from `startHeight` (a share of the
 * thickness: 0 from below, 1 from above) at `elevationDegrees`, three reads and the rest averaged (`nearLayerRestCover`), at most 100 km.
 */
const cover = (startHeight: number, elevationDegrees: number): { marched: number; read: number } => {
  const slope = Math.tan((elevationDegrees * Math.PI) / 180) / thicknessKilometers
  const exit = slope > 0 ? (1 - startHeight) / slope : slope < 0 ? -startHeight / slope : Infinity
  const chord = Math.min(exit, 100)
  const share = (index: number): number => {
    if (startHeight === 0) return (NEAR_LAYER_BELOW_HEIGHTS.first + NEAR_LAYER_BELOW_HEIGHTS.step * index) * cloudTop

    if (startHeight === 1) return 1 - (NEAR_LAYER_ABOVE_HEIGHTS.first + NEAR_LAYER_ABOVE_HEIGHTS.step * index) * cloudTop

    return NEAR_LAYER_INSIDE_SHARES.first + NEAR_LAYER_INSIDE_SHARES.step * index
  }
  let [marched, read, seed] = [0, 0, 1]
  const random = (): number => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648
  const rays = 1000

  for (let ray = 0; ray < rays; ray++) {
    const [x, y, angle] = [random() * 120, random() * 120, random() * Math.PI * 2]
    const at = (along: number): number => cloudAt(x + Math.cos(angle) * along, y + Math.sin(angle) * along, startHeight + along * slope)
    const offset = (index: number): number => nearLayerReadOffset(share(index), chord, index, startHeight === 1)

    marched += marchFinds(at, chord) ? 1 : 0
    read += readsFind(at, offset) ? 1 : nearLayerRestCover(coverage, chord - offset(NEAR_LAYER_READS - 1))
  }

  return { marched: marched / rays, read: read / rays }
}

describe("the near layer's reads", () => {
  it('find most of the cover a march through the same cells finds, from below and from above', () => {
    for (const [elevationDegrees, least] of [
      [60, 0.85],
      [30, 0.8],
      [10, 0.7],
    ] as const) {
      for (const startHeight of [0, 1]) {
        const { marched, read } = cover(startHeight, startHeight === 0 ? elevationDegrees : -elevationDegrees)

        expect(read / marched).toBeGreaterThan(least)
        expect(read).toBeLessThanOrEqual(marched)
      }
    }
  })

  it('read near the camera on grazing rays and inside the layer, and average the clouds past them', () => {
    // From the ground at 2° and 5°, from above at 3°, inside the layer level, rising and falling.
    for (const [startHeight, elevationDegrees] of [
      [0, 2],
      [0, 5],
      [1, -3],
      [0.3, 0],
      [0.3, 3],
      [0.3, -3],
    ] as const) {
      const { marched, read } = cover(startHeight, elevationDegrees)

      // 60 % from above at 3°, whose heads are 10 to 25 km out; 70 to 95 % from below and inside.
      expect(read / marched).toBeGreaterThan(0.55)
      expect(read).toBeLessThanOrEqual(marched)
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

describe('Clouds.drawsNearLayer', () => {
  it("builds the near layer only for 'auto', which may give the volume up", () => {
    const drawsNearLayer = (clouds: Clouds): boolean => (clouds as unknown as { shading: { drawsNearLayer: boolean } }).shading.drawsNearLayer

    expect(drawsNearLayer(new Clouds())).toBe(true)
    expect(drawsNearLayer(new Clouds({ quality: 'ultra' }))).toBe(false)
  })
})
