import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { boundsToMercatorRectangles } from '../src/vector/worker/rectangles.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { boundsAround, TestOverlay, tile21, tile31 } from './helpers/invalidateHelpers.js'
import { farAway, neighbour, outOfReach, tileCenter } from './helpers/overlayFixtures.js'

describe('MapStyleOverlay.invalidate, redrawing regions in place', () => {
  it('redraws in place only the regions whose tiles (labels of neighbours included) overlap the bounds', async () => {
    const overlay = new TestOverlay()
    const textures = await Promise.all(
      [tileCenter, neighbour, farAway, outOfReach].map(range => {
        const locked = overlay.lockTexture(range)

        return overlay.settle().then(() => locked)
      }),
    )

    expect(overlay.draws).toHaveLength(4)
    overlay.draws.length = 0
    overlay.processed.length = 0

    overlay.serverVersions.set(tile31, 2)
    const bounds = boundsAround(0.8, 0.55, 0.85, 0.6) // inside tile (3, 1)

    overlay.invalidate(bounds)
    overlay.invalidate(bounds) // coalesced with the first
    expect(overlay.recompositionsPending).toBe(2)
    await overlay.settle()

    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
    expect(overlay.drawsOf(neighbour)).toHaveLength(1)
    expect(overlay.drawsOf(farAway)).toHaveLength(0)
    expect(overlay.drawsOf(outOfReach)).toHaveLength(0)
    expect(overlay.drawsOf(tileCenter)[0]!.versions.get(tile31)).toBe(2)
    // Into the same texture the terrain already samples.
    expect(overlay.drawsOf(tileCenter)[0]!.output.texture).toBe(textures[0])
    // Only the changed tile was processed again; its unchanged neighbours came from the cache.
    expect(overlay.processed).toEqual([tile31])
    expect(overlay.invalidations).toHaveLength(2)
    expect(overlay.recompositionsPending).toBe(0)
  })

  it('handles bounds crossing the antimeridian', async () => {
    const overlay = new TestOverlay()
    // Zoom 5 regions (tiles of 1/32): on either side of the antimeridian, and one at the prime meridian.
    const size = 1 / 64
    const west = [0, 0.5, size, 0.5 + size]
    const east = [1 - size, 0.5, 1, 0.5 + size]
    const middle = [0.5, 0.5, 0.5 + size, 0.5 + size]

    for (const range of [west, east, middle]) {
      void overlay.lockTexture(range)
      await overlay.settle()
    }

    overlay.draws.length = 0
    overlay.invalidate({ westDegrees: 175, southDegrees: 1, eastDegrees: -175, northDegrees: 2 })
    await overlay.settle()
    expect(overlay.drawsOf(west)).toHaveLength(1)
    expect(overlay.drawsOf(east)).toHaveLength(1)
    expect(overlay.drawsOf(middle)).toHaveLength(0)
  })
})

describe('MapStyleOverlay.invalidate, invalidating during a redraw', () => {
  it('ends with fresh content when invalidated while a region is still loading', async () => {
    const overlay = new TestOverlay()

    overlay.holdTiles = true
    const texture = overlay.lockTexture(tileCenter)

    await overlay.settle()
    expect(overlay.draws).toHaveLength(0)
    // The tiles were requested at version 1; the data changes, then they arrive (stale).
    overlay.serverVersions.set(tile21, 2)
    overlay.invalidate()
    expect(overlay.recompositionsPending).toBe(1)
    overlay.holdTiles = false
    overlay.releaseHeldTiles()
    await overlay.settle()
    await texture
    const draws = overlay.drawsOf(tileCenter)

    expect(draws.map(draw => draw.versions.get(tile21))).toEqual([1, 2]) // shown at once, then redrawn
    expect(draws[1]!.output).toBe(draws[0]!.output)
    expect(overlay.recompositionsPending).toBe(0)
  })

  it('redraws once more when invalidated during a redraw, and stops redrawing a released region', async () => {
    const overlay = new TestOverlay()

    void overlay.lockTexture(tileCenter)
    await overlay.settle()
    overlay.holdTiles = true
    overlay.serverVersions.set(tile21, 2)
    overlay.invalidate()
    await overlay.settle() // the redraw waits for its tiles
    overlay.serverVersions.set(tile21, 3)
    overlay.invalidate()
    overlay.holdTiles = false
    overlay.releaseHeldTiles()
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter).map(draw => draw.versions.get(tile21))).toEqual([1, 2, 3])

    overlay.holdTiles = true
    overlay.invalidate()
    await overlay.settle()
    overlay.releaseTexture(tileCenter)
    overlay.releaseHeldTiles()
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter)).toHaveLength(3)
    expect(overlay.recompositionsPending).toBe(0)
  })
})

describe('MapStyleSource.invalidate', () => {
  it('reaches every live overlay of the source', () => {
    const source = new MapStyleSource({ url: 'https://maps.test/style.json' })
    const first = source.createOverlay({ opacity: 1 })
    const second = source.createOverlay({ opacity: 1 })
    const firstInvalidate = vi.spyOn(first, 'invalidate')
    const secondInvalidate = vi.spyOn(second, 'invalidate')

    second.dispose()
    source.invalidate({ westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 })
    expect(firstInvalidate).toHaveBeenCalledTimes(1)
    expect(secondInvalidate).not.toHaveBeenCalled()
    first.dispose()
  })
})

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
    ;(processor as unknown as { rawTiles: { decodedTiles: Map<string, unknown> } }).rawTiles.decodedTiles.clear()
    await process(0, 1)
    expect((fetchSpy.mock.calls[4]![1] as RequestInit).cache).toBeUndefined()
  })
})
