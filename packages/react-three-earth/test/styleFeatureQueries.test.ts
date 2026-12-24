import { describe, expect, it } from 'vitest'

import { MapStyle } from '../src/vector/MapStyle.js'
import { createFeatureQueryOverlay, StyleTestOverlay, TILES } from './helpers/styleFixtures.js'
import { farAway, tileCenter } from './helpers/overlayFixtures.js'

describe('MapStyleOverlay feature queries, the point under the cursor', () => {
  it('asks the worker about the tiles drawn under the point, at the drawn zoom, with a ring for labels', async () => {
    const { overlay, rendered } = await createFeatureQueryOverlay()

    await overlay.queryRenderedFeatures([{ x: 0.56, y: 0.56 }], { layers: ['roads'], tolerancePixels: 3 })
    const query = rendered.mock.calls[0]![0]

    expect(query.layers).toEqual(['roads'])
    expect(query.tolerancePixels).toBe(3)
    const covered = query.tiles.filter(tile => !tile.labelsOnly)

    expect(covered).toEqual([
      { sourceId: 'base', x: 2, y: 1, z: 2, zoom: 2, column: 2, labelsOnly: false, buildings: 'none' },
      { sourceId: 'other', x: 2, y: 1, z: 2, zoom: 2, column: 2, labelsOnly: false, buildings: 'none' },
    ])
    expect(query.tiles.filter(tile => tile.labelsOnly && tile.sourceId === 'base')).toHaveLength(8)
  })

  it('answers nothing where no texture is drawn, without asking the worker', async () => {
    const { overlay, rendered } = await createFeatureQueryOverlay()

    expect(await overlay.queryRenderedFeatures([{ x: 0.9, y: 0.9 }])).toEqual([])
    expect(rendered).not.toHaveBeenCalled()
  })

  it('wraps columns of a box crossing the antimeridian, keeping them unwrapped for the geometry', async () => {
    const { overlay, rendered } = await createFeatureQueryOverlay()

    void overlay.lockTexture([0.875, 0.5, 1, 0.625]) // tile (3, 1)
    void overlay.lockTexture([0, 0.5, 0.125, 0.625]) // tile (0, 1)
    await overlay.settle()
    await overlay.queryRenderedFeatures([
      { x: 0.95, y: 0.52 },
      { x: 1.05, y: 0.52 },
      { x: 1.05, y: 0.55 },
      { x: 0.95, y: 0.55 },
    ])
    const covered = rendered.mock.calls[0]![0].tiles.filter(tile => tile.sourceId === 'base' && !tile.labelsOnly)

    expect(covered.map(tile => [tile.x, tile.column])).toEqual([
      [3, 3],
      [0, 4],
    ])
  })

  it('reads only regions on visible terrain tiles once visibility is reported', async () => {
    const { overlay, rendered } = await createFeatureQueryOverlay()

    overlay.setRegionVisible(farAway, true)
    // Region A is still loaded (its terrain tile is cached) but not shown: it does not answer
    expect(await overlay.queryRenderedFeatures([{ x: 0.56, y: 0.56 }])).toEqual([])
    expect(rendered).not.toHaveBeenCalled()
    overlay.setRegionVisible(tileCenter, true)
    await overlay.queryRenderedFeatures([{ x: 0.56, y: 0.56 }])
    expect(rendered).toHaveBeenCalledTimes(1)
    overlay.setRegionVisible(tileCenter, false)
    expect(await overlay.queryRenderedFeatures([{ x: 0.56, y: 0.56 }])).toEqual([])
  })
})

describe('MapStyleOverlay feature queries, source features and bounds', () => {
  it('reads the source features of the tiles drawn now, and names the sources when the id is wrong', async () => {
    const { overlay, source } = await createFeatureQueryOverlay()

    await overlay.querySourceFeatures('base', { sourceLayer: 'roads' })
    const query = source.mock.calls[0]![0]

    expect(query.sourceLayer).toBe('roads')
    expect(query.tiles).toEqual(
      expect.arrayContaining([
        { x: 2, y: 1, z: 2 },
        { x: 0, y: 3, z: 2 },
      ]),
    )
    expect(query.tiles).toHaveLength(2)
    await expect(overlay.querySourceFeatures('nope')).rejects.toThrow(/no source "nope"; pass one of \["base","other"\]/)
  })

  it('reads the tiles over bounds at the zoom asked, drawn or not, clamped to the source range', async () => {
    const { overlay, source } = await createFeatureQueryOverlay()

    ;(overlay as unknown as { resolveBackendReady: () => void }).resolveBackendReady()
    // The north-east quarter of the world's west half at zoom 2: columns 0 and 1, rows 0 and 1.
    await overlay.querySourceFeatures('base', {
      sourceLayer: 'landuse',
      filter: ['==', ['get', 'class'], 'forest'],
      bounds: { westDegrees: -170, southDegrees: 1, eastDegrees: -10, northDegrees: 80 },
      zoom: 2,
    })
    const query = source.mock.calls[0]![0]

    expect(query.filter).toEqual(['==', ['get', 'class'], 'forest'])
    expect(query.tiles).toEqual(
      expect.arrayContaining([
        { x: 0, y: 0, z: 2 },
        { x: 1, y: 0, z: 2 },
        { x: 0, y: 1, z: 2 },
        { x: 1, y: 1, z: 2 },
      ]),
    )
    expect(query.tiles).toHaveLength(4)
    // Past the source's maximum zoom (14) it reads at 14; across the antimeridian it reads both sides.
    await overlay.querySourceFeatures('base', { bounds: { westDegrees: 179.99, southDegrees: 0, eastDegrees: -179.99, northDegrees: 0.01 }, zoom: 20 })
    const wrapped = source.mock.calls[1]![0].tiles

    expect(new Set(wrapped.map(tile => tile.z))).toEqual(new Set([14]))
    expect(new Set(wrapped.map(tile => tile.x))).toEqual(new Set([0, 2 ** 14 - 1]))
  })
})

describe('MapStyleOverlay feature queries, refused bounds and missing layers', () => {
  it('refuses bounds that reach too many tiles, or the wrong way round, stating the fix', async () => {
    const { overlay } = await createFeatureQueryOverlay()

    ;(overlay as unknown as { resolveBackendReady: () => void }).resolveBackendReady()
    await expect(overlay.querySourceFeatures('base', { bounds: { westDegrees: -180, southDegrees: -80, eastDegrees: 180, northDegrees: 80 } })).rejects.toThrow(
      /more than 64 tiles at zoom 14; pass a lower `zoom`/,
    )
    await expect(overlay.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 10, eastDegrees: 1, northDegrees: 5 } })).rejects.toThrow(
      /swap them/,
    )
    await expect(
      overlay.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 }, zoom: 1.5 }),
    ).rejects.toThrow(/whole number/)
  })

  it('says to add a layer when no style layer reads the source, so its tiles are never loaded', async () => {
    const mapStyle = new MapStyle({
      style: {
        version: 8,
        sources: { base: { type: 'vector', tiles: [TILES] }, zones: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
        layers: [],
      },
      baseUrl: 'https://maps.test/',
    })

    await mapStyle.load()
    const overlay = new StyleTestOverlay(mapStyle)

    ;(overlay as unknown as { resolveBackendReady: () => void }).resolveBackendReady()
    await expect(overlay.querySourceFeatures('zones', { bounds: { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 } })).rejects.toThrow(
      /no style layer reads source "zones".*visibility: 'none'/,
    )
  })
})
