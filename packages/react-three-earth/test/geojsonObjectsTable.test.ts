import type { Feature, FeatureCollection } from 'geojson'
import { describe, expect, it } from 'vitest'

import { ShapeTable } from '../src/vector/ShapeTable.js'
import { GeoJsonTileSource, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'
import type { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { createProcessor, point } from './helpers/geojsonFixtures.js'

const parcels = (count: number, propertyCount = 3): FeatureCollection => ({
  type: 'FeatureCollection',
  features: Array.from({ length: count }, (_unused, id): Feature => {
    const x = 2 + (id % 40) * 0.01
    const y = 48 + Math.floor(id / 40) * 0.01
    const properties = Object.fromEntries(Array.from({ length: propertyCount }, (_entry, index) => [`key${index}`, id % (index + 2)]))

    return {
      type: 'Feature',
      id,
      properties,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [x, y],
            [x + 0.008, y],
            [x + 0.008, y + 0.008],
            [x, y + 0.008],
            [x, y],
          ],
        ],
      },
    }
  }),
})

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification> = {}): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, ...options }, {
    baseUrl: 'https://maps.test/',
    fetch: () => Promise.reject(new Error('no network')),
  } as never)

const read = async (source: GeoJsonTileSource) => {
  const layer = (await source.loadTile(258, 177, 9))?.layers['_geojsonTileLayer']

  return Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
    const feature = layer!.feature(index)

    return { id: feature.id, properties: feature.properties, geometry: feature.loadGeometry() }
  })
}

describe('GeoJSON objects a source is given', () => {
  it.each([
    ['1,000 features with few properties', parcels(1000), true],
    ['fewer features', parcels(999), false],
    ['many properties per feature', parcels(1000, 17), false],
  ])('become a table when that draws sooner: %s', async (_name, data, isTable) => {
    expect((await create(data)).wholeTable !== null).toBe(isTable)
  })

  it('draw as they did from objects', async () => {
    const data = parcels(1000)
    const table = await create(data)
    // One feature with a geometry no table holds keeps the others as objects
    const collection = { type: 'GeometryCollection' as const, geometries: [{ type: 'Point' as const, coordinates: [-100, 0] }] }
    const objects = await create({ ...data, features: [...data.features, { type: 'Feature', id: 1000, properties: {}, geometry: collection }] })

    expect(objects.wholeTable).toBeNull()
    expect((await read(table)).length).toBeGreaterThan(0)
    expect(await read(table)).toStrictEqual(await read(objects))
  })

  it('take the precision asked for, and state the ones there are', async () => {
    expect((await create(parcels(1000), { precision: 'full' })).wholeTable!.precision).toBe('full')
    await expect(create(parcels(1000), { precision: 'exact' as never })).rejects.toThrow(/use 'centimeter' or 'full'/)
  })
})

describe("the worker's style document", () => {
  const start = (data: unknown): Promise<MapStyleProcessor> =>
    createProcessor({ shapes: { type: 'geojson', data } }, [{ id: 'fill', type: 'fill', source: 'shapes', paint: { 'fill-color': '#ff0000' } }])

  const dataOf = (processor: MapStyleProcessor): unknown =>
    (processor as unknown as { style: { document: { sources: Record<string, { data: unknown }> } } }).style.document.sources['shapes']!.data

  it('lets go of the objects once they are a table, also after setData', async () => {
    const processor = await start(parcels(1000))

    expect(dataOf(processor)).toBeInstanceOf(ShapeTable)

    await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['shapes', parcels(1200)] }] as never)
    expect((dataOf(processor) as ShapeTable).length).toBe(1200)

    await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['shapes', parcels(10)] }] as never)
    expect(dataOf(processor)).toStrictEqual(parcels(10))
  })

  it('keeps data and changes that arrive together', async () => {
    const processor = await start(parcels(10))

    await processor.applyCommands([
      { command: 'setGeoJSONSourceData', args: ['shapes', parcels(1000)] },
      { command: 'updateGeoJSONSourceData', args: ['shapes', { remove: [0], add: [point(5000, 2, 48, {})] }] },
    ] as never)
    const ids = await processor.querySourceFeatures({
      sourceId: 'shapes',
      sourceLayer: null,
      tiles: [{ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 }],
    } as never)

    expect(ids.some(({ id }) => id === 5000)).toBe(true)
    expect(ids.some(({ id }) => id === 0)).toBe(false)

    await processor.applyCommands([{ command: 'updateGeoJSONSourceData', args: ['shapes', { remove: [5000] }] }] as never)
    const data = dataOf(processor) as { toGeoJson?: () => FeatureCollection } & FeatureCollection
    const { features } = data.toGeoJson?.() ?? data

    expect(features).toHaveLength(999)
  })
})
