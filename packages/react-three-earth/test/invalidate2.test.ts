import { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { MapStyleSource } from '../src/core/sources.js'
import { COMPOSITION_DEFERRED, ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import type { MapStyleBackend } from '../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { boundsToMercatorRectangles, tileOverlaps } from '../src/vector/worker/rectangles.js'
import type { ImageChange, TileBucket, TileRequest } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { TestOverlay, tileCenter, neighbour, outOfReach, farAway, tile21, loadedOverlay } from './helpers/invalidateHelpers.js'

describe('MapStyleProcessor.invalidate', () => {
  it('fetches tiles in the bounds again and keeps the others', async () => {
    const tile = encodeVectorTile([
      {
        name: 'water',
        features: [
          {
            type: 'Polygon',
            geometry: [
              [
                [0, 0],
                [4096, 0],
                [4096, 4096],
                [0, 0],
              ],
            ],
            properties: {},
          },
        ],
      },
    ])
    const { fetch } = createFakeFetch({ 'https://maps.test/0/0/0.pbf': tile, 'https://maps.test/1/1/0.pbf': tile, 'https://maps.test/1/0/0.pbf': tile })
    const fetchSpy = vi.fn(fetch)
    const processor = await MapStyleProcessor.create(
      {
        style: {
          version: 8,
          sources: { base: { type: 'vector', tiles: ['https://maps.test/{z}/{x}/{y}.pbf'] } },
          layers: [{ id: 'water', type: 'fill', source: 'base', 'source-layer': 'water' }],
        },
        baseUrl: 'https://maps.test/',
        requestHeaders: {},
        localFontFamily: 'sans-serif',
      },
      { fetch: fetchSpy as typeof globalThis.fetch },
    )
    const process = (x: number, z: number) => processor.processTile({ sourceId: 'base', x, y: 0, z, zoom: z })

    await Promise.all([process(0, 1), process(1, 1)])
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    processor.invalidate(boundsToMercatorRectangles({ westDegrees: 10, southDegrees: 10, eastDegrees: 20, northDegrees: 20 }))
    await Promise.all([process(0, 1), process(1, 1)])
    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      'https://maps.test/1/0/0.pbf',
      'https://maps.test/1/1/0.pbf',
      'https://maps.test/1/1/0.pbf',
    ])
    // Refetched tiles skip the browser cache's freshness, so a cached copy from before the change is not reused.
    expect(fetchSpy.mock.calls.map(([, init]) => (init as RequestInit).cache)).toEqual([undefined, undefined, 'no-cache'])
    processor.invalidate(null)
    await process(0, 1)
    expect(fetchSpy).toHaveBeenCalledTimes(4)
    expect((fetchSpy.mock.calls[3]![1] as RequestInit).cache).toBe('no-cache')
    // Once: a later refetch of the same tile (after the raw cache forgets it) uses the HTTP cache again.
    processor.invalidate(boundsToMercatorRectangles({ westDegrees: 170, southDegrees: -80, eastDegrees: 179, northDegrees: -70 }))
    ;(processor as unknown as { rawTiles: Map<string, unknown> }).rawTiles.clear()
    await process(0, 1)
    expect((fetchSpy.mock.calls[4]![1] as RequestInit).cache).toBeUndefined()
  })
})

describe('MapStyleOverlay.setImage (1 of 2)', () => {
  it('rebuilds the tiles that use an image which appeared or changed size, and redraws only their regions', async () => {
    const overlay = await loadedOverlay()

    await overlay.setImage('stripes', { width: 2, height: 2, data: new Uint8Array(16), pixelRatio: 1, sdf: false })
    await overlay.settle()
    // A and B draw tile (2, 1)'s shapes. D draws it only for labels, which patterns do not change; C not at all.
    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
    expect(overlay.drawsOf(neighbour)).toHaveLength(1)
    expect(overlay.drawsOf(farAway)).toHaveLength(0)
    expect(overlay.drawsOf(outOfReach)).toHaveLength(0)
    expect(overlay.processed).toEqual([tile21])
  })

  it('only redraws, without rebuilding, when the image was rewritten in place', async () => {
    const overlay = await loadedOverlay()

    overlay.nextImageChange = { rebuild: false, backgroundPatternByZoom: [], missingBackgroundImages: [] }
    await overlay.setImage('stripes', { width: 2, height: 2, data: new Uint8Array(16), pixelRatio: 1, sdf: false })
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
    expect(overlay.drawsOf(neighbour)).toHaveLength(1)
    expect(overlay.draws).toHaveLength(2)
    expect(overlay.processed).toEqual([])
    // An image no tile uses redraws nothing.
    overlay.draws.length = 0
    await overlay.setImage('unused', null)
    await overlay.settle()
    expect(overlay.draws).toHaveLength(0)
  })

  it('still finds regions whose buckets left the cache', async () => {
    const overlay = await loadedOverlay()
    const buckets = (overlay as unknown as { buckets: RefCountedCache<unknown> }).buckets

    for (const key of [...buckets.keys()]) buckets.discard(key) // evicted: unlocked, so freed now

    expect(buckets.size).toBe(0)
    await overlay.setImage('stripes', { width: 2, height: 2, data: new Uint8Array(16), pixelRatio: 1, sdf: false })
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
    expect(overlay.drawsOf(neighbour)).toHaveLength(1)
    expect(overlay.drawsOf(outOfReach)).toHaveLength(0)
  })
})

describe('MapStyleOverlay.setImage (2 of 2)', () => {
  it('keeps the record of a cached bucket whose regions were released, for when a region takes it back', async () => {
    const overlay = new TestOverlay()

    overlay.tileImages.set(tile21, ['stripes'])
    void overlay.lockTexture(tileCenter)
    await overlay.settle()
    overlay.releaseTexture(tileCenter) // the bucket stays in the reuse cache
    await overlay.setImage('unrelated', null) // prunes the record
    void overlay.lockTexture(tileCenter) // from the cached bucket: no new load
    await overlay.settle()
    overlay.draws.length = 0
    await overlay.setImage('stripes', { width: 2, height: 2, data: new Uint8Array(16), pixelRatio: 1, sdf: false })
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
  })

  it('redraws every region when the background pattern uses the image', async () => {
    const overlay = await loadedOverlay()
    const rectangle = { x: 1, y: 1, width: 2, height: 2, pixelRatio: 1 }

    overlay.nextImageChange = { rebuild: false, backgroundPatternByZoom: [{ imageId: 'paper', rectangle, opacity: 1 }], missingBackgroundImages: [] }
    await overlay.setImage('paper', { width: 2, height: 2, data: new Uint8Array(16), pixelRatio: 1, sdf: false })
    await overlay.settle()
    expect(overlay.draws).toHaveLength(4)
    expect(overlay.processed).toEqual([])
    expect(overlay.summary!.backgroundPatternByZoom[0]!.imageId).toBe('paper')
  })

  it('reports each missing image once until it is added', async () => {
    const missing: string[] = []
    const overlay = new MapStyleOverlay({
      style: { version: 8, sources: {}, layers: [] },
      baseUrl: 'https://maps.test/',
      createWorker: null,
      onStyleImageMissing: id => missing.push(id),
    })
    const report = (ids: string[]) => (overlay as unknown as { reportMissingImages(ids: string[]): void }).reportMissingImages(ids)

    report(['a', 'b'])
    report(['a'])
    expect(missing).toEqual(['a', 'b'])
    await overlay.setImage('a', { width: 1, height: 1, data: new Uint8Array(4), pixelRatio: 1, sdf: false })
    await overlay.setImage('a', null)
    report(['a'])
    expect(missing).toEqual(['a', 'b', 'a'])
  })
})

describe('MapStyleSource images', () => {
  it('hands images to overlays created later, and states the fix for duplicate or unknown ids', () => {
    const source = new MapStyleSource({ style: { version: 8, sources: {}, layers: [] }, baseUrl: 'https://maps.test/', createWorker: null })

    source.addImage('dot', { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }, { pixelRatio: 2 })
    expect(source.hasImage('dot')).toBe(true)
    expect(() => source.addImage('dot', { width: 1, height: 1, data: new Uint8Array(4) })).toThrow(/updateImage\("dot"/)
    expect(() => source.updateImage('nothing', { width: 1, height: 1, data: new Uint8Array(4) })).toThrow(/addImage\("nothing"/)
    expect(() => source.addImage('bad', { width: 2, height: 2, data: new Uint8Array(4) })).toThrow(/width × height × 4 = 16/)
    source.updateImage('dot', { width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) })
    const overlay = source.createOverlay({ opacity: 1 }) as unknown as { images: Map<string, { pixelRatio: number; data: Uint8Array }> }

    expect(overlay.images.get('dot')!.pixelRatio).toBe(2) // options kept by updateImage
    expect([...overlay.images.get('dot')!.data]).toEqual([0, 255, 0, 255])
    source.removeImage('dot')
    expect(source.hasImage('dot')).toBe(false)
    expect(overlay.images.has('dot')).toBe(false)
  })
})
