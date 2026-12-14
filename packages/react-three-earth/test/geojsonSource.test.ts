import type { FeatureCollection } from 'geojson'
import { describe, expect, it } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { GeoJsonSource } from '../src/vector/GeoJsonSource.js'
import { MapStyle } from '../src/vector/MapStyle.js'
import { applyStyleCommand, copyStyleDocument } from '../src/vector/worker/styleDocument.js'
import type { StyleCommand } from '../src/vector/worker/types.js'
import { collection, point, route, loadRouteSource } from './helpers/geojsonFixtures.js'

describe('GeoJSON in the style document, setting and diffing data', () => {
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

describe('GeoJSON in the style document, cluster queries and feature state', () => {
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

describe('GeoJsonSource, replacing, updating and hiding', () => {
  it('replaces a style source of the same id, its layers still reading it, and maps options to MapLibre names', async () => {
    const source = await loadRouteSource()
    const geoJson = new GeoJsonSource({ id: 'route', data: collection(route), lineMetrics: true, clusterRadiusPixels: 30, bufferPixels: 64, maximumZoom: 12 })

    source.addGeoJsonSource(geoJson)
    expect(source.getSource('route')).toMatchObject({ type: 'geojson', lineMetrics: true, clusterRadius: 30, buffer: 64, maxzoom: 12 })
    expect(source.getLayerIds()).toEqual(['route-line'])
  })

  it('sends a new data object with setData and other option changes as a replaced source', async () => {
    const source = await loadRouteSource()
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
    const source = await loadRouteSource()
    const geoJson = new GeoJsonSource({ id: 'route', data: collection(point(1, 0, 0)) })

    geoJson.addTo(source)
    geoJson.updateData({ add: [point(2, 1, 1)] })
    expect((geoJson.data as FeatureCollection).features.map(feature => feature.id)).toEqual([1, 2])
    expect(() => new GeoJsonSource({ id: 'remote', data: 'a.geojson' }).updateData({ remove: [1] })).toThrow(/loads its data from a URL/)
  })

  it('hides features in the style source, keeping them in its data, and carries the ids into a replaced source', async () => {
    const source = await loadRouteSource()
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

describe('GeoJsonSource, surviving style changes', () => {
  it('keeps updateData changes when only other options change', async () => {
    const source = await loadRouteSource()
    const data = collection(point(1, 0, 0))
    const geoJson = new GeoJsonSource({ id: 'route', data })

    geoJson.addTo(source)
    geoJson.updateData({ add: [point(2, 1, 1)] })
    // A React re-render passes the same data object again
    geoJson.update({ id: 'route', data })
    geoJson.update({ id: 'route', data, cluster: true })
    const ids = (source.getSource('route') as { data: FeatureCollection }).data.features.map(feature => feature.id)

    expect(ids).toEqual([1, 2])
    expect(data.features).toHaveLength(1) // the app's object is unchanged
    // A diff naming no feature throws to the caller and changes nothing
    expect(() => geoJson.updateData({ update: [{ id: 9, newGeometry: { type: 'Point', coordinates: [0, 0] } }] })).toThrow(/no feature with id 9/)
    expect((geoJson.data as FeatureCollection).features).toHaveLength(2)
  })

  it('removes a source added while the style still loads, once it has loaded', async () => {
    const source = new MapStyleSource({ style: { version: 8, sources: {}, layers: [] }, baseUrl: 'https://maps.test/' })
    const geoJson = new GeoJsonSource({ id: 'early', data: collection() })

    geoJson.addTo(source)
    geoJson.remove()
    await source.getMapStyle().load()
    await Promise.resolve()
    expect(source.getSource('early')).toBeUndefined()
  })

  it('survives setStyle, over the new style’s source of the same id', async () => {
    const source = await loadRouteSource()
    const data = collection(route)

    new GeoJsonSource({ id: 'route', data }).addTo(source)
    await source.setStyle({
      version: 8,
      sources: { route: { type: 'geojson', data: collection() } },
      layers: [{ id: 'route-line', type: 'line', source: 'route' }],
    })
    expect((source.getSource('route') as { data: FeatureCollection }).data.features).toHaveLength(1)
  })
})

describe('GeoJsonSource, removal and cluster queries', () => {
  it('removes its source once the layers reading it are gone, and keeps it while the style still reads it', async () => {
    const source = await loadRouteSource()
    const added = new GeoJsonSource({ id: 'extra', data: collection() })

    added.addTo(source)
    source.addLayer({ id: 'extra-dots', type: 'circle', source: 'extra' })
    // React unmounts the source before its layers: the removal waits for the end of the task
    added.remove()
    source.removeLayer('extra-dots')
    await Promise.resolve()
    expect(source.getSource('extra')).toBeUndefined()
    const replacing = new GeoJsonSource({ id: 'route', data: collection(route) })

    replacing.addTo(source)
    replacing.remove()
    await Promise.resolve()
    expect(source.getSource('route')).toBeDefined()
  })

  it('states the fix for cluster queries before it is added', async () => {
    await expect(new GeoJsonSource({ id: 'points', data: collection() }).getClusterExpansionZoom(1)).rejects.toThrow(/call addTo\(mapStyleSource\) first/)
  })
})
