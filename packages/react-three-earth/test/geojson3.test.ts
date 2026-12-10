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
