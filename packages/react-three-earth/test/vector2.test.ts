import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { GlyphAtlas, GlyphProvider, parseFontName, parseGlyphRange, type Glyph } from '../src/vector/worker/glyphs.js'
import { CollisionGrid, layoutLineLabels, shapeText, type ShapingOptions } from '../src/vector/worker/labels.js'
import { MapStyleProcessor, resolveTokens } from '../src/vector/worker/MapStyleProcessor.js'
import { ShapeBuilder, splitIntoDashes } from '../src/vector/worker/ShapeBuilder.js'
import { compileStyleLayers, toRgba } from '../src/vector/worker/styleLayers.js'
import { PMTilesFetcher, resolveTemplate } from '../src/vector/worker/tileSources.js'
import type { TileBucket } from '../src/vector/worker/types.js'
import { createFakeFetch, encodeGlyphRange, encodePMTiles } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { triangleArea, drawLocalGlyph, square, testStyle, testTile, baseUrl, overlayWithSource } from './helpers/vectorHelpers.js'

describe('MapStyleProcessor (1 of 4)', () => {
  it('tessellates a tile in style order, filters features and lays out labels', async () => {
    const { fetch, requests } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': testTile() })
    const processor = await MapStyleProcessor.create(
      {
        style: testStyle({ type: 'vector', tiles: ['../tiles/{z}/{x}/{y}.pbf'], maxzoom: 14 }),
        baseUrl,
        requestHeaders: { authorization: 'token' },
        localFontFamily: 'sans-serif',
      },
      { fetch, drawLocalGlyph },
    )

    expect(processor.summary.sources).toEqual([{ id: 'base', minimumZoom: 0, maximumZoom: 14 }])
    expect(processor.summary.skippedLayers).toEqual(['heat'])
    expect(processor.summary.backgroundByZoom[10]).toEqual([255, 255, 255, 255])

    const bucket = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10 })
    const shapes = bucket.shapes!

    expect(shapes.groups).toHaveLength(1)
    // Water: a 2048-unit square. Roads: only the primary one, 4 px = 32 units wide over 4096 units.
    expect(triangleArea(shapes.positions, shapes.indices)).toBeCloseTo(2048 * 2048 + 4096 * 32, -1)
    const firstColor = [...shapes.colors.subarray(0, 4)]

    expect(firstColor).toEqual([0, 0, 255, 128])
    expect(bucket.text!.indices.length).toBe(4 * 6) // "Fuji": four glyph quads
    expect(requests[0]!.headers).toEqual({ authorization: 'token' })
    expect(processor.takeAtlasUpdate()!.glyphs.length).toBe(4)
  })

  it('scales line widths with overzoom', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/14/1/2.pbf': testTile() })
    const style = testStyle({ type: 'vector', tiles: ['https://maps.test/tiles/{z}/{x}/{y}.pbf'], maxzoom: 14 })
    const processor = await MapStyleProcessor.create({ style, baseUrl, requestHeaders: {}, localFontFamily: 'x' }, { fetch, drawLocalGlyph })
    const native = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 14, zoom: 14 })
    const overzoomed = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 14, zoom: 16 })
    const roadArea = (bucket: TileBucket) => triangleArea(bucket.shapes!.positions, bucket.shapes!.indices) - 2048 * 2048

    expect(roadArea(overzoomed)).toBeCloseTo(roadArea(native) / 4, -1)
  })

  it('reads TileJSON and TMS sources, and treats missing tiles as empty', async () => {
    const { fetch, requests } = createFakeFetch({
      'https://maps.test/tiles.json': { tiles: ['https://maps.test/t/{z}/{x}/{y}.pbf'], minzoom: 2, maxzoom: 12, scheme: 'tms' },
    })
    const processor = await MapStyleProcessor.create(
      { style: testStyle({ type: 'vector', url: '/tiles.json' }), baseUrl, requestHeaders: {}, localFontFamily: 'x' },
      { fetch, drawLocalGlyph },
    )

    expect(processor.summary.sources[0]).toMatchObject({ minimumZoom: 2, maximumZoom: 12 })
    const bucket = await processor.processTile({ sourceId: 'base', x: 1, y: 0, z: 2, zoom: 2 })

    expect(bucket).toMatchObject({ shapes: null, text: null })
    expect(requests.at(-1)!.url).toBe('https://maps.test/t/2/1/3.pbf') // TMS flips the row
  })
})

describe('MapStyleProcessor (2 of 4)', () => {
  it('reads PMTiles archives with range requests', async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], 0, 6)
    const { fetch, requests } = createFakeFetch({ 'https://maps.test/world.pmtiles': archive })
    const processor = await MapStyleProcessor.create(
      { style: testStyle({ type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles' }), baseUrl, requestHeaders: {}, localFontFamily: 'x' },
      { fetch, drawLocalGlyph },
    )

    expect(processor.summary.sources[0]).toMatchObject({ minimumZoom: 0, maximumZoom: 6 })
    const bucket = await processor.processTile({ sourceId: 'base', x: 4, y: 5, z: 3, zoom: 3 })

    expect(bucket.shapes).not.toBeNull()
    expect(requests.every(request => request.headers.range?.startsWith('bytes='))).toBe(true)
    expect(await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
  })

  it("reads attribution from the style, TileJSON and PMTiles metadata, in the style's source order", async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], 0, 6, JSON.stringify({ attribution: '© Archive' }))
    const { fetch, requests } = createFakeFetch({
      'https://maps.test/tiles.json': { tiles: ['https://maps.test/t/{z}/{x}/{y}.pbf'], attribution: '© TileJSON' },
      'https://maps.test/world.pmtiles': archive,
    })
    const style = testStyle({ type: 'vector', url: '/tiles.json' }) as { sources: Record<string, object>; layers: Array<Record<string, unknown>> }

    style.sources = {
      first: { type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles' },
      second: { type: 'vector', url: '/tiles.json' },
      third: { type: 'vector', tiles: ['https://maps.test/x/{z}/{x}/{y}.pbf'], attribution: '© Inline' },
      overridden: { type: 'vector', url: '/tiles.json', attribution: '© Style wins' },
    }
    style.layers = ['first', 'second', 'third', 'overridden'].map(source => ({
      id: `fill-${source}`,
      type: 'fill',
      source,
      'source-layer': 'water',
      paint: {},
    }))
    const processor = await MapStyleProcessor.create({ style, baseUrl, requestHeaders: {}, localFontFamily: 'x' }, { fetch, drawLocalGlyph })

    expect(processor.summary.attributions).toEqual(['© Archive', '© TileJSON', '© Inline', '© Style wins'])
    // the metadata block lies inside the first 16 KiB, so it is served from the header read: no extra request
    expect(requests.filter(request => request.url === 'https://maps.test/world.pmtiles')).toHaveLength(1)
  })
})

describe('MapStyleProcessor (3 of 4)', () => {
  it('credits only drawn sources, and skips the PMTiles metadata when the style has attribution', async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], 0, 6, JSON.stringify({ attribution: '© Archive' }))
    const { fetch, requests } = createFakeFetch({ 'https://maps.test/world.pmtiles': archive })
    const style = testStyle({ type: 'vector' }) as { sources: Record<string, object>; layers: Array<Record<string, unknown>> }

    style.sources = {
      used: { type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles', attribution: '© Style' },
      unused: { type: 'vector', tiles: ['https://maps.test/x/{z}/{x}/{y}.pbf'], attribution: '© Unused' },
      broken: { type: 'vector', url: '/missing.json', attribution: '© Broken' },
    }
    style.layers = ['used', 'broken'].map(source => ({ id: `fill-${source}`, type: 'fill', source, 'source-layer': 'water', paint: {} }))
    const processor = await MapStyleProcessor.create({ style, baseUrl, requestHeaders: {}, localFontFamily: 'x' }, { fetch, drawLocalGlyph })

    expect(processor.summary.attributions).toEqual(['© Style'])
    // one request for the header and root directory, none for the metadata block
    expect(requests.filter(request => request.url === 'https://maps.test/world.pmtiles')).toHaveLength(1)
  })

  it('reads a replaced PMTiles archive again after invalidate', async () => {
    const files: Record<string, Uint8Array> = { 'https://maps.test/world.pmtiles': encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], 0, 6) }
    const { fetch } = createFakeFetch(files)
    const processor = await MapStyleProcessor.create(
      { style: testStyle({ type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles' }), baseUrl, requestHeaders: {}, localFontFamily: 'x' },
      { fetch, drawLocalGlyph },
    )

    expect(await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
    files['https://maps.test/world.pmtiles'] = encodePMTiles([{ z: 3, x: 0, y: 0, data: testTile() }], 0, 6)
    processor.invalidate(null)
    expect((await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).shapes).not.toBeNull()
    expect(await processor.processTile({ sourceId: 'base', x: 4, y: 5, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
  })
})

describe('MapStyleProcessor (4 of 4)', () => {
  it('never serves a PMTiles header read started before the last invalidate from memory', async () => {
    const url = 'https://maps.test/world.pmtiles'
    // Over 16 KiB, so a whole header read can be answered from the kept first bytes.
    const padding = { z: 3, x: 7, y: 7, data: new Uint8Array(20_000).fill(7) }
    const archive = (x: number, y: number) => encodePMTiles([{ z: 3, x, y, data: testTile() }, padding], 0, 6)
    const files: Record<string, Uint8Array> = { [url]: archive(4, 5) }
    const fake = createFakeFetch(files)
    // Holds back the next offset-0 read until released, to answer after an invalidate.
    let hold: { release: () => void } | null = null
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>

      if (hold === null && headers.range?.startsWith('bytes=0-') && fake.requests.length > 0) {
        const response = await fake.fetch(input, init) // the archive as it is now, answered later

        await new Promise<void>(resolve => {
          hold = { release: resolve }
        })

        return response
      }

      return fake.fetch(input, init)
    }) as typeof globalThis.fetch
    const fetcher = await PMTilesFetcher.create(url, { baseUrl: url, requestHeaders: {}, fetch })

    fetcher.invalidate()
    files[url] = archive(1, 1)
    const stale = fetcher.fetchTile(4, 5, 3) // its header read is held back

    await vi.waitFor(() => expect(hold).not.toBeNull())
    files[url] = archive(0, 0)
    fetcher.invalidate()
    hold!.release()
    await stale.catch(() => null)
    const requestsBefore = fake.requests.length

    expect(await fetcher.fetchTile(0, 0, 3)).not.toBeNull() // read through the newest header
    expect(fake.requests.length).toBeGreaterThan(requestsBefore)
  })

  it('keeps braces of URL templates when resolving them', () => {
    expect(resolveTemplate('/tiles/{z}/{x}/{y}.pbf', 'https://maps.test/a/style.json')).toBe('https://maps.test/tiles/{z}/{x}/{y}.pbf')
    expect(resolveTemplate('glyphs/{fontstack}/{range}.pbf', 'https://maps.test/a/style.json')).toBe('https://maps.test/a/glyphs/{fontstack}/{range}.pbf')
  })
})

describe('RefCountedCache', () => {
  it('loads once per key, keeps released values within the budget, and frees the rest', async () => {
    const load = vi.fn((key: string) => Promise.resolve({ key }))
    const dispose = vi.fn()
    const cache = new RefCountedCache({ load, dispose, getByteLength: () => 10, retainedBytes: 15 })

    await Promise.all([cache.lock('a'), cache.lock('a')])
    expect(load).toHaveBeenCalledTimes(1)
    cache.release('a')
    cache.release('a')
    expect(dispose).not.toHaveBeenCalled() // kept: 10 bytes of 15
    await cache.lock('a')
    expect(load).toHaveBeenCalledTimes(1) // reused
    await cache.lock('b')
    cache.release('a')
    cache.release('b')
    expect(dispose).toHaveBeenCalledWith({ key: 'a' }, 'a') // the oldest goes past the budget
    cache.dispose()
    expect(dispose).toHaveBeenCalledWith({ key: 'b' }, 'b')
  })

  it('aborts a load whose last lock goes before it finishes', async () => {
    let signal: AbortSignal | undefined
    const cache = new RefCountedCache<number>({
      load: (_key, loadSignal) => {
        signal = loadSignal

        return new Promise((_value, reject) => {
          loadSignal.addEventListener('abort', () => reject(loadSignal.reason))
        })
      },
      dispose: () => {},
    })
    const pending = cache.lock('a')

    cache.release('a')
    expect(signal?.aborted).toBe(true)
    await expect(pending).rejects.toThrow()
    expect(cache.size).toBe(0)
  })
})

describe('MapStyleOverlay', () => {
  it('textures a 256-pixel region with the zoom whose 512-pixel tiles cover it', () => {
    const overlay = overlayWithSource(14)

    expect(overlay.calculateLevel([0, 0, 1, 1])).toBe(0)
    expect(overlay.calculateLevel([0, 0, 1 / 8, 1 / 8])).toBe(2)
    expect(overlay.calculateLevel([0, 0, 1 / 8, 1 / 16])).toBe(2) // the larger side decides
    expect(overlay.calculateLevel([0, 0, 1e-9, 1e-9])).toBe(20) // capped at maximumZoom
  })

  it('draws the covering tiles, and a ring of neighbours for labels only, wrapping at the antimeridian', () => {
    const overlay = overlayWithSource(14)
    // The north-west quarter-tile of level 1's tile (0, 0), at zoom 2: tile (0, 0) of level 2.
    const tiles = overlay.getRegionTiles([0, 0.75, 0.25, 1], 2)
    const covered = tiles.filter(tile => !tile.textOnly)

    expect(covered.map(tile => tile.key)).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 0, z: 2, zoom: 2 })])
    const ring = tiles.filter(tile => tile.textOnly)

    expect(ring).toHaveLength(5) // no row above the north edge
    expect(ring.find(tile => tile.column === -1)?.key).toBe(bucketKey({ sourceId: 'base', x: 3, y: 0, z: 2, zoom: 2 }))
  })

  it('skips ring tiles that labels cannot reach from', () => {
    const overlay = overlayWithSource(2)
    // A zoom 6 region in the middle of tile (1, 1) of level 2, overzoomed 16×: labels reach 1/32 of that tile.
    const region = [0.37, 0.62, 0.38, 0.63]

    expect(overlay.getRegionTiles(region, 6).filter(tile => tile.textOnly)).toEqual([])
    expect(overlay.getRegionTiles(region, 2).filter(tile => tile.textOnly).length).toBeGreaterThan(0)
  })

  it('places the same tile at each wrapped column at zoom 0', () => {
    const overlay = overlayWithSource(14)
    const tiles = overlay.getRegionTiles([0, 0, 1, 1], 0)

    expect(tiles.map(tile => [tile.column, tile.textOnly])).toEqual([
      [0, false],
      [-1, true],
      [1, true],
    ])
  })

  it('overzooms past the source maximum zoom', () => {
    const overlay = overlayWithSource(1)
    const tiles = overlay.getRegionTiles([0, 0.75, 0.25, 1], 3).filter(tile => !tile.textOnly)

    expect(tiles.map(tile => tile.key)).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 0, z: 1, zoom: 3 })])
  })
})

describe('MapStyleSource', () => {
  it('needs exactly one of url and style', () => {
    expect(() => new MapStyleSource({})).toThrow(/either/)
    expect(() => new MapStyleSource({ url: 'a', style: { version: 8, sources: {}, layers: [] } })).toThrow(/either/)
    expect(new MapStyleSource({ url: 'https://maps.test/style.json' }).createOverlay({ opacity: 0.5 })).toBeInstanceOf(MapStyleOverlay)
  })
})
