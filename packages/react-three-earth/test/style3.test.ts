import type { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { StyleSpecification } from '../src/vector/styleTypes.js'

import { MapStyleSource } from '../src/core/sources.js'
import { ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import { MapStyle, type SequencedStyleChange } from '../src/vector/MapStyle.js'
import type { MapStyleBackend } from '../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { StyleLayer } from '../src/vector/StyleLayer.js'
import { FeatureColorTable, featureKey } from '../src/vector/worker/featureState.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { applyStyleCommand, copyStyleDocument, type StyleDocumentLayer } from '../src/vector/worker/styleDocument.js'
import type { FeatureStateChange, StyleCommand, TileBucket, TileRequest } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { TILES, baseStyle, microtask, StyleTestOverlay, setUpOfMapstyleoverlayFeatureQueries } from './helpers/styleHelpers.js'

describe('MapStyleOverlay feature queries (2 of 3)', () => {
  it('reads the source features of the tiles drawn now, and names the sources when the id is wrong', async () => {
    const { overlay, source } = await setUpOfMapstyleoverlayFeatureQueries()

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
    const { overlay, source } = await setUpOfMapstyleoverlayFeatureQueries()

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

describe('MapStyleOverlay feature queries (3 of 3)', () => {
  it('refuses bounds that reach too many tiles, or the wrong way round, stating the fix', async () => {
    const { overlay } = await setUpOfMapstyleoverlayFeatureQueries()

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

describe('MapStyleSource style API', () => {
  it('shares one style model between its overlays and forwards events', async () => {
    const source = new MapStyleSource({ style: baseStyle(), baseUrl: 'https://maps.test/' })
    const first = source.createOverlay({ opacity: 1 })
    const second = source.createOverlay({ opacity: 1 })

    expect(first.mapStyle).toBe(second.mapStyle)
    const events: string[] = []

    source.addEventListener('styledata', () => events.push('styledata'))
    source.addEventListener('sourcedata', ({ sourceId, change }) => events.push(`${change} ${sourceId}`))
    source.setPaintProperty('roads', 'line-color', '#ffffff') // before load: kept
    await source.getMapStyle().load()
    source.addSource('extra', { type: 'vector', tiles: [TILES] })
    await microtask()
    expect(source.getPaintProperty('roads', 'line-color')).toBe('#ffffff')
    expect(source.getSource('extra')).toEqual({ type: 'vector', tiles: [TILES] })
    expect(events).toEqual(['styledata', 'styledata', 'add extra'])
    first.dispose()
    second.dispose()
  })
})
