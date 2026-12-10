import type { FeatureCollection } from 'geojson'
import { describe, expect, it } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { GeoJsonSource } from '../src/vector/GeoJsonSource.js'
import { point, collection, route, setUp } from './helpers/geojsonHelpers.js'

describe('GeoJsonSource (2 of 3)', () => {
  it('keeps updateData changes when only other options change', async () => {
    const source = await setUp()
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
    const source = await setUp()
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

describe('GeoJsonSource (3 of 3)', () => {
  it('removes its source once the layers reading it are gone, and keeps it while the style still reads it', async () => {
    const source = await setUp()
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
