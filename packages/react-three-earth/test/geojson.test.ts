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
import { point, collection, square, route, createProcessor, clusterIdAt, colors } from './helpers/geojsonHelpers.js'

describe('GeoJSON data helpers (1 of 2)', () => {
  it('applies a diff in MapLibre order: removeAll, remove, add, update', () => {
    const features = [point(1, 0, 0, { name: 'a' }), point(2, 1, 1, { name: 'b', speed: 3 })]
    const applied = applyGeoJsonDiff(
      features,
      {
        remove: [1],
        add: [point(3, 2, 2)],
        update: [
          { id: 2, newGeometry: { type: 'Point', coordinates: [5, 5] }, removeProperties: ['speed'], addOrUpdateProperties: [{ key: 'name', value: 'c' }] },
        ],
      },
      undefined,
      'test',
    )

    expect(applied.features.map(feature => feature.id)).toEqual([2, 3])
    expect(applied.features[0]!.properties).toEqual({ name: 'c' })
    expect((applied.features[0]!.geometry as { coordinates: number[] }).coordinates).toEqual([5, 5])
    expect(applied.before.map(feature => feature.id)).toEqual([1, 2])
    expect(applied.after.map(feature => feature.id)).toEqual([3, 2])
    // The input is not changed
    expect(features[1]!.properties).toEqual({ name: 'b', speed: 3 })
  })

  it('removes a very large list of features at once', () => {
    const features = Array.from({ length: 200_000 }, (_value, index) => point(index, 0, 0))
    const applied = applyGeoJsonDiff(features, { removeAll: true, add: [point('new', 1, 1)] }, undefined, 'test')

    expect(applied.before).toHaveLength(200_000)
    expect(applied.features.map(feature => feature.id)).toEqual(['new'])
  })

  it('chains diffs through the id index of the previous result without changing earlier lists', () => {
    const first = applyGeoJsonDiff([point(1, 0, 0)], { add: [point(2, 1, 1)] }, undefined, 'points').features
    const second = applyGeoJsonDiff(first, { remove: [1] }, undefined, 'points').features

    expect(first.map(feature => feature.id)).toEqual([1, 2])
    expect(second.map(feature => feature.id)).toEqual([2])
    // The first list's index went to the second diff: a diff on the first list again starts from its own features
    expect(applyGeoJsonDiff(first, { remove: [2] }, undefined, 'points').features.map(feature => feature.id)).toEqual([1])
    expect(applyGeoJsonDiff(second, { add: [point(3, 2, 2)] }, undefined, 'points').features.map(feature => feature.id)).toEqual([2, 3])
    // A list changed in place is indexed again
    const third = applyGeoJsonDiff([point(1, 0, 0)], { add: [point(2, 1, 1)] }, undefined, 'points').features

    third.push(point(4, 3, 3))
    expect(applyGeoJsonDiff(third, { remove: [1] }, undefined, 'points').features.map(feature => feature.id)).toEqual([2, 4])
  })

  it('matches features by the promoted property and states the fix for a missing id', () => {
    const features = [point('x', 0, 0, { code: 'A' })]

    expect(applyGeoJsonDiff(features, { remove: ['A'] }, 'code', 'test').features).toEqual([])
    expect(() => applyGeoJsonDiff([{ ...square, id: undefined }], { remove: [1] }, undefined, 'parks')).toThrow(/give every feature an `id`/)
    expect(() => applyGeoJsonDiff(features, { update: [{ id: 'nope' }] }, undefined, 'test')).toThrow(/no feature with id "nope"/)
  })
})

describe('GeoJSON data helpers (2 of 2)', () => {
  it('bounds features, and splits rectangles at the antimeridian', () => {
    expect(geoJsonBounds([square, route])).toEqual([-100, -20, 100, 20])
    const crossing: Feature = {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [170, 0],
          [190, 0],
        ],
      },
      properties: {},
    }
    const rectangles = featureRectangles([crossing])

    expect(rectangles).toHaveLength(2)
    expect(rectangles[0]!.maximumX).toBe(1)
    expect(rectangles[1]!.minimumX).toBe(0)
  })

  it('widens tiles by their buffer when matching changed areas, across the antimeridian too', () => {
    // A point just east of tile (1, 0, 1)'s west edge (x = 0.5) matches tile (0, 0, 1) only with a margin
    const area: MercatorRectangle[] = [{ minimumX: 0.501, minimumY: 0.75, maximumX: 0.501, maximumY: 0.75 }]

    expect(tileOverlapsWithMargin(0, 0, 1, area, 0)).toBe(false)
    expect(tileOverlapsWithMargin(0, 0, 1, area, 0.25)).toBe(true)
    const nearAntimeridian: MercatorRectangle[] = [{ minimumX: 0.999, minimumY: 0.75, maximumX: 1, maximumY: 0.751 }]

    expect(tileOverlapsWithMargin(0, 0, 1, nearAntimeridian, 0.25)).toBe(true)
  })
})

describe('GeoJSON sources in the worker (1 of 8)', () => {
  it('tiles polygons and lines, read by every layer of the source whatever its source-layer', async () => {
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(square, route) } }, [
      { id: 'parks', type: 'fill', source: 'shapes', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#00ff00' } },
      { id: 'routes', type: 'line', source: 'shapes', 'source-layer': 'ignored', paint: { 'line-color': '#ff0000', 'line-width': 4 } },
    ])

    expect(processor.summary.sources).toEqual([{ id: 'shapes', minimumZoom: 0, maximumZoom: 18 }])
    const bucket = await processor.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 })

    expect(colors(bucket)).toEqual(new Set(['0,255,0,255', '255,0,0,255']))
    // A tile far from the data (zoom 4, top-left corner) is empty
    const empty = await processor.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 4, zoom: 4 })

    expect(empty.shapes).toBeNull()
  })

  it('loads data from a URL through the style fetch, relative to the style', async () => {
    const processor = await createProcessor({ remote: { type: 'geojson', data: 'data/points.geojson' } }, [{ id: 'dots', type: 'circle', source: 'remote' }], {
      'https://maps.test/data/points.geojson': collection(point(1, 0, 0)),
    })
    const bucket = await processor.processTile({ sourceId: 'remote', x: 0, y: 0, z: 0, zoom: 0 })

    expect(bucket.shapes).not.toBeNull()
  })

  it('applies the source filter before tiling', async () => {
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(square, route), filter: ['==', ['get', 'kind'], 'park'] } }, [
      { id: 'all', type: 'line', source: 'shapes', paint: { 'line-color': '#ff0000' } },
    ])
    const bucket = await processor.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 })
    // Only the square's outline: its ring lies within 20° of the centre
    const positions = bucket.shapes!.positions

    for (let index = 0; index < positions.length; index += 2) expect(Math.abs(positions[index]! - 2048)).toBeLessThan(400)
  })

  it('promotes a property to the feature id for feature-state, with no source layer in the key', async () => {
    const processor = await createProcessor({ places: { type: 'geojson', data: collection(point('a', 0, 0, { code: 'P1' })), promoteId: 'code' } }, [
      {
        id: 'dots',
        type: 'circle',
        source: 'places',
        paint: { 'circle-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ff0000', '#0000ff'] },
      },
    ])
    const bucket = await processor.processTile({ sourceId: 'places', x: 0, y: 0, z: 0, zoom: 0 })

    expect(bucket.featureStateKeys).toEqual([featureKey('places', undefined, 'P1')])
  })
})

describe('GeoJSON sources in the worker (2 of 8)', () => {
  it('clusters points, with point_count, cluster properties and cluster queries', async () => {
    const data = collection(
      point(1, 10, 10, { seats: 2 }),
      point(2, 10.5, 10.2, { seats: 3 }),
      point(3, 10.2, 10.4, { seats: 5 }),
      point(4, -120, -40, { seats: 7 }),
    )
    const processor = await createProcessor(
      { stations: { type: 'geojson', data, cluster: true, clusterRadius: 50, clusterMaxZoom: 14, clusterProperties: { seats: ['+', ['get', 'seats']] } } },
      [{ id: 'clusters', type: 'circle', source: 'stations', filter: ['has', 'point_count'], paint: { 'circle-color': '#ff0000' } }],
    )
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
    const features = Array.from({ length: layer.length }, (_value, index) => layer.feature(index).properties)
    const cluster = features.find(properties => properties['cluster'] === true)!

    expect(cluster['point_count']).toBe(3)
    expect(cluster['seats']).toBe(10)
    expect(features.filter(properties => properties['cluster'] !== true)).toEqual([{ seats: 7 }])

    const clusterId = cluster['cluster_id'] as number
    const expansionZoom = (await processor.querySource('stations', { kind: 'clusterExpansionZoom', clusterId })) as number

    expect(expansionZoom).toBeGreaterThan(0)
    const leaves = (await processor.querySource('stations', { kind: 'clusterLeaves', clusterId, limit: Infinity, offset: 0 })) as Feature[]

    expect(leaves.map(leaf => leaf.id).sort()).toEqual([1, 2, 3])
    const children = (await processor.querySource('stations', { kind: 'clusterChildren', clusterId })) as Feature[]

    expect(children.length).toBeGreaterThan(0)
    await expect(processor.querySource('stations', { kind: 'clusterChildren', clusterId: 123456 })).rejects.toThrow(/has no cluster 123456/)
    // The circle layer only draws the cluster
    const bucket = await processor.processTile({ sourceId: 'stations', x: 0, y: 0, z: 0, zoom: 0 })

    expect(bucket.shapes).not.toBeNull()
  })
})

describe('GeoJSON sources in the worker (3 of 8)', () => {
  it('clusters each point of a MultiPoint, and widens changed areas by the cluster radius', async () => {
    const multi: Feature = {
      type: 'Feature',
      id: 'pair',
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [10, 10],
          [10.1, 10.1],
        ],
      },
      properties: {},
    }
    const processor = await createProcessor({ stations: { type: 'geojson', data: collection(multi), cluster: true, buffer: 0, clusterRadius: 200 } }, [
      { id: 'dots', type: 'circle', source: 'stations' },
    ])
    const leaves = (await processor.querySource('stations', {
      kind: 'clusterLeaves',
      clusterId: await clusterIdAt(processor),
      limit: Infinity,
      offset: 0,
    })) as Feature[]

    expect(leaves).toHaveLength(2)
    const result = await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['stations', collection()] }])

    expect(result.rebuiltAreas![0]!.marginTiles).toBe(200 / 512)
  })

  it('answers feature queries on its single layer, keyed for feature-state without a source layer', async () => {
    const processor = await createProcessor({ parks: { type: 'geojson', data: collection(square) } }, [{ id: 'park-fill', type: 'fill', source: 'parks' }])

    processor.applyFeatureStates([{ key: featureKey('parks', undefined, 'square'), state: { picked: true } }])
    const tile = { sourceId: 'parks', x: 0, y: 0, z: 0, zoom: 0, column: 0, labelsOnly: false }
    const hits = await processor.queryRenderedFeatures({ geometry: [{ x: 0.5, y: 0.5 }], tiles: [tile], layers: null, filter: null, tolerancePixels: 0 })

    expect(hits.map(hit => [hit.id, hit.layer.id, hit.state])).toEqual([['square', 'park-fill', { picked: true }]])
    const geometry = hits[0]!.geometry

    expect(geometry.type).toBe('Polygon')
    const ring = (geometry as { coordinates: number[][][] }).coordinates[0]!

    expect(Math.max(...ring.map(([longitude]) => longitude!))).toBeCloseTo(20, 1)
    const features = await processor.querySourceFeatures({
      sourceId: 'parks',
      sourceLayer: null,
      filter: ['==', ['get', 'kind'], 'park'],
      tiles: [{ x: 0, y: 0, z: 0 }],
    })

    expect(features.map(feature => feature.id)).toEqual(['square'])
  })
})

describe('GeoJSON sources in the worker (4 of 8)', () => {
  it('answers queries on a source no layer reads, and states the fix for an unclustered source', async () => {
    const processor = await createProcessor({ plain: { type: 'geojson', data: collection(point(1, 0, 0)) } }, [])

    await expect(processor.querySource('plain', { kind: 'clusterExpansionZoom', clusterId: 1 })).rejects.toThrow(/set `cluster: true`/)
    await expect(processor.querySource('missing', { kind: 'clusterExpansionZoom', clusterId: 1 })).rejects.toThrow(/no source "missing"/)
  })

  it('answers where tiles changed after setData: where the old and the new data lie', async () => {
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(point(1, -170, 0)) } }, [
      { id: 'dots', type: 'circle', source: 'shapes' },
    ])
    const result = await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['shapes', collection(point(1, 170, 0))] }])

    expect(result.rebuiltSources).toEqual([])
    expect(result.rebuiltAreas).toHaveLength(1)
    const [area] = result.rebuiltAreas!

    expect(area!.sourceId).toBe('shapes')
    expect(area!.marginTiles).toBe(0.25)
    const xs = area!.rectangles!.map(rectangle => rectangle.minimumX)

    expect(xs.some(x => x < 0.03)).toBe(true) // the old point, near 170° W
    expect(xs.some(x => x > 0.97)).toBe(true) // the new one, near 170° E
    // The new data is drawn: the tile around 170° E at zoom 4 has a circle, the old one's tile (170° W) has none
    expect((await processor.processTile({ sourceId: 'shapes', x: 15, y: 7, z: 4, zoom: 4 })).shapes).not.toBeNull()
    expect((await processor.processTile({ sourceId: 'shapes', x: 0, y: 7, z: 4, zoom: 4 })).shapes).toBeNull()
  })

  it('answers only the changed features’ areas after updateData, and the whole data when clustered', async () => {
    const data = collection(point(1, -150, 0), point(2, 150, 0))
    const plain = await createProcessor({ shapes: { type: 'geojson', data } }, [{ id: 'dots', type: 'circle', source: 'shapes' }])
    const command: StyleCommand = {
      command: 'updateGeoJSONSourceData',
      args: ['shapes', { update: [{ id: 2, newGeometry: { type: 'Point', coordinates: [140, 10] } }] }],
    }
    const result = await plain.applyCommands([command])
    const rectangles = result.rebuiltAreas![0]!.rectangles!

    expect(rectangles.length).toBe(2) // the point before and after its move
    expect(rectangles.every(rectangle => rectangle.minimumX > 0.8)).toBe(true)

    const clustered = await createProcessor({ shapes: { type: 'geojson', data, cluster: true } }, [{ id: 'dots', type: 'circle', source: 'shapes' }])
    const clusteredResult = await clustered.applyCommands([command])
    const box = clusteredResult.rebuiltAreas![0]!.rectangles!

    expect(box.some(rectangle => rectangle.minimumX < 0.1)).toBe(true) // clusters can move anywhere in the data
  })
})
