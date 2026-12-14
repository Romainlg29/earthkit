import { Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { sampleGrid } from '../src/placement/index.js'
import { Scatter, ScatterDensityMap, zoomForRegion, type ScatterPixels } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const DEGREES = 180 / Math.PI

/** An image `width` × `height` from a function giving each pixel's RGBA, rows from the top. */
const image = (width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): ScatterPixels => {
  const data = new Uint8ClampedArray(width * height * 4)

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)

  return { width, height, data }
}

/** Waits for the density map's promises and the requests they send. */
const flush = () =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

afterEach(() => vi.restoreAllMocks())

describe('ScatterDensityMap', () => {
  it('reads one image over its bounds by a channel, from lowValue to highValue, and outsideWeight beyond', async () => {
    // West half white, east half grey (128), over longitudes 0 to 10 and latitudes 0 to 10.
    const pixels = image(2, 1, x => (x === 0 ? [255, 255, 255, 255] : [128, 128, 128, 255]))
    const map = new ScatterDensityMap(
      { url: 'cover.png', bounds: { west: 0, south: 0, east: 10, north: 10 }, lowValue: 0.2, highValue: 0.6, outsideWeight: 0.25 },
      () => Promise.resolve(pixels),
    )
    const grid = await map.sample([0, 0, 20 / DEGREES, 10 / DEGREES], 4)

    // Columns over 0 to 20 degrees: the first in the white half, the second in the grey one, the last two outside.
    expect(grid[0]).toBe(1)
    expect(grid[1]).toBeCloseTo((128 / 255 - 0.2) / 0.4, 5)
    expect(grid[2]).toBe(0.25)
    expect(grid[3]).toBe(0.25)
  })

  it('weighs land cover classes by colour, within the tolerance, and transparent pixels as none', async () => {
    const colors = [
      [0, 100, 0, 255],
      [5, 96, 3, 255],
      [255, 187, 34, 255],
      [0, 100, 0, 0],
      [10, 10, 200, 255],
    ] as const
    const pixels = image(5, 1, x => [...colors[x]!])
    const map = new ScatterDensityMap({ url: 'classes.png', bounds: { west: 0, south: 0, east: 5, north: 1 }, colors: { '#006400': 1, '#fb2': 0.3 } }, () =>
      Promise.resolve(pixels),
    )
    const grid = await map.sample([0, 0, 5 / DEGREES, 1 / DEGREES], 5)

    expect([...grid.slice(0, 5)].map(weight => Math.round(weight * 100) / 100)).toEqual([1, 1, 0.3, 0, 0])
  })
})

describe('ScatterDensityMap, tiles', () => {
  it('reads raster tiles from the template, each once, coarser for wide regions, and warns once when one fails', async () => {
    const urls: string[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const load = (url: string) => {
      urls.push(url)
      if (url.includes('/fail')) return Promise.reject(new Error('could not load'))

      return Promise.resolve(image(1, 1, () => [255, 255, 255, 255]))
    }
    const map = new ScatterDensityMap({ tiles: { url: 'https://tiles.test/{z}/{x}/{-y}.png', zoom: 12, minimumZoom: 6 } }, load)
    // A small region near (0.5°, 0.5°): one zoom 12 tile.
    const region = [0.5 / DEGREES, 0.5 / DEGREES, 0.51 / DEGREES, 0.51 / DEGREES] as const

    expect(await map.sample(region, 8)).toEqual(new Float32Array(64).fill(1))
    await map.sample(region, 8)
    // x = floor((0.5 / 360 + 0.5) · 4096) = 2053; y from the top 2042, from the south 4095 − 2042 = 2053.
    expect(urls).toEqual(['https://tiles.test/12/2053/2053.png'])

    // A region 10° wide reads at most 16 tiles: zoom 7 (4 × 4 tiles of 2.8°), but not below minimumZoom.
    expect(zoomForRegion([0, 0, 10 / DEGREES, 10 / DEGREES], 12, 6)).toBe(7)
    expect(zoomForRegion([0, 0, 10 / DEGREES, 10 / DEGREES], 12, 9)).toBe(9)
    // 1° wide: zoom 10 (4 × 4 tiles of 0.35°).
    expect(zoomForRegion([0, 0, 1 / DEGREES, 1 / DEGREES], 12, 0)).toBe(10)

    const failing = new ScatterDensityMap({ tiles: { url: 'https://tiles.test/fail/{z}/{x}/{y}.png', zoom: 3 }, outsideWeight: 0.5 }, load)

    expect(await failing.sample([0, 0, 0.1, 0.1], 2)).toEqual(new Float32Array(4).fill(0.5))
    await failing.sample([1, 0, 1.1, 0.1], 2)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('outsideWeight')
  })
})

describe('ScatterDensityMap, retries and disposal', () => {
  it('retries a failed image later, and refuses to be read once disposed', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let calls = 0
    const map = new ScatterDensityMap({ url: 'flaky.png' }, () => {
      calls++

      return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(image(1, 1, () => [255, 255, 255, 255]))
    })

    expect(await map.sample([0, 0, 0.1, 0.1], 1)).toEqual(new Float32Array([0]))
    expect(await map.sample([0, 0, 0.1, 0.1], 1)).toEqual(new Float32Array([0]))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await map.sample([0, 0, 0.1, 0.1], 1)).toEqual(new Float32Array([1]))
    expect(calls).toBe(2)
    vi.useRealTimers()
    map.dispose()
    await expect(map.sample([0, 0, 0.1, 0.1], 1)).rejects.toThrow(/setDensityMap\(null\) before/)
  })

  it('states the fix in its errors', () => {
    expect(() => new ScatterDensityMap({})).toThrow(/either `url`.*or `tiles`/)
    expect(() => new ScatterDensityMap({ tiles: { url: 'https://tiles.test/{x}/{y}.png', zoom: 10 } })).toThrow(/\{z\}, \{x\} and \{y\}/)
    expect(() => new ScatterDensityMap({ tiles: { url: 'https://t/{z}/{x}/{y}', zoom: 10, minimumZoom: 11 } })).toThrow(/minimumZoom/)
    expect(() => new ScatterDensityMap({ url: 'a.png', colors: { forest: 1 } })).toThrow(/hex colours/)
    expect(() => new ScatterDensityMap({ url: 'a.png', lowValue: 0.5, highValue: 0.5 })).toThrow(/different values/)
    expect(() => new ScatterDensityMap({ url: 'a.png', bounds: { west: 170, south: 0, east: 190, north: 10 } })).toThrow(/antimeridian/)
  })
})

describe('sampleGrid', () => {
  it('interpolates between cell centres and holds the edges', () => {
    const grid = new Float32Array([0, 1, 2, 3])

    expect(sampleGrid(grid, 2, 0.25, 0.25)).toBe(0)
    expect(sampleGrid(grid, 2, 0.5, 0.25)).toBe(0.5)
    expect(sampleGrid(grid, 2, 0.5, 0.5)).toBe(1.5)
    expect(sampleGrid(grid, 2, 1, 1)).toBe(3)
    expect(sampleGrid(grid, 2, 0, 0)).toBe(0)
  })
})

/** A map over the tile: full density west of its middle longitude, none east of it. */
const halfMap = (west: number, east: number) => {
  const middle = ((west + east) / 2) * DEGREES

  return new ScatterDensityMap({ url: 'half.png', bounds: { west: middle - 1, south: 0, east: middle + 1, north: 89 } }, () =>
    Promise.resolve(image(2, 1, x => (x === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255]))),
  )
}

describe('Scatter with a density map', () => {
  it('places objects only where the map weighs them, in place of the patches, and back with none', async () => {
    const tile = createTile(300, 0)
    const [west, , east] = tile.tile.boundingVolume.region as [number, number, number]
    const harness = createHarness([tile])
    const densityMap = halfMap(west, east)
    // patchCoverage 0 would place nothing: the map replaces the patches.
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 0, density: 1, spacingMeters: 20, densityMap })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    expect(scatter.inspect().tilesPending).toBe(1)
    await flush()
    harness.settle(camera)
    // About half of the 7,650 cells of the full tile.
    const placed = scatter.inspect().instances

    expect(placed).toBeGreaterThan(3400)
    expect(placed).toBeLessThan(4300)

    // Every object west of the middle (within a grid cell of it).
    const [mesh] = harness.meshes()
    const matrix = mesh!.matrix.clone()
    const array = mesh!.instanceMatrix.array
    const middle = (west + east) / 2
    const cell = (east - west) / 128

    for (let index = 0; index < mesh!.count; index++) {
      const x = array[index * 16 + 12]!
      const y = array[index * 16 + 13]!
      const z = array[index * 16 + 14]!
      const origin = new Vector3(x, y, z).applyMatrix4(matrix)

      expect(Math.atan2(origin.y, origin.x)).toBeLessThan(middle + cell)
    }

    scatter.setDensityMap(null)
    expect(scatter.inspect().tiles).toBe(0)
    harness.settle(camera)
    // Back on the patches: patchCoverage 0 leaves none.
    expect(scatter.inspect().instances).toBe(0)
    harness.dispose()
  })
})

describe('Scatter with a density map, one tile a frame', () => {
  it('still places one tile a frame on the main thread once the map is read', async () => {
    const tiles = [createTile(300, 0), createTile(310, 0), createTile(320, 0)]
    const [west, , east] = tiles[0]!.tile.boundingVolume.region as [number, number, number]
    const harness = createHarness(tiles)
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', density: 1, spacingMeters: 20, densityMap: halfMap(west, east) })

    scatter.install(harness.context)
    const camera = tiles[0]!.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    await flush()
    // All three read, none placed until the next frames, one each.
    expect(scatter.inspect().tilesPending).toBe(3)
    harness.run(camera)
    expect(harness.meshes().length).toBe(1)
    harness.run(camera)
    expect(harness.meshes().length).toBe(2)
    harness.dispose()
  })
})

describe('Scatter with a density map, a stale reading', () => {
  it('drops a reading that finishes after the map changed', async () => {
    const tile = createTile(300, 0)
    const [west, , east] = tile.tile.boundingVolume.region as [number, number, number]
    const harness = createHarness([tile])
    let release: (pixels: ScatterPixels) => void = () => {}
    const slow = new ScatterDensityMap(
      { url: 'slow.png' },
      () =>
        new Promise(resolve => {
          release = resolve
        }),
    )
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 0, density: 1, spacingMeters: 20, densityMap: slow })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    scatter.setDensityMap(halfMap(west, east))
    harness.run(camera)
    // The slow map, all full, answers last: its reading is dropped.
    await flush()
    release(image(1, 1, () => [255, 255, 255, 255]))
    await flush()
    harness.settle(camera)
    expect(scatter.inspect().instances).toBeLessThan(4300)
    expect(scatter.inspect().instances).toBeGreaterThan(3400)
    harness.dispose()
  })
})
