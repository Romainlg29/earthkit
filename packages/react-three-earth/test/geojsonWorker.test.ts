import type { Feature } from 'geojson'
import { describe, expect, it, vi } from 'vitest'

import { featureKey } from '../src/vector/worker/featureState.js'
import { GEOJSON_LAYER } from '../src/vector/worker/geoJsonSource.js'
import type { StyleCommand } from '../src/vector/worker/types.js'
import { clusterIdAt, collection, colors, createProcessor, point, route, square } from './helpers/geojsonFixtures.js'

describe('GeoJSON sources in the worker, tiling and loading', () => {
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

describe('GeoJSON sources in the worker, clusters', () => {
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
        rawTiles: {
          getTile(tile: {
            sourceId: string
            x: number
            y: number
            z: number
          }): Promise<{ layers: Record<string, { length: number; feature(index: number): { properties: Record<string, unknown> } }> } | null>
        }
      }
    ).rawTiles.getTile({ sourceId: 'stations', x: 0, y: 0, z: 0 })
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

describe('GeoJSON sources in the worker, cluster and feature queries', () => {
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

describe('GeoJSON sources in the worker, changed areas after setData and updateData', () => {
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

describe('GeoJSON sources in the worker, hiding features', () => {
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

describe('GeoJSON sources in the worker, cutting changed features', () => {
  it('cuts only the changed features on updateData, over the base cut once, and cuts everything again past a share', async () => {
    const many = Array.from({ length: 300 }, (_value, index) => point(`p${index}`, -170 + index * 0.01, -60))
    const processor = await createProcessor({ shapes: { type: 'geojson', data: collection(point(1, -150, 0), point(2, 150, 0), ...many), generateId: true } }, [
      { id: 'dots', type: 'circle', source: 'shapes' },
    ])
    const provider = (processor as unknown as { state: { fetchers: Map<string, { base: object; overlay: Map<unknown, unknown> }> } }).state.fetchers.get(
      'shapes',
    )!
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
    const raw = (
      processor as unknown as {
        rawTiles: {
          getTile(tile: {
            sourceId: string
            x: number
            y: number
            z: number
          }): Promise<{ layers: Record<string, { length: number; feature(index: number): { id: unknown } }> } | null>
        }
      }
    ).rawTiles
    const ids = async (tile: { x: number; y: number; z: number }) => {
      const layer = (await raw.getTile({ sourceId: 'shapes', x: tile.x, y: tile.y, z: tile.z }))?.layers[GEOJSON_LAYER]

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

describe('GeoJSON sources in the worker, failing URLs and line gradients', () => {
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

describe('GeoJSON sources in the worker, line-gradient with line-color', () => {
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
