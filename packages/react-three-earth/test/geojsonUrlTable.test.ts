import type { Feature, FeatureCollection, GeoJSON, Geometry } from 'geojson'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GeoJsonSource } from '../src/vector/GeoJsonSource.js'
import { ShapeTable } from '../src/vector/ShapeTable.js'
import { GeoJsonTileSource, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'
import { collection, point } from './helpers/geojsonFixtures.js'

const URL = 'data.geojson'

const serve = (files: { data: unknown }) => ({ baseUrl: 'https://maps.test/', fetch: () => Promise.resolve(new Response(JSON.stringify(files.data))) }) as never

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification>, context = serve({ data })): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, ...options }, context)

/** The same data given as objects, and as the URL answering it. */
const pair = async (data: GeoJSON, options: Partial<GeoJsonSourceSpecification> = {}) => ({
  objects: await create(data, options),
  url: await create(URL, options, serve({ data })),
})

const addresses: Array<[number, number, number]> = [
  [0, 0, 0],
  [2, 2, 1],
  [2, 1, 1],
  [5, 16, 15],
  [9, 259, 176],
]

const read = async (source: GeoJsonTileSource) => {
  const tiles = []

  for (const [z, x, y] of addresses) {
    const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

    tiles.push(
      Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
        const feature = layer!.feature(index)

        return { id: feature.id, type: feature.type, properties: feature.properties, geometry: feature.loadGeometry() }
      }),
    )
  }

  return tiles
}

const feature = (id: number, geometry: Geometry, properties: Feature['properties']): Feature => ({ type: 'Feature', id, geometry, properties })

const ring = [
  [2, 45],
  [12, 45],
  [12, 52],
  [2, 45],
]

const shapes = collection(
  feature(1, { type: 'Polygon', coordinates: [ring] }, { code: 'a', kind: 'park', nested: { floors: [1, 2] } }),
  feature(
    2,
    {
      type: 'LineString',
      coordinates: [
        [-30.123456, 10],
        [40, 48.5],
      ],
    },
    { code: 'b', kind: 'road' },
  ),
  feature(3, { type: 'Point', coordinates: [2.35, 48.85, 30] }, { code: 'c', kind: 'stop', name: null }),
  feature(4, { type: 'MultiPoint', coordinates: [ring[0]!, ring[1]!] }, null),
  { type: 'Feature', geometry: null as never, properties: {} },
)

const isTable = (source: GeoJsonTileSource): boolean => source.wholeTable !== null

afterEach(() => vi.restoreAllMocks())

describe('a GeoJSON source given a URL', () => {
  it.each([
    ['defaults', {}],
    ['a filter', { filter: ['!=', ['get', 'kind'], 'road'] }],
    ['a filter in the older syntax', { filter: ['in', 'kind', 'park', 'stop'] }],
    ['a filter on the geometry type and id', { filter: ['all', ['!=', ['geometry-type'], 'LineString'], ['!=', ['id'], 3]] }],
    ['generated ids', { generateId: true }],
    ['a promoted id', { promoteId: 'code', hiddenFeatureIds: ['a', 'c'] }],
    ['hidden features', { hiddenFeatureIds: [1, 2] }],
    ['line metrics', { lineMetrics: true }],
    ['clusters', { cluster: true }],
    ['full precision', { precision: 'full' as const }],
  ])('keeps a table with %s, and cuts the tiles objects give', async (_name, options) => {
    const { objects, url } = await pair(shapes, options as never)
    const tiles = await read(url)

    expect(isTable(url)).toBe(true)
    expect(isTable(objects)).toBe(false)
    expect(tiles).toStrictEqual(await read(objects))
    expect(tiles.flat().length).toBeGreaterThan(0)
  })

  it('takes changes by id, hidden features and new data as objects do', async () => {
    // Every feature needs an id for `updateData`
    const named = collection(...shapes.features.slice(0, 4))
    const { objects, url } = await pair(named)
    const diff = { remove: [2], add: [point(9, 3, 46, { kind: 'stop' })], update: [{ id: 1, addOrUpdateProperties: [{ key: 'kind', value: 'lake' }] }] }

    expect(await url.updateData(diff)).toStrictEqual(await objects.updateData(diff))
    expect(await read(url)).toStrictEqual(await read(objects))
    expect(await url.setHiddenFeatures([3])).toStrictEqual(await objects.setHiddenFeatures([3]))
    expect(await read(url)).toStrictEqual(await read(objects))
    expect(await url.setData(named)).toStrictEqual(await objects.setData(named))
    expect(await url.setData(URL)).toStrictEqual(await objects.setData(named))
    expect(await read(url)).toStrictEqual(await read(objects))
  })

  it.each([
    ['centimetre by default', {}, 'centimeter'],
    ['full when asked', { precision: 'full' as const }, 'full'],
  ])('builds the table at %s', async (_name, options, expected) => {
    const source = await create(URL, options, serve({ data: shapes }))

    expect(source.wholeTable!.precision).toBe(expected)
  })

  it('keeps an empty collection', async () => {
    const source = await create(URL, {}, serve({ data: collection() }))

    expect(source.wholeTable!.length).toBe(0)
    expect(await source.loadTile(0, 0, 0)).toBeNull()
  })

  it('states the precisions there are', async () => {
    await expect(create(URL, { precision: 'exact' as never }, serve({ data: shapes }))).rejects.toThrow(/use 'centimeter' or 'full'/)
  })
})

describe('a GeoJSON source given a URL with data a table cannot hold', () => {
  it.each([
    ['a GeometryCollection', collection(feature(1, { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [2, 45] }] }, {}))],
    ['four numbers per position', collection(feature(1, { type: 'Point', coordinates: [2, 45, 10, 1700000000] }, {}))],
    ['longitudes past 32 bits', collection(point(1, 300, 0))],
  ])('keeps %s as objects, without a warning', async (_name, data) => {
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    const { objects, url } = await pair(data)

    expect(isTable(url)).toBe(false)
    expect(await read(url)).toStrictEqual(await read(objects))
    expect([warn.mock.calls, error.mock.calls]).toStrictEqual([[], []])
  })
})

describe('the source options of a URL', () => {
  it('puts the precision in the specification, and keeps the URL as the data', () => {
    const source = new GeoJsonSource({ id: 'roads', data: '/roads.geojson', precision: 'full' })

    expect(source.toSpecification()).toStrictEqual({ type: 'geojson', data: '/roads.geojson', precision: 'full' })
    expect(source.data).toBe('/roads.geojson')
  })

  it('leaves data given as objects as objects', async () => {
    const build = vi.spyOn(ShapeTable, 'fromGeoJson')

    await create(shapes as FeatureCollection, {})
    expect(build).not.toHaveBeenCalled()
  })
})
