import type { MapStyleSource, SourceFeatureQueryOptions } from '@earthkit/globe'
import { Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { fillPolygon, Scatter, ScatterFeatureMap, type ScatterFeature, type ScatterFillGrid } from '../src/index.js'
import { createHarness, createTile, geometry, up } from './harness.js'

const RADIANS = Math.PI / 180

/** A square polygon feature over [west, east] × [south, north] degrees. */
const square = (
  [west, south, east, north]: readonly [number, number, number, number],
  properties: Record<string, unknown>,
  hole?: number[][],
): ScatterFeature => {
  const ring = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ]

  return { type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: hole === undefined ? [ring] : [ring, hole] } }
}

/** The grid as rows of digits, north first, for readable expectations. */
const picture = (grid: Float32Array, size: number): string[] => {
  const rows: string[] = []

  for (let row = size - 1; row >= 0; row--) rows.push([...grid.subarray(row * size, row * size + size)].map(value => String(Math.round(value * 9))).join(''))

  return rows
}

const region = [0, 0, 8 * RADIANS, 8 * RADIANS] as const

/** Waits for the scatter's promises and the reads they send. */
const flush = () =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

afterEach(() => vi.restoreAllMocks())

describe('fillPolygon', () => {
  // A size × size grid over 0 to `size` degrees east and north.
  const gridOver = (weights: Float32Array, size: number): ScatterFillGrid => ({
    weights,
    size,
    westDegrees: 0,
    southDegrees: 0,
    eastDegrees: size,
    northDegrees: size,
  })

  it('fills the cells whose centres lie inside, leaving holes out (even-odd)', () => {
    const grid = new Float32Array(64)
    const outer = square([1, 1, 7, 7], {}).geometry as { coordinates: number[][][] }
    const hole = square([3, 3, 5, 5], {}).geometry as { coordinates: number[][][] }

    fillPolygon(gridOver(grid, 8), { rings: [outer.coordinates[0]!, hole.coordinates[0]!], weight: 1 })
    expect(picture(grid, 8)).toEqual(['00000000', '09999990', '09999990', '09900990', '09900990', '09999990', '09999990', '00000000'])
  })

  it('fills a triangle by cell centres', () => {
    const grid = new Float32Array(16)

    fillPolygon(gridOver(grid, 4), {
      rings: [
        [
          [0, 0],
          [4, 0],
          [0, 4],
          [0, 0],
        ],
      ],
      weight: 1,
    })
    expect(picture(grid, 4)).toEqual(['0000', '9000', '9900', '9990'])
  })
})

describe('ScatterFeatureMap', () => {
  it('weighs the app GeoJSON polygons a MapLibre filter picks, and outsideWeight elsewhere', async () => {
    const data = {
      type: 'FeatureCollection' as const,
      features: [
        square([0, 0, 4, 8], { landuse: 'forest' }),
        square([4, 0, 8, 4], { landuse: 'meadow' }),
        { type: 'Feature' as const, properties: { landuse: 'forest' }, geometry: { type: 'Point' as const, coordinates: [6, 6] } },
      ],
    }
    const map = new ScatterFeatureMap({ data, filter: ['==', ['get', 'landuse'], 'forest'], outsideWeight: 0.2 })
    const grid = (await map.sample(region, 4)).weights

    // The west half is forest; the meadow is not picked, and a point holds no objects.
    expect(picture(grid, 4)).toEqual(['9922', '9922', '9922', '9922'])
  })

  it('gives each feature its weight from a function, the highest where they overlap, and 0 can carve features out', async () => {
    const data = { type: 'FeatureCollection' as const, features: [square([0, 0, 8, 8], { class: 'scrub' }), square([0, 0, 4, 4], { class: 'wood' })] }
    const map = new ScatterFeatureMap({ data, weight: feature => (feature.properties?.class === 'wood' ? 1 : 1 / 3) })

    expect(picture((await map.sample(region, 2)).weights, 2)).toEqual(['33', '93'])
    const lakes = new ScatterFeatureMap({ data: square([0, 0, 4, 4], {}).geometry!, weight: 0, outsideWeight: 1 })

    expect(picture((await lakes.sample(region, 2)).weights, 2)).toEqual(['99', '09'])
  })
})

describe('ScatterFeatureMap, properties', () => {
  it("gives each feature's properties on the same grid, from the feature weighing most, 0 outside", async () => {
    const data = {
      type: 'FeatureCollection' as const,
      features: [
        square([0, 0, 8, 4], { height: 20, leaf: 'needle' }),
        square([0, 0, 4, 8], { height: 'tall', leaf: 'broad' }),
        square([4, 4, 8, 8], { height: 5 }),
      ],
    }
    const map = new ScatterFeatureMap({
      data,
      weight: feature => (feature.properties?.leaf === 'broad' ? 1 : 0.5),
      properties: { height: 'height', broadleaf: feature => (feature.properties?.leaf === 'broad' ? 1 : 0) },
    })
    const { weights, properties } = await map.sample(region, 2)

    expect(picture(weights, 2)).toEqual(['95', '95'])
    // The broadleaf square weighs most on the west; its height is not a number, so 0. The east half takes the needle
    // square's 20 below, the last feature's 5 above (an equal weight: the last read gives them).
    expect([...properties.height!]).toEqual([0, 20, 0, 5])
    expect([...properties.broadleaf!]).toEqual([1, 0, 1, 0])
    expect(() => new ScatterFeatureMap({ data, properties: { height: 3 as never } })).toThrow("`properties.height` must be a feature property's name")
  })

  it('reads a map style source over each region, filtered in the worker, at a zoom fitting the region', async () => {
    const querySourceFeatures = vi.fn((_sourceId: string, _options?: SourceFeatureQueryOptions) =>
      Promise.resolve([{ ...square([0, 0, 4, 8], { class: 'wood' }), source: 'base', sourceLayer: 'landcover', state: {}, id: 1 }]),
    )
    const mapStyleSource = { querySourceFeatures } as unknown as MapStyleSource
    const filter = ['==', ['get', 'class'], 'wood']
    const map = new ScatterFeatureMap({ source: { mapStyleSource, sourceId: 'base', sourceLayer: 'landcover', maximumZoom: 12 }, filter })

    expect(picture((await map.sample(region, 2)).weights, 2)).toEqual(['90', '90'])
    const [sourceId, options] = querySourceFeatures.mock.calls[0]!

    expect(sourceId).toBe('base')
    expect(options).toMatchObject({ sourceLayer: 'landcover', filter, bounds: { westDegrees: 0, southDegrees: 0 } })
    expect(options!.bounds!.eastDegrees).toBeCloseTo(8)
    // 8° spans several tiles at zoom 12: it reads a coarser zoom, at most 16 tiles.
    expect(options!.zoom).toBeLessThan(12)
  })
})

describe('ScatterFeatureMap, failures', () => {
  it('rejects a reading that fails, for the scatter to try again, but holds nothing where the source is too coarse', async () => {
    let failure = new Error('the style has no source "base"')
    const mapStyleSource = {
      querySourceFeatures: () => Promise.reject(failure),
    } as unknown as MapStyleSource
    const map = new ScatterFeatureMap({ source: { mapStyleSource, sourceId: 'base' }, outsideWeight: 0.5 })

    await expect(map.sample(region, 2)).rejects.toThrow(/could not read "base": the style has no source/)
    failure = new Error('MapStyleSource.querySourceFeatures: these bounds cover more than 64 tiles at zoom 6; pass a lower `zoom` or smaller bounds.')
    expect([...(await map.sample(region, 2)).weights]).toEqual([0.5, 0.5, 0.5, 0.5])
  })

  it('gives up on a reading that never answers, saying where the source must be, and at once when disposed', async () => {
    vi.useFakeTimers()
    try {
      const mapStyleSource = { querySourceFeatures: () => new Promise(() => {}) } as unknown as MapStyleSource
      const map = new ScatterFeatureMap({ source: { mapStyleSource, sourceId: 'base' } })
      const late = expect(map.sample(region, 2)).rejects.toThrow(/no answer within 15 s; put the MapStyleSource holding "base" in an <Imagery>/)

      await vi.advanceTimersByTimeAsync(15_000)
      await late
      const disposed = expect(map.sample(region, 2)).rejects.toThrow(/disposed/)

      map.dispose()
      await disposed
    } finally {
      vi.useRealTimers()
    }
  })

  it('states the fix for wrong options', () => {
    expect(() => new ScatterFeatureMap({})).toThrow(/pass either `data`/)
    expect(() => new ScatterFeatureMap({ data: square([0, 0, 1, 1], {}), weight: 2 })).toThrow(/`weight` must be from 0 to 1/)
    expect(() => new ScatterFeatureMap({ data: square([0, 0, 1, 1], {}), filter: ['bogus'] })).toThrow(/MapLibre filter expression/)
  })
})

describe('Scatter on a ScatterFeatureMap', () => {
  it('places objects only inside the picked features', async () => {
    const tile = createTile(300, 0)
    const [west, south, east, north] = (tile.tile.boundingVolume.region as number[]).map(radians => radians / RADIANS) as [number, number, number, number]
    const middle = (west + east) / 2
    const harness = createHarness([tile])
    const data = {
      type: 'FeatureCollection' as const,
      features: [
        square([west - 1, south - 1, middle, north + 1], { landuse: 'forest' }),
        square([middle, south - 1, east + 1, north + 1], { landuse: 'farmland' }),
      ],
    }
    const densityMap = new ScatterFeatureMap({ data, filter: ['==', ['get', 'landuse'], 'forest'] })
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 0, density: 1, spacingMeters: 20, densityMap })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    await flush()
    harness.settle(camera)
    expect(scatter.inspect().instances).toBeGreaterThan(3000)
    const [mesh] = harness.meshes()
    const array = mesh!.instanceMatrix.array
    const cell = (east - west) / 128

    for (let index = 0; index < mesh!.count; index++) {
      const origin = new Vector3(array[index * 16 + 12]!, array[index * 16 + 13]!, array[index * 16 + 14]!).applyMatrix4(mesh!.matrix)

      expect(Math.atan2(origin.y, origin.x) / RADIANS).toBeLessThan(middle + cell)
    }

    harness.dispose()
  })
})

describe('Scatter on a ScatterFeatureMap, retries', () => {
  it('reads a tile again after a failed reading, rather than leaving it empty', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const now = vi.spyOn(performance, 'now')

    now.mockReturnValue(0)
    const tile = createTile(300, 0)
    const harness = createHarness([tile])
    let calls = 0
    const densityMap = {
      sample: (_region: readonly [number, number, number, number], size: number) => {
        calls++

        return calls === 1 ? Promise.reject(new Error('not loaded yet')) : Promise.resolve(new Float32Array(size * size).fill(1))
      },
    }
    const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 0, density: 1, spacingMeters: 20, densityMap })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    await flush()
    harness.settle(camera)
    expect(scatter.inspect().instances).toBe(0)
    expect(warn.mock.calls[0]![0]).toMatch(/read again every 3 s/)
    // Not before the delay; then read again, and placed.
    expect(calls).toBe(1)
    now.mockReturnValue(3001)
    harness.run(camera)
    await flush()
    harness.settle(camera)
    expect(calls).toBe(2)
    expect(scatter.inspect().instances).toBeGreaterThan(5000)
    expect(warn).toHaveBeenCalledTimes(1)
    harness.dispose()
  })
})

describe('Scatter on a ScatterFeatureMap, density and scale', () => {
  it("sets density and object settings from the features' properties, per object", async () => {
    const tile = createTile(300, 0)
    const [west, south, east, north] = (tile.tile.boundingVolume.region as number[]).map(value => value / RADIANS) as [number, number, number, number]
    const middle = (west + east) / 2
    // Woods everywhere: dense and tall on the west, none on the east (canopy 0).
    const data = {
      type: 'FeatureCollection' as const,
      features: [
        square([west - 1, south - 1, middle, north + 1], { canopy: 1, height: 2 }),
        square([middle, south - 1, east + 1, north + 1], { canopy: 0, height: 9 }),
      ],
    }
    const densityMap = new ScatterFeatureMap({ data, properties: { canopy: 'canopy', height: 'height' } })
    const harness = createHarness([tile])
    const scatter = new Scatter({
      geometry,
      createWorker: null,
      name: 'trees',
      density: ['get', 'canopy'],
      scale: ['get', 'height'],
      spacingMeters: 20,
      densityMap,
    })

    scatter.install(harness.context)
    const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

    harness.run(camera)
    await flush()
    harness.settle(camera)
    expect(scatter.inspect().instances).toBeGreaterThan(3000)
    const [mesh] = harness.meshes()
    const array = mesh!.instanceMatrix.array
    const cell = (east - west) / 128

    for (let index = 0; index < mesh!.count; index++) {
      const origin = new Vector3(array[index * 16 + 12]!, array[index * 16 + 13]!, array[index * 16 + 14]!).applyMatrix4(mesh!.matrix)

      expect(Math.atan2(origin.y, origin.x) / RADIANS).toBeLessThan(middle + cell)
      expect(new Vector3(array[index * 16 + 4], array[index * 16 + 5], array[index * 16 + 6]).length()).toBeCloseTo(2, 4)
    }

    harness.dispose()
  })
})

describe('Scatter on a ScatterFeatureMap, weights from a sampler', () => {
  it("takes an app sampler's weights as any array of numbers, or as { weights } without properties", async () => {
    for (const make of [
      (size: number) => Array.from({ length: size * size }, () => 1),
      (size: number) => ({ weights: new Float32Array(size * size).fill(1) }),
    ]) {
      const tile = createTile(300, 0)
      const harness = createHarness([tile])
      const densityMap = { sample: (_region: readonly [number, number, number, number], size: number) => Promise.resolve(make(size) as never) }
      const scatter = new Scatter({ geometry, createWorker: null, name: 'trees', patchCoverage: 0, density: 1, spacingMeters: 20, densityMap })

      scatter.install(harness.context)
      const camera = tile.center.clone().add(up(0.1, 0.7).multiplyScalar(200))

      harness.run(camera)
      await flush()
      harness.settle(camera)
      expect(scatter.inspect().instances).toBeGreaterThan(5000)
      harness.dispose()
    }
  })
})
