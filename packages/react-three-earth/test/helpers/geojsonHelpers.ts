import type { Feature, FeatureCollection } from 'geojson'
import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../../src/core/sources.js'
import { GeoJsonSource } from '../../src/vector/GeoJsonSource.js'
import { MapStyle } from '../../src/vector/MapStyle.js'
import { featureKey } from '../../src/vector/worker/featureState.js'
import { applyGeoJsonDiff, featureRectangles, geoJsonBounds } from '../../src/vector/worker/geoJsonData.js'
import { GEOJSON_LAYER } from '../../src/vector/worker/geoJsonSource.js'
import { MapStyleProcessor } from '../../src/vector/worker/MapStyleProcessor.js'
import { tileOverlapsWithMargin } from '../../src/vector/worker/rectangles.js'
import { applyStyleCommand, copyStyleDocument } from '../../src/vector/worker/styleDocument.js'
import type { MercatorRectangle } from '../../src/vector/worker/rectangles.js'
import type { StyleCommand, TileBucket } from '../../src/vector/worker/types.js'
import { createFakeFetch } from './encodeArchives.js'

export const point = (id: string | number, longitude: number, latitude: number, properties: Record<string, unknown> = {}): Feature => ({
  type: 'Feature',
  id,
  geometry: { type: 'Point', coordinates: [longitude, latitude] },
  properties,
})
export const collection = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features })

export const square: Feature = {
  type: 'Feature',
  id: 'square',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-20, -20],
        [20, -20],
        [20, 20],
        [-20, 20],
        [-20, -20],
      ],
    ],
  },
  properties: { kind: 'park' },
}
export const route: Feature = {
  type: 'Feature',
  id: 'route',
  geometry: {
    type: 'LineString',
    coordinates: [
      [-100, 10],
      [100, 10],
    ],
  },
  properties: {},
}

export const createProcessor = (sources: Record<string, object>, layers: object[], files: Record<string, object> = {}) => {
  const { fetch } = createFakeFetch(files)

  return Promise.resolve(
    MapStyleProcessor.create(
      { style: { version: 8, sources, layers }, baseUrl: 'https://maps.test/', requestHeaders: {}, localFontFamily: 'sans-serif' },
      { fetch, drawLocalGlyph: () => null },
    ),
  )
}

/** The cluster_id of the first cluster in the source's zoom 0 tile. */
export const clusterIdAt = async (processor: MapStyleProcessor): Promise<number> => {
  const tile = await (
    processor as unknown as {
      getRawTile(
        source: string,
        x: number,
        y: number,
        z: number,
      ): Promise<{ layers: Record<string, { length: number; feature(index: number): { properties: Record<string, unknown> } }> } | null>
    }
  ).getRawTile('stations', 0, 0, 0)
  const layer = tile!.layers[GEOJSON_LAYER]!

  for (let index = 0; index < layer.length; index++) {
    const properties = layer.feature(index).properties

    if (properties['cluster'] === true) return properties['cluster_id'] as number
  }

  throw new Error('no cluster')
}

/** Distinct baked RGBA colours of a bucket's shape vertices. */
export const colors = (bucket: TileBucket): Set<string> => {
  const result = new Set<string>()
  const shapes = bucket.shapes!

  for (let vertex = 0; vertex < shapes.colors.length / 4; vertex++) result.add([...shapes.colors.subarray(vertex * 4, vertex * 4 + 4)].join(','))

  return result
}

export const setUp = async () => {
  const source = new MapStyleSource({
    style: { version: 8, sources: { route: { type: 'geojson', data: collection() } }, layers: [{ id: 'route-line', type: 'line', source: 'route' }] },
    baseUrl: 'https://maps.test/',
  })

  await source.getMapStyle().load()

  return source
}
