import { diff } from '@maplibre/maplibre-gl-style-spec'
import type { FeatureCollection, Geometry } from 'geojson'
import { describe, expect, it } from 'vitest'

import { toGeoJsonData, toPostedData } from '../src/vector/shapes/sourceData.js'
import { ShapeTable } from '../src/vector/ShapeTable.js'
import { styleDiffCommands } from '../src/vector/styleDocumentHelpers.js'
import { featureKey } from '../src/vector/worker/featureState.js'
import { GeoJsonTileSource } from '../src/vector/worker/geoJsonSource.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { ringClip } from '../src/vector/worker/table/clipRing.js'
import { propertyReferences } from '../src/vector/worker/propertyReferences.js'
import type { TileBucket } from '../src/vector/worker/types.js'

const data: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 1,
      properties: { code: 'a', kind: 'park', note: 'unused' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-60, -40],
            [20, -40],
            [20, 40],
            [-60, 40],
            [-60, -40],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 2,
      properties: { code: 'b', kind: 'lake', note: 'unused' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [40, 0],
            [80, 0],
            [80, 50],
            [40, 50],
            [40, 0],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 3,
      properties: { code: 'c', kind: 'road' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-120, -10],
          [120, 30],
        ],
      },
    },
  ],
}

const table = (): ShapeTable => ShapeTable.fromGeoJson(data)

const style = (source: unknown, extra: object = {}): object => ({
  version: 8,
  sources: { shapes: { type: 'geojson', data: source, ...extra } },
  layers: [
    {
      id: 'areas',
      type: 'fill',
      source: 'shapes',
      filter: ['!=', ['get', 'kind'], 'road'],
      paint: {
        'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ff0000', ['match', ['get', 'kind'], 'park', '#00ff00', '#0000ff']],
      },
    },
    { id: 'roads', type: 'line', source: 'shapes', filter: ['==', ['get', 'kind'], 'road'], paint: { 'line-width': 4 } },
  ],
})

const create = (source: unknown, extra: object = {}, options: object = {}): Promise<MapStyleProcessor> =>
  MapStyleProcessor.create(
    {
      style: style(source, extra),
      baseUrl: 'https://maps.test/',
      requestHeaders: {},
      localFontFamily: 'sans-serif',
      ...options,
    },
    { fetch: () => Promise.reject(new Error('no network')) },
  )

const tile = { sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 }

const geometryOf = (bucket: TileBucket): unknown => {
  // Clusters are points: a fill or line layer draws nothing of them
  if (bucket.shapes === null) return null

  const { positions, colors, indices } = bucket.shapes

  return { positions: Array.from(positions, Math.round), colors: [...colors], indices: [...indices] }
}

const sources = async (processor: MapStyleProcessor): Promise<unknown[]> => {
  const features = await processor.querySourceFeatures({ sourceId: 'shapes', sourceLayer: null, tiles: [tile] } as never)

  return features.map(({ id, properties, state }) => ({ id, properties, state }))
}

describe('a ShapeTable as GeoJSON source data', () => {
  it.each([
    ['the table', table],
    ['the form the worker receives', () => structuredClone(toPostedData(table()))],
  ])('draws %s as it draws the objects', async (_name, source) => {
    const objects = await create(data)
    const tables = await create(source())

    expect(geometryOf(await tables.processTile(tile))).toStrictEqual(geometryOf(await objects.processTile(tile)))
    expect(await sources(tables)).toStrictEqual(await sources(objects))
  })

  it('answers source features with every property, though the layers read one', async () => {
    const processor = await create(table())

    await processor.processTile(tile)

    expect(await sources(processor)).toContainEqual({
      id: 1,
      properties: { code: 'a', kind: 'park', note: 'unused' },
      state: {},
    })
  })

  it('keeps feature-state by promoted id', async () => {
    const objects = await create(data, { promoteId: 'code' })
    const tables = await create(table(), { promoteId: 'code' })

    for (const processor of [objects, tables]) {
      processor.applyFeatureStates([{ key: featureKey('shapes', undefined, 'a'), state: { hover: true } }])
    }

    expect(await sources(tables)).toContainEqual(expect.objectContaining({ id: 'a', state: { hover: true } }))
    expect(await sources(tables)).toStrictEqual(await sources(objects))
    expect(geometryOf(await tables.processTile(tile))).toStrictEqual(geometryOf(await objects.processTile(tile)))
  })
})

describe('source options over a ShapeTable', () => {
  it.each([
    ['hidden features', { hiddenFeatureIds: [1] }],
    ['hidden promoted ids', { hiddenFeatureIds: ['b'], promoteId: 'code' }],
    ['generated ids and a filter', { generateId: true, filter: ['!=', ['get', 'code'], 'a'] }],
    ['clusters', { cluster: true }],
    ['line metrics', { lineMetrics: true }],
  ])('draws %s as with objects', async (_name, extra) => {
    const objects = await create(data, extra)
    const tables = await create(table(), extra)

    expect(geometryOf(await tables.processTile(tile))).toStrictEqual(geometryOf(await objects.processTile(tile)))
    expect(await sources(tables)).toStrictEqual(await sources(objects))
  })

  it('applies hidden features and updates after loading', async () => {
    const objects = await create(data)
    const tables = await create(table())
    const commands = [
      [{ command: 'setGeoJSONSourceHiddenFeatures', args: ['shapes', [2]] }],
      [{ command: 'updateGeoJSONSourceData', args: ['shapes', { remove: [1] }] }],
      [{ command: 'setGeoJSONSourceData', args: ['shapes', toPostedData(table())] }],
    ]

    for (const batch of commands) {
      const expected = batch[0]!.command === 'setGeoJSONSourceData' ? [{ ...batch[0]!, args: ['shapes', data] }] : batch

      expect((await objects.applyCommands(expected as never)).errors).toStrictEqual([])
      expect((await tables.applyCommands(batch as never)).errors).toStrictEqual([])
      expect(geometryOf(await tables.processTile(tile))).toStrictEqual(geometryOf(await objects.processTile(tile)))
    }
  })

  it('finds the features under a point', async () => {
    const processor = await create(table())
    const hits = await processor.queryRenderedFeatures({
      tiles: [{ ...tile, column: 0, labelsOnly: false, buildings: 'none' }],
      geometry: [{ x: 0.45, y: 0.48 }],
      tolerancePixels: 3,
      layers: null,
      filter: null,
    } as never)

    expect(hits.map(hit => hit.properties)).toStrictEqual([{ code: 'a', kind: 'park', note: 'unused' }])
  })
})

describe('thin and filtered shapes of a ShapeTable', () => {
  const context = { fetch: () => Promise.reject(new Error('no network')), baseUrl: 'https://maps.test/' }
  const sourceOf = (source: unknown, extra: object = {}): Promise<GeoJsonTileSource> =>
    GeoJsonTileSource.create('s', { type: 'geojson', data: source as never, ...extra }, context as never)
  const ringsOf = async (source: GeoJsonTileSource, x = 0, y = 0, z = 0): Promise<unknown> => {
    const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

    return Array.from({ length: layer?.length ?? 0 }, (_unused, i) => layer!.feature(i).loadGeometry())
  }

  it('keeps the outline of a polygon thinner than a tile unit', async () => {
    const strip = {
      type: 'Polygon',
      coordinates: [
        [
          [2, 48.85],
          [3, 48.85],
          [3, 48.85002],
          [2, 48.85002],
          [2, 48.85],
        ],
      ],
    }
    const table = await sourceOf(ShapeTable.fromGeoJson(strip as never, { precision: 'full' }))

    expect(await ringsOf(table, 259, 176, 9)).toStrictEqual(await ringsOf(await sourceOf(strip), 259, 176, 9))
    expect(await ringsOf(table, 259, 176, 9)).toHaveLength(1)
  })

  it.each([
    ['GeoJSON', () => data],
    ['a table', table],
  ])('keeps what a source holding %s draws when new data cannot be tiled', async (_name, held) => {
    const source = await sourceOf(held())
    const before = await ringsOf(source)
    const bad = { type: 'Feature', properties: {}, geometry: { type: 'Polygone', coordinates: [[[0, 0]]] } }

    await expect(source.setData(bad as never)).rejects.toThrow()
    expect(await ringsOf(source)).toStrictEqual(before)
  })

  it('covers only what the source filter keeps', async () => {
    const extra = { filter: ['==', ['get', 'code'], 'b'] }
    const objects = await sourceOf(data, extra)
    const tables = await sourceOf(table(), extra)

    for (const hidden of [['a', 'b'], [1, 2], []]) {
      expect(await tables.setHiddenFeatures(hidden)).toStrictEqual(await objects.setHiddenFeatures(hidden))
    }

    expect(await ringsOf(tables)).toStrictEqual(await ringsOf(objects))
    expect(await tables.setData(data)).toStrictEqual(await objects.setData(data))
  })

  it('converts a table once for the readers of one turn', () => {
    const shared = table()

    expect(toGeoJsonData(shared)).toBe(toGeoJsonData(toPostedData(shared)))
    expect(toGeoJsonData(shared)).toStrictEqual(shared.toGeoJson())
  })
})

describe('a ShapeTable through a style diff', () => {
  it('is compared by identity, and sent whole when it changes', () => {
    const first = table()
    const second = table()
    const current = style(first) as never

    expect(styleDiffCommands(current, style(first) as never, diff)).toStrictEqual([])

    const commands = styleDiffCommands(current, style(second) as never, diff)!

    expect(commands.map(({ command }) => command)).toStrictEqual(['setGeoJSONSourceData'])
    expect(commands[0]!.args[1]).toBe(second)
  })
})

describe('the properties a style reads', () => {
  it('names those of expressions and token strings', () => {
    const names = propertyReferences([['get', 'kind'], '{code} {note}'])!

    expect([...names]).toEqual(expect.arrayContaining(['kind', 'code', 'note']))
  })

  it('gives up when an expression reads any property', () => {
    expect(propertyReferences([['properties']])).toBeNull()
    expect(propertyReferences([['get', ['get', 'name']]])).toBeNull()
  })
})

describe('the scratch a cut leaves behind', () => {
  it('keeps no large buffer after a long ring', async () => {
    const count = 100_000
    const ring = Array.from({ length: count }, (_unused, i) => {
      const angle = (i / count) * 2 * Math.PI

      return [10 + 5 * Math.cos(angle), 45 + 3 * Math.sin(angle)]
    })

    ring.push(ring[0]!)

    const source = await GeoJsonTileSource.create('s', { type: 'geojson', data: ShapeTable.fromGeoJson({ type: 'Polygon', coordinates: [ring] }) as never }, {
      fetch: () => Promise.reject(new Error('no network')),
      baseUrl: 'https://maps.test/',
    } as never)

    // A tile the ring covers whole on one side, so both clips write most of it
    await source.loadTile(8, 5, 4)

    const { cutter } = (source as unknown as { table: { cutter: Record<string, { values: Float64Array }> } }).table
    const clipper = ringClip as unknown as { values: Float64Array }

    for (const holder of [cutter['span']!, cutter['horizontal']!, cutter['vertical']!, clipper]) {
      expect(holder.values.buffer.byteLength).toBeLessThanOrEqual(1 << 20)
    }
  })
})

/** Twice the area the tile's rings cover: holes count against their polygon. */
const coveredArea = (rings: Array<Array<{ x: number; y: number }>>): number => {
  let area = 0

  for (const ring of rings) {
    for (const [at, { x, y }] of ring.entries()) {
      const next = ring[(at + 1) % ring.length]!

      area += x * next.y - next.x * y
    }
  }

  return Math.abs(area)
}

const sourceOf = (geometry: Geometry, precision: 'centimeter' | 'full' = 'centimeter'): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: ShapeTable.fromGeoJson(geometry, { precision }) as never }, {
    fetch: () => Promise.reject(new Error('no network')),
    baseUrl: 'https://maps.test/',
  } as never)

/** The area covered in every tile over the shapes below, some of them fully inside. */
const areasOf = async (source: GeoJsonTileSource): Promise<number[]> => {
  const found: number[] = []

  for (let x = 16; x <= 18; x++) {
    for (let y = 8; y <= 12; y++) {
      const layer = (await source.loadTile(x, y, 5))?.layers['_geojsonTileLayer']

      found.push(layer === undefined ? 0 : coveredArea(layer.feature(0).loadGeometry()))
    }
  }

  return found
}

const corners = [
  [2, 40],
  [30, 40],
  [30, 60],
  [2, 60],
]

const hole = [
  [14, 48],
  [14, 52],
  [18, 52],
  [18, 48],
]

const startingAt = (ring: number[][], index: number) => [...ring.slice(index), ...ring.slice(0, index)]
const closed = (ring: number[][]) => [...ring, ring[0]!]

describe('polygons whose rings are left open', () => {
  it.each([0, 1, 2, 3])('fill what closed ones do, starting at corner %i', async index => {
    for (const outer of [corners, [...corners].reverse()]) {
      const ring = startingAt(outer, index)
      const inner = startingAt(hole, index)
      const expected = await areasOf(await sourceOf({ type: 'Polygon', coordinates: [closed(ring), closed(inner)] }))

      expect(Math.max(...expected)).toBeGreaterThan(0)
      expect(await areasOf(await sourceOf({ type: 'Polygon', coordinates: [ring, inner] }))).toStrictEqual(expected)
    }
  })

  it('fill what closed ones do in a long MultiPolygon at full precision', async () => {
    // Seven tenths of an ellipse: the closing segment crosses whole tiles
    const arc = Array.from({ length: 600 }, (_unused, i) => {
      const angle = (0.9 + (i / 599) * 0.7) * 2 * Math.PI

      return [16 + 14 * Math.cos(angle), 50 + 10 * Math.sin(angle)]
    })
    const cut = async (ring: number[][]) => areasOf(await sourceOf({ type: 'MultiPolygon', coordinates: [[ring]] }, 'full'))
    const expected = await cut(closed(arc))
    const found = await cut(arc)

    expect(Math.max(...expected)).toBeGreaterThan(0)
    // The two simplify from different positions
    for (const [at, area] of found.entries()) expect(Math.abs(area - expected[at]!)).toBeLessThanOrEqual(expected[at]! * 0.001)
  })

  it('close the outline in a tile that holds the whole polygon', async () => {
    const source = await sourceOf({ type: 'Polygon', coordinates: [corners, hole] })
    const rings = (await source.loadTile(0, 0, 0))!.layers['_geojsonTileLayer']!.feature(0).loadGeometry()

    expect(rings.map(ring => ring.length)).toStrictEqual([5, 5])
    for (const ring of rings) expect(ring.at(-1)).toStrictEqual(ring[0])
  })
})
