import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LoadedBucket, RegionContents } from '../src/vector/mapStyleOverlaySupport.js'
import { drawnTileKeys, looksTheSame, mergeStaleness } from '../src/vector/overlay/regionStaleness.js'
import type { CustomLayerMesh, RasterTileData, ShapeMesh, TileBucket } from '../src/vector/worker/types.js'
import { loadedOverlay, tile21 } from './helpers/invalidateHelpers.js'
import { farAway, someLabels, tileCenter } from './helpers/overlayFixtures.js'

afterEach(() => vi.restoreAllMocks())

const contents = (tiles: Array<{ key: string; textOnly?: boolean; bucket: Partial<TileBucket> }>): RegionContents => ({
  range: tileCenter,
  level: 2,
  tiles: tiles.map(({ key, textOnly = false }) => ({ key, textOnly, column: 0, request: { sourceId: 'base', x: 0, y: 0, z: 2, zoom: 2 } })),
  buckets: tiles.map(({ key, bucket }): LoadedBucket => ({ key, meshes: null, bucket: { shapes: null, text: null, layers: [], ...bucket } as TileBucket })),
})

describe('drawnTileKeys', () => {
  it('lists the tiles with anything to draw', () => {
    const region = contents([
      { key: 'empty', bucket: {} },
      { key: 'missing raster', bucket: { raster: null } },
      { key: 'shapes', bucket: { shapes: {} as ShapeMesh } },
      { key: 'labels', bucket: { text: someLabels } },
      { key: 'raster', bucket: { raster: {} as RasterTileData } },
      { key: 'custom', bucket: { layers: [{} as CustomLayerMesh] } },
    ])

    expect([...drawnTileKeys(region)]).toEqual(['shapes', 'labels', 'raster', 'custom'])
  })

  it('counts only labels and custom layers of the tiles around the region', () => {
    const region = contents([
      { key: 'shapes', textOnly: true, bucket: { shapes: {} as ShapeMesh } },
      { key: 'labels', textOnly: true, bucket: { text: someLabels } },
      { key: 'custom', textOnly: true, bucket: { layers: [{} as CustomLayerMesh] } },
    ])

    expect([...drawnTileKeys(region)]).toEqual(['labels', 'custom'])
  })
})

describe('looksTheSame', () => {
  it('holds only when the changed tiles showed nothing and show nothing', () => {
    const changed = new Set(['a', 'b'])

    expect(looksTheSame(changed, new Set(['c']), new Set(['c']))).toBe(true)
    expect(looksTheSame(changed, new Set(['b']), new Set())).toBe(false)
    expect(looksTheSame(changed, new Set(), new Set(['a']))).toBe(false)
    expect(looksTheSame(changed, new Set(['ring']), new Set())).toBe(false)
    expect(looksTheSame('everything', new Set(), new Set())).toBe(false)
    expect(looksTheSame(changed, undefined, new Set())).toBe(false)
  })

  it('takes every change into account once they are merged', () => {
    expect(mergeStaleness(null, new Set(['a']))).toEqual(new Set(['a']))
    expect(mergeStaleness(new Set(['a']), new Set(['b']))).toEqual(new Set(['a', 'b']))
    expect(mergeStaleness(new Set(['a']), 'everything')).toBe('everything')
    expect(mergeStaleness('everything', new Set(['a']))).toBe('everything')
  })
})

describe('regions over tiles with nothing to draw', () => {
  const invalidate = async (overlay: Awaited<ReturnType<typeof loadedOverlay>>) => {
    overlay.draws.length = 0
    overlay.processed.length = 0
    overlay.invalidate()
    await overlay.settle()

    return overlay.drawsOf(tileCenter).length
  }

  it('are redrawn when something appears or goes, and not between', async () => {
    const overlay = await loadedOverlay()

    await invalidate(overlay)
    for (const key of overlay.drawsOf(tileCenter)[0]!.versions.keys()) overlay.emptyTiles.add(key)

    expect(await invalidate(overlay)).toBe(1) // its labels go
    expect(await invalidate(overlay)).toBe(0)
    expect(overlay.processed).toContain(tile21)
    expect(overlay.drawsOf(farAway)).toHaveLength(1)
    expect(overlay.recompositionsPending).toBe(0)
    overlay.emptyTiles.delete(tile21)
    expect(await invalidate(overlay)).toBe(1)
  })

  it('are redrawn after a redraw that failed, whatever their tiles hold', async () => {
    const overlay = await loadedOverlay()

    await invalidate(overlay)
    for (const key of overlay.drawsOf(tileCenter)[0]!.versions.keys()) overlay.emptyTiles.add(key)

    overlay.failedDraws = 4
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await invalidate(overlay)).toBe(0)
    expect(console.warn).toHaveBeenCalledTimes(4)
    expect(await invalidate(overlay)).toBe(1)
  })
})
