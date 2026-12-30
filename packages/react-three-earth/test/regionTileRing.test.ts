import { describe, expect, it } from 'vitest'

import { RegionTileLayout } from '../src/vector/overlay/RegionTileLayout.js'
import type { StyleLayerTypes } from '../src/vector/overlay/StyleLayerTypes.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import type { MapStyleSummary } from '../src/vector/worker/types.js'
import { emptySummary } from '../src/vector/worker/styleSummary.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { loadedOverlay, tile31 } from './helpers/invalidateHelpers.js'
import { farAway, neighbour, outOfReach, tileCenter } from './helpers/overlayFixtures.js'
import { TILES } from './helpers/styleFixtures.js'

/** The tiles a zoom 2 region reads when custom layers reach `reachPixels` past their tile. */
const tilesOf = (range: number[], reachPixels: number, summary: Partial<MapStyleSummary> = {}) => {
  const layout = new RegionTileLayout({ maximumReachPixelsAt: () => reachPixels } as unknown as StyleLayerTypes)

  return layout.tiles({ ...emptySummary(), sources: [{ id: 'base', minimumZoom: 0, maximumZoom: 14 }], ...summary }, range, 2)
}

const ringOf = (range: number[], reachPixels: number, summary: Partial<MapStyleSummary> = {}) =>
  tilesOf(range, reachPixels, summary).filter(tile => tile.textOnly)

describe('the ring of neighbour tiles around a region', () => {
  it('is not read for shapes alone', () => {
    expect(tilesOf(tileCenter, 0)).toHaveLength(1)
  })

  it('is read for draped labels of the source, and custom layers or heatmaps with reach', () => {
    expect(ringOf(tileCenter, 0, { drapedLabelSources: ['base'] }).length).toBeGreaterThan(0)
    expect(ringOf(tileCenter, 0, { drapedLabelSources: ['other'] })).toEqual([])
    expect(ringOf(tileCenter, 64).length).toBeGreaterThan(0)
  })

  it('wraps across the antimeridian when read', () => {
    const atEdge = [0, 0.5, 0.125, 0.625]

    expect(ringOf(atEdge, 64).some(tile => tile.column === -1 && tile.request.x === 3)).toBe(true)
    expect(tilesOf(atEdge, 0).map(tile => tile.request.x)).toEqual([0])
  })
})

describe('the summary says which sources drape their labels', () => {
  const summaryFor = async (screenSymbols: boolean): Promise<MapStyleSummary> => {
    const vector = { type: 'vector', tiles: [TILES] }
    const layers = [
      { id: 'names', type: 'symbol', source: 'base', 'source-layer': 'places', layout: { 'text-field': 'x' } },
      { id: 'roads', type: 'line', source: 'shapes', 'source-layer': 'roads' },
    ]
    const processor = await MapStyleProcessor.create(
      {
        style: { version: 8, sources: { base: vector, shapes: vector }, layers },
        baseUrl: 'https://maps.test/',
        requestHeaders: {},
        localFontFamily: 'sans-serif',
        screenSymbols,
      },
      { fetch: createFakeFetch({}).fetch, drawLocalGlyph: () => null },
    )

    return processor.summary
  }

  it('lists a symbol layer source once, and none when labels face the viewer', async () => {
    expect((await summaryFor(false)).drapedLabelSources).toEqual(['base'])
    expect((await summaryFor(true)).drapedLabelSources).toEqual([])
  })
})

describe('redrawing stale regions', () => {
  it('asks for the tiles of the region on screen first, then redraws the hidden ones too', async () => {
    const overlay = await loadedOverlay()

    overlay.setRegionVisible(farAway, true)
    overlay.invalidate()
    await overlay.settle()

    expect(overlay.processed[0]).not.toBe(tile31)
    expect(overlay.draws[0]!.region.startsWith(farAway.join('_'))).toBe(true)
    for (const range of [tileCenter, neighbour, farAway, outOfReach]) expect(overlay.drawsOf(range)).toHaveLength(1)
  })
})
