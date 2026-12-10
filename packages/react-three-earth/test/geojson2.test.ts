import type { Feature, FeatureCollection } from 'geojson'
import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { GeoJsonSource } from '../src/vector/GeoJsonSource.js'
import { MapStyle } from '../src/vector/MapStyle.js'
import { featureKey } from '../src/vector/worker/featureState.js'
import { applyGeoJsonDiff, featureRectangles, geoJsonBounds } from '../src/vector/worker/geoJsonData.js'
import { GEOJSON_LAYER } from '../src/vector/worker/geoJsonSource.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { tileOverlapsWithMargin } from '../src/vector/worker/rectangles.js'
import { applyStyleCommand, copyStyleDocument } from '../src/vector/worker/styleDocument.js'
import type { MercatorRectangle } from '../src/vector/worker/rectangles.js'
import type { StyleCommand, TileBucket } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { point, collection, route, createProcessor, colors, setUp } from './helpers/geojsonHelpers.js'

describe('GeoJSON sources in the worker (5 of 8)', () => {
  it('hides features by id without tiling again, redrawing only around them, and keeps them across a reload', async () => {
    const data = collection(point(1, -150, 0), point(2, 150, 0))
    const processor = await createProcessor({ shapes: { type: 'geojson', data } }, [{ id: 'dots', type: 'circle', source: 'shapes' }])
    const east = { sourceId: 'shapes', x: 14, y: 7, z: 4, zoom: 4 }

    expect((await processor.processTile(east)).shapes).not.toBeNull()
    const hide = await processor.applyCommands([{ command: 'setGeoJSONSourceHiddenFeatures', args: ['shapes', [2]] }])
    const rectangles = hide.rebuiltAreas![0]!.rectangles!

    expect(rectangles.length).toBe(1)
    expect(rectangles[0]!.minimumX).toBeGreaterThan(0.8) // around the hidden point only
    expect((await processor.processTile(east)).shapes).toBeNull()
    // An update of a hidden feature changes the data, and it stays hidden until shown
    await processor.applyCommands([
      { command: 'updateGeoJSONSourceData', args: ['shapes', { update: [{ id: 2, newGeometry: { type: 'Point', coordinates: [140, 10] } }] }] },
    ])
    expect((await processor.processTile(east)).shapes).toBeNull()
    await processor.applyCommands([{ command: 'setGeoJSONSourceHiddenFeatures', args: ['shapes', []] }])
    expect((await processor.processTile({ sourceId: 'shapes', x: 14, y: 7, z: 4, zoom: 4 })).shapes).not.toBeNull()
    // Promoted ids hide by their property
    const promoted = await createProcessor(
      { shapes: { type: 'geojson', data: collection(point('a', 0, 0, { code: 7 })), promoteId: 'code', hiddenFeatureIds: [7] } },
      [{ id: 'dots', type: 'circle', source: 'shapes' }],
    )

    expect((await promoted.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 })).shapes).toBeNull()
    // With generateId, tiles number features by index: the hidden one is found by its own id all the same
    const generated = await createProcessor(
      { shapes: { type: 'geojson', data: collection(point('west', -150, 0), point('east', 150, 0)), generateId: true, hiddenFeatureIds: ['east'] } },
      [{ id: 'dots', type: 'circle', source: 'shapes' }],
    )

    expect((await generated.processTile(east)).shapes).toBeNull()
    expect((await generated.processTile({ sourceId: 'shapes', x: 1, y: 7, z: 4, zoom: 4 })).shapes).not.toBeNull()
    await generated.applyCommands([{ command: 'updateGeoJSONSourceData', args: ['shapes', { remove: ['west'] }] }])
    expect((await generated.processTile(east)).shapes).toBeNull() // its index changed with the data
    // Clustered with generateId: unclustered points carry their index among the points
    const clustered = await createProcessor(
      {
        shapes: {
          type: 'geojson',
          data: collection(point('west', -150, 0), point('east', 150, 0)),
          cluster: true,
          generateId: true,
          hiddenFeatureIds: ['east'],
        },
      },
      [{ id: 'dots', type: 'circle', source: 'shapes' }],
    )

    expect((await clustered.processTile(east)).shapes).toBeNull()
    expect((await clustered.processTile({ sourceId: 'shapes', x: 1, y: 7, z: 4, zoom: 4 })).shapes).not.toBeNull()
  })
})

describe('GeoJSON sources in the worker (6 of 8)', () => {
  it('cuts only the changed features on updateData, over the base cut once, and cuts everything again past a share', async () => {
    const many = Array.from({ length: 300 }, (_value, index) => point(`p${index}`, -170 + index * 0.01, -60))
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(point(1, -150, 0), point(2, 150, 0), ...many), generateId: true } }, [
      { id: 'dots', type: 'circle', source: 'shapes' },
    ])
    const provider = (processor as unknown as { fetchers: Map<string, { base: object; overlay: Map<unknown, unknown> }> }).fetchers.get('shapes')!
    const base = provider.base
    const east = { sourceId: 'shapes', x: 14, y: 7, z: 4, zoom: 4 }
    const west = { sourceId: 'shapes', x: 1, y: 7, z: 4, zoom: 4 }

    // Point 2 moves from 150° E to 150° W, point 1 is removed, point 3 is added at 150° E
    await processor.applyCommands([
      {
        command: 'updateGeoJSONSourceData',
        args: ['shapes', { update: [{ id: 2, newGeometry: { type: 'Point', coordinates: [-150, 1] } }], remove: [1], add: [point(3, 150, 1)] }],
      },
    ])
    expect(provider.base).toBe(base) // not cut again
    expect(provider.overlay.size).toBe(2)
    const raw = processor as unknown as {
      getRawTile(
        source: string,
        x: number,
        y: number,
        z: number,
      ): Promise<{ layers: Record<string, { length: number; feature(index: number): { id: unknown } }> } | null>
    }
    const ids = async (tile: { x: number; y: number; z: number }) => {
      const layer = (await raw.getRawTile('shapes', tile.x, tile.y, tile.z))?.layers[GEOJSON_LAYER]

      return Array.from({ length: layer?.length ?? 0 }, (_value, index) => layer!.feature(index).id)
    }
    // One point on each side, each drawn once: the base's versions are left out, generated ids stay distinct
    const eastIds = await ids(east)
    const westIds = await ids(west)

    expect(eastIds).toHaveLength(1)
    expect(westIds).toHaveLength(1)
    expect(eastIds[0]).not.toBe(westIds[0])
    expect(eastIds[0]).toBe(302) // new: after the base's 302 features
    expect(westIds[0]).toBe(1) // changed: its index in the base, which stays
    // Changed again, ids stay where they were
    await processor.applyCommands([
      { command: 'updateGeoJSONSourceData', args: ['shapes', { update: [{ id: 2, newGeometry: { type: 'Point', coordinates: [-150, 2] } }] }] },
    ])
    expect(await ids(west)).toEqual([1])
    expect(await ids(east)).toEqual([302])
    // Hiding reaches the changed features too
    await processor.applyCommands([{ command: 'setGeoJSONSourceHiddenFeatures', args: ['shapes', [3]] }])
    expect(await ids(east)).toHaveLength(0)
    // Past the share (removed features count), the whole data is cut again, redrawing everywhere as generated ids move
    const result = await processor.applyCommands([{ command: 'updateGeoJSONSourceData', args: ['shapes', { remove: many.map(feature => feature.id!) }] }])

    expect(result.rebuiltAreas![0]!.rectangles).toBeNull()
    expect(provider.base).not.toBe(base)
    expect(provider.overlay.size).toBe(0)
    expect(await ids(east)).toHaveLength(0) // still hidden
    expect(await ids(west)).toHaveLength(1)
  })
})

describe('GeoJSON sources in the worker (7 of 8)', () => {
  it('keeps the previous data when a new URL fails, and reports it', async () => {
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(point(1, 0, 0)) } }, [
      { id: 'dots', type: 'circle', source: 'shapes' },
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['shapes', 'missing.geojson'] }])

    warn.mockRestore()
    expect(result.errors[0]).toMatch(/keeps the previous data/)
    expect((await processor.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 })).shapes).not.toBeNull()
  })

  it('colours lines along their length with line-gradient and lineMetrics, continuing across tiles', async () => {
    const processor = await createProcessor({ routes: { type: 'geojson', data: collection(route), lineMetrics: true } }, [
      {
        id: 'route',
        type: 'line',
        source: 'routes',
        paint: { 'line-width': 6, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#0000ff'] },
      },
    ])
    const whole = await processor.processTile({ sourceId: 'routes', x: 0, y: 0, z: 0, zoom: 0 })
    const wholeColors = [...colors(whole)].map(color => color.split(',').map(Number))

    expect(wholeColors.length).toBeGreaterThan(20)
    expect(wholeColors.some(([red, , blue]) => red! > 240 && blue! < 15)).toBe(true)
    expect(wholeColors.some(([red, , blue]) => blue! > 240 && red! < 15)).toBe(true)
    // At zoom 1, the west tile holds the first half and its buffer (up to 45° E: progress 0.725), the east tile the
    // rest from its buffer (from 45° W: progress 0.275): the colours continue across the tiles
    const blues = async (x: number) =>
      [...colors(await processor.processTile({ sourceId: 'routes', x, y: 0, z: 1, zoom: 1 }))].map(color => Number(color.split(',')[2]))
    const west = await blues(0)
    const east = await blues(1)

    expect(Math.min(...west)).toBeLessThan(5)
    expect(Math.max(...west)).toBeGreaterThan(175)
    expect(Math.max(...west)).toBeLessThan(195)
    expect(Math.min(...east)).toBeGreaterThan(60)
    expect(Math.min(...east)).toBeLessThan(80)
    expect(Math.max(...east)).toBeGreaterThan(250)
  })
})

describe('GeoJSON sources in the worker (8 of 8)', () => {
  it('draws a line-gradient layer with line-color when the source has no line metrics', async () => {
    const processor = await createProcessor({ routes: { type: 'geojson', data: collection(route) } }, [
      {
        id: 'route',
        type: 'line',
        source: 'routes',
        paint: { 'line-color': '#00ff00', 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#0000ff'] },
      },
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bucket = await processor.processTile({ sourceId: 'routes', x: 0, y: 0, z: 0, zoom: 0 })

    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/lineMetrics: true/))
    warn.mockRestore()
    expect(colors(bucket)).toEqual(new Set(['0,255,0,255']))
  })
})

describe('GeoJSON in the style document and MapStyle (1 of 2)', () => {
  it('sets and updates data in the document, and refuses updates to URL data with the fix', () => {
    const document = copyStyleDocument({
      version: 8,
      sources: { points: { type: 'geojson', data: collection(point(1, 0, 0)) }, remote: { type: 'geojson', data: 'a.geojson' } },
      layers: [],
    })

    applyStyleCommand(document, { command: 'updateGeoJSONSourceData', args: ['points', { add: [point(2, 1, 1)] }] })
    expect((document.sources['points']!['data'] as FeatureCollection).features.map(feature => feature.id)).toEqual([1, 2])
    applyStyleCommand(document, { command: 'setGeoJSONSourceData', args: ['points', collection()] })
    expect((document.sources['points']!['data'] as FeatureCollection).features).toEqual([])
    expect(() => applyStyleCommand(document, { command: 'updateGeoJSONSourceData', args: ['remote', { remove: [1] }] })).toThrow(/Fetch the GeoJSON in the app/)
    expect(() => applyStyleCommand(document, { command: 'setGeoJSONSourceData', args: ['nope', collection()] })).toThrow(/no source "nope"/)
  })

  it('keeps data by reference and diffs setStyle data changes into setGeoJSONSourceData', async () => {
    const data = collection(point(1, 0, 0))
    const style = new MapStyle({ style: { version: 8, sources: { points: { type: 'geojson', data } }, layers: [] }, baseUrl: 'https://maps.test/' })

    await style.load()
    const commands: StyleCommand[] = []

    style.subscribe(batch => commands.push(...batch.flatMap(({ change }) => (change.type === 'command' ? [change.command] : []))))
    const next = collection(point(2, 1, 1))

    style.setGeoJsonSourceData('points', next)
    await Promise.resolve()
    expect(commands[0]!.args[1]).toBe(next)
    await style.setStyle({ version: 8, sources: { points: { type: 'geojson', data: collection(point(3, 2, 2)) } }, layers: [] })
    await Promise.resolve()
    expect(commands.map(command => command.command)).toEqual(['setGeoJSONSourceData', 'setGeoJSONSourceData'])
  })
})

describe('GeoJSON in the style document and MapStyle (2 of 2)', () => {
  it('routes cluster queries to a renderer after the changes made before them, and after a pending setStyle', async () => {
    const style = new MapStyle({
      style: { version: 8, sources: { points: { type: 'geojson', data: collection() } }, layers: [] },
      baseUrl: 'https://maps.test/',
    })

    await style.load()
    const order: string[] = []

    style.subscribe(batch => order.push(...batch.map(({ change }) => (change.type === 'command' ? change.command.command : change.type))))
    style.attachSourceQueryHandler(() => {
      order.push('query')

      return Promise.resolve(7)
    })
    // The same task: the change reaches the renderers before the query does
    style.setGeoJsonSourceData('points', collection(point(1, 0, 0)))
    await expect(style.querySource('points', { kind: 'clusterExpansionZoom', clusterId: 1 })).resolves.toBe(7)
    expect(order).toEqual(['setGeoJSONSourceData', 'query'])

    // A setStyle in progress holds the data change: the query waits for both
    order.length = 0
    const restyled = style.setStyle({
      version: 8,
      sources: { points: { type: 'geojson', data: collection() } },
      layers: [{ id: 'dots', type: 'circle', source: 'points' }],
    })

    style.setGeoJsonSourceData('points', collection(point(2, 0, 0)))
    const answer = style.querySource('points', { kind: 'clusterExpansionZoom', clusterId: 1 })

    await restyled
    await answer
    expect(order.at(-1)).toBe('query')
    expect(order.indexOf('setGeoJSONSourceData')).toBeLessThan(order.indexOf('query'))
    await expect(style.querySource('nope', { kind: 'clusterExpansionZoom', clusterId: 1 })).rejects.toThrow(/no source "nope"/)
  })

  it('keys a geojson feature’s state without a source layer, whatever the app passes', async () => {
    const style = new MapStyle({
      style: { version: 8, sources: { points: { type: 'geojson', data: collection(point(1, 0, 0)) } }, layers: [] },
      baseUrl: 'https://maps.test/',
    })

    await style.load()
    style.setFeatureState({ source: 'points', sourceLayer: 'whatever', id: 1 }, { hover: true })
    expect(style.getFeatureState({ source: 'points', id: 1 })).toEqual({ hover: true })
    style.removeFeatureState({ source: 'points', sourceLayer: 'other' })
    expect(style.getFeatureState({ source: 'points', id: 1 })).toEqual({})
  })
})

describe('GeoJsonSource (1 of 3)', () => {
  it('replaces a style source of the same id, its layers still reading it, and maps options to MapLibre names', async () => {
    const source = await setUp()
    const geoJson = new GeoJsonSource({ id: 'route', data: collection(route), lineMetrics: true, clusterRadiusPixels: 30, bufferPixels: 64, maximumZoom: 12 })

    source.addGeoJsonSource(geoJson)
    expect(source.getSource('route')).toMatchObject({ type: 'geojson', lineMetrics: true, clusterRadius: 30, buffer: 64, maxzoom: 12 })
    expect(source.getLayerIds()).toEqual(['route-line'])
  })

  it('sends a new data object with setData and other option changes as a replaced source', async () => {
    const source = await setUp()
    const commands: string[] = []

    source.getMapStyle().subscribe(batch => commands.push(...batch.map(({ change }) => (change.type === 'command' ? change.command.command : change.type))))
    const data = collection(route)
    const geoJson = new GeoJsonSource({ id: 'route', data })

    geoJson.addTo(source)
    geoJson.update({ id: 'route', data })
    geoJson.update({ id: 'route', data: collection() })
    geoJson.update({ id: 'route', data: collection(), cluster: true })
    await Promise.resolve()
    expect(commands).toEqual(['setSource', 'setGeoJSONSourceData', 'setSource'])
  })

  it('folds updateData into its data, so adding it again keeps the changes', async () => {
    const source = await setUp()
    const geoJson = new GeoJsonSource({ id: 'route', data: collection(point(1, 0, 0)) })

    geoJson.addTo(source)
    geoJson.updateData({ add: [point(2, 1, 1)] })
    expect((geoJson.data as FeatureCollection).features.map(feature => feature.id)).toEqual([1, 2])
    expect(() => new GeoJsonSource({ id: 'remote', data: 'a.geojson' }).updateData({ remove: [1] })).toThrow(/loads its data from a URL/)
  })

  it('hides features in the style source, keeping them in its data, and carries the ids into a replaced source', async () => {
    const source = await setUp()
    const commands: string[] = []

    source.getMapStyle().subscribe(batch => commands.push(...batch.map(({ change }) => (change.type === 'command' ? change.command.command : change.type))))
    const geoJson = new GeoJsonSource({ id: 'route', data: collection(point(1, 0, 0), point(2, 1, 1)) })

    geoJson.addTo(source)
    geoJson.setHiddenFeatureIds([2])
    geoJson.setHiddenFeatureIds([2])
    expect(source.getSource('route')).toMatchObject({ hiddenFeatureIds: [2] })
    expect((geoJson.data as FeatureCollection).features).toHaveLength(2)
    geoJson.update({ id: 'route', data: geoJson.data, cluster: true })
    expect(source.getSource('route')).toMatchObject({ hiddenFeatureIds: [2], cluster: true })
    geoJson.setHiddenFeatureIds([])
    expect(source.getSource('route')).not.toHaveProperty('hiddenFeatureIds')
    await Promise.resolve()
    expect(commands).toEqual(['setSource', 'setGeoJSONSourceHiddenFeatures', 'setSource', 'setGeoJSONSourceHiddenFeatures'])
  })
})
