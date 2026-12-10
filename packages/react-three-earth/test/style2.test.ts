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
import { baseStyle, loadedStyle, microtask, tileCenter, farAway, setUp, setUpOfMapstyleoverlayFeatureQueries } from './helpers/styleHelpers.js'

describe('MapStyle (3 of 5)', () => {
  it('copies the style for reading, keeping GeoJSON data by reference', async () => {
    const { mapStyle } = await loadedStyle()
    const data = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 2] } }] }

    mapStyle.addSource('points', { type: 'geojson', data, cluster: false })
    const style = mapStyle.getStyle()!

    expect((style.sources.points as unknown as { data: unknown }).data).toBe(data)
    expect((mapStyle.getSource('points') as { data: unknown }).data).toBe(data)
    // The rest is a copy: editing it leaves the style alone.
    style.layers[0]!.id = 'edited'
    ;(style.sources.points as unknown as { cluster: boolean }).cluster = true
    expect(mapStyle.getLayerIds()[0]).not.toBe('edited')
    expect((mapStyle.getSource('points') as { cluster: boolean }).cluster).toBe(false)
  })

  it('takes layer metadata from setStyle, which the diff leaves out (symbol effects read it)', async () => {
    const { mapStyle, commands } = await loadedStyle()
    const next = baseStyle()

    Object.assign(next.layers[2]!, { metadata: { 'react-three-earth:symbol-effect': 'neon' } })
    await mapStyle.setStyle(next)
    await microtask()
    expect(commands()).toEqual([])
    expect(mapStyle.getLayerMetadata('roads')).toEqual({ 'react-three-earth:symbol-effect': 'neon' })
    await mapStyle.setStyle(baseStyle())
    expect(mapStyle.getLayerMetadata('roads')).toBeUndefined()
  })

  it('applies changes made during setStyle to the new style, and lets the last of overlapping calls win', async () => {
    const { mapStyle } = await loadedStyle()
    const first = baseStyle()

    first.layers[2]!.paint!['line-color'] = '#111111'
    const second = baseStyle()

    second.layers[2]!.paint!['line-color'] = '#222222'
    const replaced = mapStyle.setStyle(first)
    const latest = mapStyle.setStyle(second)

    // Made while both are pending: applied after the new style, not undone by its diff.
    mapStyle.setLayerVisibility('parks', false)
    const layer = new StyleLayer({ id: 'late', type: 'line', source: 'base', sourceLayer: 'roads' })

    layer.addTo({ getMapStyle: () => mapStyle })
    const removed = new StyleLayer({ id: 'gone', type: 'line', source: 'base', sourceLayer: 'roads' })

    removed.addTo({ getMapStyle: () => mapStyle })
    removed.remove()
    expect(mapStyle.isSettled).toBe(false)
    await Promise.all([replaced, latest])
    expect(mapStyle.isSettled).toBe(true)
    expect(mapStyle.getPaintProperty('roads', 'line-color')).toBe('#222222')
    expect(mapStyle.getLayoutProperty('parks', 'visibility')).toBe('none')
    expect(mapStyle.getLayerIds()).toContain('late')
    expect(mapStyle.getLayerIds()).not.toContain('gone')
  })
})

describe('MapStyle (4 of 5)', () => {
  it('keeps a change made while setStyle waits for the first load, and removes a StyleLayer quietly', async () => {
    const mapStyle = new MapStyle({ style: baseStyle(), baseUrl: 'https://maps.test/' })
    const errors: Error[] = []

    mapStyle.addEventListener('error', ({ error }) => errors.push(error))
    const loading = mapStyle.load()
    const next = baseStyle()

    next.layers[2]!.paint!['line-color'] = '#222222'
    const replaced = mapStyle.setStyle(next)

    mapStyle.setPaintProperty('roads', 'line-width', 5)
    await Promise.all([loading, replaced])
    expect(mapStyle.getPaintProperty('roads', 'line-width')).toBe(5)
    // Added while settled, removed while a setStyle is pending: the diff drops it, the held removal is a no-op.
    const layer = new StyleLayer({ id: 'hl', type: 'line', source: 'base', sourceLayer: 'roads' })

    layer.addTo({ getMapStyle: () => mapStyle })
    const again = mapStyle.setStyle(baseStyle())

    layer.remove()
    await again
    await microtask()
    expect(mapStyle.getLayerIds()).not.toContain('hl')
    expect(errors).toEqual([])
  })

  it('says when the first load failed, so a new source can start over', async () => {
    const mapStyle = new MapStyle({ style: 'https://maps.test/missing.json' })
    const errors: Error[] = []

    mapStyle.addEventListener('error', ({ error }) => errors.push(error))
    const loading = mapStyle.load(() => Promise.resolve(new Response('', { status: 404 })))
    const replaced = mapStyle.setStyle(baseStyle())

    mapStyle.setPaintProperty('roads', 'line-width', 5)
    await expect(loading).rejects.toThrow(/404/)
    await expect(replaced).rejects.toThrow(/404/)
    expect(mapStyle.loadFailed).toBe(true)
    await microtask()
    expect(errors).toEqual([])
  })
})

describe('MapStyle (5 of 5)', () => {
  it('updates a StyleLayer by sending only what changed', async () => {
    const { mapStyle, changes, commands } = await loadedStyle()
    const layer = new StyleLayer({ id: 'extra', type: 'line', source: 'base', sourceLayer: 'roads', paint: { 'line-color': '#ff00ff', 'line-width': 2 } })

    layer.addTo({ getMapStyle: () => mapStyle })
    await microtask()
    changes.length = 0
    layer.update({
      id: 'extra',
      type: 'line',
      source: 'base',
      sourceLayer: 'roads',
      paint: { 'line-color': '#ff00ff', 'line-width': 4 },
      maximumZoom: 12,
      beforeId: 'roads',
    })
    await microtask()
    expect(commands()).toEqual<StyleCommand[]>([
      { command: 'setPaintProperty', args: ['extra', 'line-width', 4] },
      { command: 'setLayerZoomRange', args: ['extra', undefined, 12] },
      { command: 'moveLayer', args: ['extra', 'roads'] },
    ])
    layer.remove()
    expect(mapStyle.getLayerIds()).not.toContain('extra')
  })

  it('rewrites requests and serves custom protocols', async () => {
    const loader = vi.fn(() => Promise.resolve(new TextEncoder().encode('{"version":8,"sources":{},"layers":[]}')))
    const mapStyle = new MapStyle({
      style: 'offline://style.json',
      requestHeaders: { 'X-App': 'test' },
      transformRequest: (url, kind) => (kind === 'Tile' ? { url: url.replace('maps.test', 'cdn.test'), headers: { Authorization: 'token' } } : undefined),
      protocols: { offline: loader },
    })

    await mapStyle.load()
    expect(loader).toHaveBeenCalledWith(expect.objectContaining({ url: 'offline://style.json', kind: 'Style' }))
    expect(await mapStyle.resolveResource({ url: 'https://maps.test/1/2/3.pbf', kind: 'Tile', headers: { range: 'bytes=0-9' } })).toEqual({
      url: 'https://cdn.test/1/2/3.pbf',
      headers: { 'X-App': 'test', range: 'bytes=0-9', Authorization: 'token' },
    })
    await expect(mapStyle.resolveResource({ url: 'unknown://x', kind: 'Tile', headers: {} })).rejects.toThrow(/addProtocol\('unknown'/)
    expect(() => mapStyle.addProtocol('https', loader)).toThrow(/built in/)
  })
})

describe('MapStyleProcessor request routing', () => {
  it('asks the main thread about custom schemes, and about every request with transformRequest', async () => {
    const tile = encodeVectorTile([
      {
        name: 'roads',
        features: [
          {
            type: 'LineString',
            geometry: [
              [
                [0, 0],
                [4096, 4096],
              ],
            ],
          },
        ],
      },
    ])
    const { fetch } = createFakeFetch({ 'https://cdn.test/0/0/0.pbf': tile })
    const fetchSpy = vi.fn(fetch)
    const resolveResource = vi.fn(({ url, kind }: { url: string; kind: string }) =>
      Promise.resolve(
        kind === 'Source'
          ? { data: new TextEncoder().encode(JSON.stringify({ tiles: ['https://maps.test/{z}/{x}/{y}.pbf'] })) }
          : { url: url.replace('maps.test', 'cdn.test'), headers: {} },
      ),
    )
    const processor = await MapStyleProcessor.create(
      {
        style: {
          version: 8,
          sources: { base: { type: 'vector', url: 'offline://tiles.json' } },
          layers: [{ id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads' }],
        },
        baseUrl: 'https://maps.test/',
        requestHeaders: {},
        localFontFamily: 'sans-serif',
        transformsRequests: true,
      },
      { fetch: fetchSpy as typeof globalThis.fetch, resolveResource },
    )
    const bucket = await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 0, zoom: 0 })

    expect(bucket.shapes).not.toBeNull()
    expect(resolveResource.mock.calls.map(([request]) => [request.url, request.kind])).toEqual([
      ['offline://tiles.json', 'Source'],
      ['https://maps.test/0/0/0.pbf', 'Tile'],
    ])
    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual(['https://cdn.test/0/0/0.pbf'])
  })
})

describe('MapStyleOverlay style changes', () => {
  it('redraws only the regions drawing a feature whose slot colour changed, without processing tiles', async () => {
    const { mapStyle, overlay } = await setUp()

    // Feature keys are opaque to the overlay: emit one directly, as setFeatureState would
    ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: 'hot', state: { hover: true } })
    await overlay.settle()
    expect(overlay.sentStates).toEqual([[{ key: 'hot', state: { hover: true } }]])
    expect(overlay.processed).toEqual([])
    expect(overlay.drawnRegions).toEqual([tileCenter.join('_')])
  })

  it('processes again the tiles of a feature whose state changes geometry', async () => {
    const { mapStyle, overlay } = await setUp()

    ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: 'wide', state: { selected: true } })
    await overlay.settle()
    expect(overlay.processed).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 3, z: 2, zoom: 2 })])
    expect(overlay.drawnRegions).toEqual([farAway.join('_')])
  })

  it('forgets feature-state changes that no tile in flight can have missed', async () => {
    const { mapStyle, overlay } = await setUp()

    for (let id = 0; id < 50; id++) {
      ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: `feature ${id}`, state: { hover: true } })
    }

    await overlay.settle()
    expect((overlay as unknown as { featureStateChangedAt: Map<string, number> }).featureStateChangedAt.size).toBe(0)
  })

  it('sends a burst of style changes as one message and processes again only the rebuilt source', async () => {
    const { mapStyle, overlay } = await setUp()

    mapStyle.addLayer({ id: 'roads', type: 'line', source: 'other', 'source-layer': 'roads' })
    mapStyle.setPaintProperty('roads', 'line-color', '#ff0000')
    overlay.rebuiltSources = ['other']
    await overlay.settle()
    expect(overlay.sentCommands).toHaveLength(1)
    expect(overlay.sentCommands[0]!.map(command => command.command)).toEqual(['addLayer', 'setPaintProperty'])
    expect(overlay.processed.every(key => key.endsWith('/other'))).toBe(true)
    expect(overlay.processed.length).toBeGreaterThan(0)
    expect(new Set(overlay.drawnRegions)).toEqual(new Set([tileCenter.join('_'), farAway.join('_')]))
  })
})

describe('MapStyleOverlay feature queries (1 of 3)', () => {
  it('asks the worker about the tiles drawn under the point, at the drawn zoom, with a ring for labels', async () => {
    const { overlay, rendered } = await setUpOfMapstyleoverlayFeatureQueries()

    await overlay.queryRenderedFeatures([{ x: 0.56, y: 0.56 }], { layers: ['roads'], tolerancePixels: 3 })
    const query = rendered.mock.calls[0]![0]

    expect(query.layers).toEqual(['roads'])
    expect(query.tolerancePixels).toBe(3)
    const covered = query.tiles.filter(tile => !tile.labelsOnly)

    expect(covered).toEqual([
      { sourceId: 'base', x: 2, y: 1, z: 2, zoom: 2, column: 2, labelsOnly: false },
      { sourceId: 'other', x: 2, y: 1, z: 2, zoom: 2, column: 2, labelsOnly: false },
    ])
    expect(query.tiles.filter(tile => tile.labelsOnly && tile.sourceId === 'base')).toHaveLength(8)
  })

  it('answers nothing where no texture is drawn, without asking the worker', async () => {
    const { overlay, rendered } = await setUpOfMapstyleoverlayFeatureQueries()

    expect(await overlay.queryRenderedFeatures([{ x: 0.9, y: 0.9 }])).toEqual([])
    expect(rendered).not.toHaveBeenCalled()
  })

  it('wraps columns of a box crossing the antimeridian, keeping them unwrapped for the geometry', async () => {
    const { overlay, rendered } = await setUpOfMapstyleoverlayFeatureQueries()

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
    const { overlay, rendered } = await setUpOfMapstyleoverlayFeatureQueries()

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
