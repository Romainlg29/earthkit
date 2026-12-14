import { describe, expect, it, vi } from 'vitest'

import { MapStyle } from '../src/vector/MapStyle.js'
import { StyleLayer } from '../src/vector/StyleLayer.js'
import { featureKey } from '../src/vector/worker/featureState.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import type { StyleCommand } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { baseStyle, loadedStyle, microtask } from './helpers/styleFixtures.js'

describe('MapStyle, changes before load and batching', () => {
  it('keeps changes made before load, applies them once loaded and reports those that fail', async () => {
    const mapStyle = new MapStyle({ style: baseStyle(), baseUrl: 'https://maps.test/' })
    const errors: Error[] = []

    mapStyle.addEventListener('error', ({ error }) => errors.push(error))
    mapStyle.setPaintProperty('roads', 'line-color', '#ffffff')
    mapStyle.removeLayer('nope')
    mapStyle.setGlobalStateProperty('highlight', 'parks')
    mapStyle.setFeatureState({ source: 'base', sourceLayer: 'buildings', id: 7 }, { hover: true })
    await mapStyle.load()
    await microtask()
    const snapshot = mapStyle.snapshot()

    expect(snapshot.style.layers[2]!.paint!['line-color']).toBe('#ffffff')
    expect(snapshot.globalState).toEqual({ highlight: 'parks' })
    expect(snapshot.featureStates).toEqual([[featureKey('base', 'buildings', 7), { hover: true }]])
    expect(errors.map(error => error.message)).toEqual([expect.stringMatching(/no layer "nope"/)])
  })

  it('batches changes per microtask, numbered, and throws on a bad change once loaded', async () => {
    const { mapStyle, changes } = await loadedStyle()

    await microtask()
    changes.length = 0
    mapStyle.setPaintProperty('roads', 'line-color', '#ffffff')
    mapStyle.setLayerVisibility('parks', false)
    expect(() => mapStyle.setFilter('nope', null)).toThrow(/no layer "nope"/)
    expect(changes).toEqual([])
    await microtask()
    expect(changes.map(change => change.sequence)).toEqual([mapStyle.sequence - 1, mapStyle.sequence])
    expect(mapStyle.getLayoutProperty('parks', 'visibility')).toBe('none')
  })
})

describe('MapStyle, feature-state and setStyle diffs', () => {
  it('merges and removes feature-state as MapLibre does, and checks the feature', async () => {
    const { mapStyle, changes } = await loadedStyle()
    const building = { source: 'base', sourceLayer: 'buildings', id: 7 }

    mapStyle.setFeatureState(building, { hover: true })
    mapStyle.setFeatureState(building, { selected: 1 })
    mapStyle.setFeatureState(building, { selected: 1 }) // no change, nothing sent
    expect(mapStyle.getFeatureState({ ...building, id: '7' })).toEqual({ hover: true, selected: 1 })
    mapStyle.removeFeatureState(building, 'hover')
    expect(mapStyle.getFeatureState(building)).toEqual({ selected: 1 })
    mapStyle.setFeatureState({ ...building, id: 8 }, { hover: true })
    mapStyle.removeFeatureState({ source: 'base', sourceLayer: 'buildings' })
    expect(mapStyle.getFeatureState(building)).toEqual({})
    expect(() => mapStyle.setFeatureState({ source: 'base', id: 1 }, {})).toThrow(/sourceLayer/)
    expect(() => mapStyle.setFeatureState({ source: 'nope', sourceLayer: 'x', id: 1 }, {})).toThrow(/no source "nope"/)
    await microtask()
    const states = changes.flatMap(({ change }) => (change.type === 'featureState' ? [[change.key.split('\u001F')[2], change.state]] : []))

    expect(states).toEqual([
      ['7', { hover: true }],
      ['7', { hover: true, selected: 1 }],
      ['7', { selected: 1 }],
      ['8', { hover: true }],
      ['7', null],
      ['8', null],
    ])
  })

  it('diffs setStyle into commands, keeping StyleLayer layers, and reloads for changes commands cannot express', async () => {
    const { mapStyle, changes, commands } = await loadedStyle()
    const highlight = new StyleLayer({
      id: 'highlight',
      type: 'line',
      source: 'base',
      sourceLayer: 'roads',
      paint: { 'line-color': '#ff00ff' },
      beforeId: 'parks',
    })

    highlight.addTo({ getMapStyle: () => mapStyle })
    await microtask()
    changes.length = 0
    const next = baseStyle()

    next.layers[2]!.paint!['line-color'] = '#ffffff'
    await mapStyle.setStyle(next)
    await microtask()
    expect(commands()).toEqual([{ command: 'setPaintProperty', args: ['roads', 'line-color', '#ffffff'] }])
    expect(mapStyle.getLayerIds()).toEqual(['background', 'buildings', 'roads', 'highlight', 'parks'])
    changes.length = 0
    await mapStyle.setStyle({ ...next, glyphs: 'https://fonts.test/{fontstack}/{range}.pbf' })
    await microtask()
    expect(changes.map(({ change }) => change.type)).toEqual(['reload'])
    expect(mapStyle.getStyle()!.glyphs).toBe('https://fonts.test/{fontstack}/{range}.pbf')
    expect(mapStyle.getLayerIds()).toContain('highlight')
  })
})

describe('MapStyle, copies, metadata and changes during setStyle', () => {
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

describe('MapStyle, the first load', () => {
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

describe('MapStyle, StyleLayer updates and request rewriting', () => {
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
