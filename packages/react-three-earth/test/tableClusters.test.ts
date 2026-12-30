import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { describe, expect, it, vi } from 'vitest'

import { ShapeTable } from '../src/vector/ShapeTable.js'
import { GeoJsonTileSource, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'

const context = { fetch: () => Promise.reject(new Error('no network')), baseUrl: 'https://maps.test/' } as never

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification>): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, cluster: true, ...options }, context)

const read = async (source: GeoJsonTileSource, z: number, x: number, y: number) => {
  const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

  return Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
    const feature = layer!.feature(index)

    return { id: feature.id, type: feature.type, properties: feature.properties, geometry: feature.loadGeometry(), box: feature.bbox?.() }
  })
}

/** Clustered points, a few spread out, a MultiPoint and a line clusters ignore. */
const collectionOf = (start: number): FeatureCollection => {
  let seed = start
  const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const round = (value: number): number => Math.round(value * 1e6) / 1e6
  const near = (): Position => {
    const [longitude, latitude] = random() < 0.2 ? [179.9, 10] : [random() < 0.5 ? 2 : -60, random() < 0.5 ? 45 : -20]
    const spread = 10 ** (random() * 3 - 2)

    return [round(longitude! + (random() - 0.5) * spread), round(latitude! + (random() - 0.5) * spread)]
  }
  const geometry = (i: number): Geometry | null => {
    if (i % 50 === 7) return { type: 'MultiPoint', coordinates: [near(), near(), near()] }

    if (i % 50 === 8) return { type: 'LineString', coordinates: [near(), near()] }

    if (i % 50 === 9) return null

    if (i % 50 === 10) return { type: 'MultiPoint', coordinates: [] }

    return { type: 'Point', coordinates: near() }
  }

  return {
    type: 'FeatureCollection',
    features: Array.from(
      { length: 600 },
      (_unused, i) =>
        ({
          type: 'Feature',
          ...(i % 11 === 0 ? {} : { id: i + 1 }),
          properties: i % 13 === 0 ? null : { code: `c${i}`, kind: i % 4, size: i % 100 },
          geometry: geometry(i) as Geometry,
        }) as Feature,
    ),
  }
}

const addresses = (): Array<[number, number, number]> => {
  const tiles: Array<[number, number, number]> = []

  for (let z = 0; z <= 4; z++) {
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) tiles.push([z, x, y])
  }

  // Deeper around the points at 2, 45
  for (const z of [6, 9, 12]) tiles.push([z, Math.floor((182 / 360) * 2 ** z), Math.floor(0.3599 * 2 ** z)])

  return tiles
}

const variants = [
  ['defaults', {}],
  ['a small radius and a maximum zoom', { clusterRadius: 20, clusterMaxZoom: 6, clusterMinPoints: 5 }],
  ['generated ids', { generateId: true }],
  ['a promoted id and a filter', { promoteId: 'code', filter: ['!=', ['get', 'kind'], 1] }],
  ['cluster properties', { clusterProperties: { total: ['+', ['get', 'size']], largest: ['max', ['get', 'size']] } }],
  ['hidden points', { hiddenFeatureIds: [2, 8, 301] }],
  ['hidden points with generated ids', { hiddenFeatureIds: [2, 8, 301], generateId: true }],
  ['hidden promoted ids', { hiddenFeatureIds: ['c2', 'c8'], promoteId: 'code' }],
] as const

interface ClusterProperties {
  cluster?: boolean
  cluster_id: number
  point_count: number
}

/** Every answer the cluster queries give about the clusters of one tile. */
const queries = async (source: GeoJsonTileSource, features: Awaited<ReturnType<typeof read>>): Promise<unknown[]> => {
  const answers: unknown[] = []

  for (const feature of features) {
    const { cluster, cluster_id: clusterId, point_count: count } = feature.properties as unknown as ClusterProperties

    if (cluster !== true) continue

    answers.push(
      await source.query({ kind: 'clusterExpansionZoom', clusterId } as never),
      await source.query({ kind: 'clusterChildren', clusterId } as never),
      await source.query({ kind: 'clusterLeaves', clusterId, limit: 7, offset: Math.min(3, count - 1) } as never),
    )
  }

  return answers
}

const compare = async (data: FeatureCollection, options: Partial<GeoJsonSourceSpecification>): Promise<number> => {
  const objects = await create(data, options)
  const table = await create(ShapeTable.fromGeoJson(data, { precision: 'full' }), options)
  let seen = 0

  for (const [z, x, y] of addresses()) {
    const expected = await read(objects, z, x, y)
    const cut = await read(table, z, x, y)

    seen += expected.length
    expect(cut, `${z}/${x}/${y}`).toStrictEqual(expected)

    if (z === 2) expect(await queries(table, cut)).toStrictEqual(await queries(objects, expected))
  }

  return seen
}

const points = (coordinates: Position[]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: coordinates.map((position, i) => ({ type: 'Feature', id: i, properties: { size: i }, geometry: { type: 'Point', coordinates: position } })),
})

describe('clusters of a ShapeTable against clusters of objects', () => {
  it.each(variants)('are the same with %s', async (_name, options) => {
    for (const start of [11, 2931, 3908]) expect(await compare(collectionOf(start), options as never)).toBeGreaterThan(100)
  })

  it.each([
    ['one point', [[2, 45]]],
    ['points at one position', Array.from({ length: 40 }, () => [2, 45])],
    [
      'points across the antimeridian',
      [
        [179.99, 0],
        [-179.99, 0],
        [180, 0.01],
        [-180, -0.01],
        [190, 0],
      ],
    ],
  ])('are the same for %s', async (_name, coordinates) => {
    expect(await compare(points(coordinates), {})).toBeGreaterThan(0)
  })

  it('are none when the filter keeps no point', async () => {
    const source = await create(ShapeTable.fromGeoJson(points([[2, 45]])), { filter: ['==', ['get', 'size'], 5] })

    expect(await source.loadTile(0, 0, 0)).toBeNull()
  })

  it('takes centimetre coordinates as the points read back from the table', async () => {
    const data = ShapeTable.fromGeoJson(collectionOf(11))
    const objects = await create(data.toGeoJson(), {})
    const table = await create(data, {})

    for (const [z, x, y] of addresses()) expect(await read(table, z, x, y)).toStrictEqual(await read(objects, z, x, y))
  })

  it('answers where tiles change, and hides points set later', async () => {
    const data = collectionOf(11)
    const objects = await create(data, {})
    const table = await create(ShapeTable.fromGeoJson(data, { precision: 'full' }), {})

    expect(await table.setHiddenFeatures([2])).toStrictEqual(await objects.setHiddenFeatures([2]))
    expect(await read(table, 4, 8, 5)).toStrictEqual(await read(objects, 4, 8, 5))
    expect(await table.setData(data)).toStrictEqual(await objects.setData(data))
  })

  it('keeps the data it has when cluster properties cannot be read', async () => {
    await expect(create(ShapeTable.fromGeoJson(points([[2, 45]])), { clusterProperties: { total: ['+', ['nothing']] } })).rejects.toThrow(
      /cluster property "total"/,
    )
  })

  it('states that an unknown cluster does not exist', async () => {
    const source = await create(ShapeTable.fromGeoJson(points([[2, 45]])), {})

    await expect(source.query({ kind: 'clusterChildren', clusterId: 99999 } as never)).rejects.toThrow(/has no cluster 99999/)
  })
})

describe('cluster queries of a ShapeTable', () => {
  it('answers the leaves of a large MultiPoint without decoding its positions', async () => {
    const coordinates = Array.from({ length: 2000 }, (_unused, i) => [2 + (i % 50) * 1e-5, 45 + Math.floor(i / 50) * 1e-5])
    const table = ShapeTable.fromGeoJson({ type: 'Feature', id: 7, properties: { code: 'a' }, geometry: { type: 'MultiPoint', coordinates } })
    const source = await create(table, {})
    const [cluster] = await read(source, 0, 0, 0)
    const decoded = vi.spyOn(ShapeTable.prototype, 'getFeature')
    const clusterId = (cluster!.properties as unknown as ClusterProperties).cluster_id
    const leaves = (await source.query({ kind: 'clusterLeaves', clusterId, limit: 2000 } as never)) as Feature[]

    expect(leaves).toHaveLength(2000)
    expect(leaves[1999]).toMatchObject({ id: 7, properties: { code: 'a' } })
    expect(decoded).not.toHaveBeenCalled()
    decoded.mockRestore()
  })
})
