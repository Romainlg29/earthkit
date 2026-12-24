import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { MapStyleProcessor, resolveTokens } from '../src/vector/worker/MapStyleProcessor.js'
import { compileStyleLayers, toRgba } from '../src/vector/worker/styleLayers.js'
import { PMTilesFetcher, resolveTemplate } from '../src/vector/worker/tileSources.js'
import type { TileBucket } from '../src/vector/worker/types.js'
import { createFakeFetch, encodePMTiles } from './helpers/encodeArchives.js'
import { baseUrl, testStyle, testTile, triangleArea } from './helpers/vectorTileFixtures.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'

describe('style layers', () => {
  it('compiles filters and properties, numbers source groups and skips unsupported layers', () => {
    const { layers, skipped } = compileStyleLayers(testStyle({ type: 'vector' }).layers)

    expect(layers.map(layer => layer.id)).toEqual(['background', 'water', 'roads', 'places'])
    expect(skipped).toEqual(['heat'])
    const roads = layers.find(layer => layer.id === 'roads')!

    expect(roads.accepts(10, { type: 2, properties: { class: 'primary' } })).toBe(true)
    expect(roads.accepts(10, { type: 2, properties: { class: 'minor' } })).toBe(false)
    expect(roads.evaluateColor('line-color', { zoom: 10 }, 1)).toEqual([255, 0, 0, 255])
    expect(layers.find(layer => layer.id === 'background')!.evaluateColor('background-color', { zoom: 5 }, 1)).toEqual([128, 128, 128, 255])
  })

  it('skips a layer with an invalid expression instead of failing its tiles', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { layers, skipped } = compileStyleLayers([{ id: 'bad', type: 'line', source: 's', paint: { 'line-width': ['interpolate', ['linear'], ['zoom']] } }])

    expect(layers).toEqual([])
    expect(skipped).toEqual(['bad'])
    warn.mockRestore()
  })

  it('converts premultiplied style colours to straight-alpha bytes', () => {
    const { layers } = compileStyleLayers([{ id: 'fill', type: 'fill', source: 's', paint: { 'fill-color': 'rgba(255, 0, 0, 0.5)' } }])

    expect(layers[0]!.evaluateColor('fill-color', { zoom: 0 }, 0.5)).toEqual([255, 0, 0, 64])
    expect(toRgba(undefined, 1)).toEqual([0, 0, 0, 0])
  })

  it('resolves legacy {token} text fields', () => {
    expect(resolveTokens('{name} ({ref})', { name: 'Route', ref: 1 })).toBe('Route (1)')
    expect(resolveTokens('{missing}', {})).toBe('')
  })
})

describe('MapStyleProcessor, tessellating tiles and tile sources', () => {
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

describe('MapStyleProcessor, PMTiles archives and attribution', () => {
  it('reads PMTiles archives with range requests', async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], { minimumZoom: 0, maximumZoom: 6 })
    const { fetch, requests } = createFakeFetch({ 'https://maps.test/world.pmtiles': archive })
    const processor = await MapStyleProcessor.create(
      { style: testStyle({ type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles' }), baseUrl, requestHeaders: {}, localFontFamily: 'x' },
      { fetch, drawLocalGlyph },
    )

    expect(processor.summary.sources[0]).toMatchObject({ minimumZoom: 0, maximumZoom: 6 })
    const bucket = await processor.processTile({ sourceId: 'base', x: 4, y: 5, z: 3, zoom: 3 })

    expect(bucket.shapes).not.toBeNull()
    expect(requests.every(request => request.headers.range?.startsWith('bytes=') === true)).toBe(true)
    expect(await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
  })

  it("reads attribution from the style, TileJSON and PMTiles metadata, in the style's source order", async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], {
      minimumZoom: 0,
      maximumZoom: 6,
      metadataJson: JSON.stringify({ attribution: '© Archive' }),
    })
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

describe('MapStyleProcessor, credits and replaced archives', () => {
  it('credits only drawn sources, and skips the PMTiles metadata when the style has attribution', async () => {
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], {
      minimumZoom: 0,
      maximumZoom: 6,
      metadataJson: JSON.stringify({ attribution: '© Archive' }),
    })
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
    const files = new Map<string, Uint8Array>([
      ['https://maps.test/world.pmtiles', encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], { minimumZoom: 0, maximumZoom: 6 })],
    ])
    const { fetch } = createFakeFetch(files)
    const processor = await MapStyleProcessor.create(
      { style: testStyle({ type: 'vector', url: 'pmtiles://https://maps.test/world.pmtiles' }), baseUrl, requestHeaders: {}, localFontFamily: 'x' },
      { fetch, drawLocalGlyph },
    )

    expect(await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
    files.set('https://maps.test/world.pmtiles', encodePMTiles([{ z: 3, x: 0, y: 0, data: testTile() }], { minimumZoom: 0, maximumZoom: 6 }))
    processor.invalidate(null)
    expect((await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 3, zoom: 3 })).shapes).not.toBeNull()
    expect(await processor.processTile({ sourceId: 'base', x: 4, y: 5, z: 3, zoom: 3 })).toMatchObject({ shapes: null })
  })
})

describe('MapStyleProcessor, stale headers and URL templates', () => {
  it('never serves a PMTiles header read started before the last invalidate from memory', async () => {
    const url = 'https://maps.test/world.pmtiles'
    // Over 16 KiB, so a whole header read can be answered from the kept first bytes.
    const padding = { z: 3, x: 7, y: 7, data: new Uint8Array(20_000).fill(7) }
    const archive = (x: number, y: number) => encodePMTiles([{ z: 3, x, y, data: testTile() }, padding], { minimumZoom: 0, maximumZoom: 6 })
    const files = new Map<string, Uint8Array>([[url, archive(4, 5)]])
    const fake = createFakeFetch(files)
    // Holds back the next offset-0 read until released, to answer after an invalidate.
    let hold: { release: () => void } | null = null
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>

      if (hold === null && headers.range?.startsWith('bytes=0-') === true && fake.requests.length > 0) {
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
    files.set(url, archive(1, 1))
    const stale = fetcher.fetchTile(4, 5, 3) // its header read is held back

    await vi.waitFor(() => expect(hold).not.toBeNull())
    files.set(url, archive(0, 0))
    fetcher.invalidate()
    hold!.release()
    await stale.catch(() => null)
    const requestsBefore = fake.requests.length

    expect(await fetcher.fetchTile(0, 0, 3)).not.toBeNull() // read through the newest header
    expect(fake.requests.length).toBeGreaterThan(requestsBefore)
  })

  it('reads a PMTiles header again after a read of it failed, also when the tile left meanwhile', async () => {
    const url = 'https://maps.test/world.pmtiles'
    const archive = encodePMTiles([{ z: 3, x: 4, y: 5, data: testTile() }], { minimumZoom: 0, maximumZoom: 6 })
    const fake = createFakeFetch({ [url]: archive })
    let failures = 0
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      return failures-- > 0 ? Promise.resolve(new Response(null, { status: 503 })) : fake.fetch(input, init)
    }) as typeof globalThis.fetch
    const fetcher = await PMTilesFetcher.create(url, { baseUrl: url, requestHeaders: {}, fetch })

    fetcher.invalidate()
    failures = 1
    await expect(fetcher.fetchTile(4, 5, 3)).rejects.toThrow(/503/)
    expect(await fetcher.fetchTile(4, 5, 3)).not.toBeNull()

    fetcher.invalidate()
    failures = 1
    const left = new AbortController()
    const tile = fetcher.fetchTile(4, 5, 3, { signal: left.signal })

    left.abort()
    await expect(tile).rejects.toThrow(/503/)
    expect(await fetcher.fetchTile(4, 5, 3)).not.toBeNull()
  })

  it('keeps braces of URL templates when resolving them', () => {
    expect(resolveTemplate('/tiles/{z}/{x}/{y}.pbf', 'https://maps.test/a/style.json')).toBe('https://maps.test/tiles/{z}/{x}/{y}.pbf')
    expect(resolveTemplate('glyphs/{fontstack}/{range}.pbf', 'https://maps.test/a/style.json')).toBe('https://maps.test/a/glyphs/{fontstack}/{range}.pbf')
  })
})

describe('MapStyleSource', () => {
  it('needs exactly one of url and style', () => {
    expect(() => new MapStyleSource({})).toThrow(/either/)
    expect(() => new MapStyleSource({ url: 'a', style: { version: 8, sources: {}, layers: [] } })).toThrow(/either/)
    expect(new MapStyleSource({ url: 'https://maps.test/style.json' }).createOverlay({ opacity: 0.5 })).toBeInstanceOf(MapStyleOverlay)
  })
})
