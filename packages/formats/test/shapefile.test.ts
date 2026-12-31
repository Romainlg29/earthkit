import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

import { createFeatureSender, type FeatureRequest, type ProjectReply } from '../src/features/featureSender.js'
import { createTableSender, type FeatureTableRequest } from '../src/features/featureTable.js'
import { readShapefileTable } from '../src/shapefile-table.js'
import { readShapefile } from '../src/shapefile.js'
import { parseShapefile, type ShapefileOptions } from '../src/shp/parseShapefile.js'
import { polygonsOf } from '../src/shp/rings.js'

// Written by GDAL 3.9
const bytesOf = async (name: string) => new Uint8Array(await readFile(new URL(`fixtures/shapefile/${name}`, import.meta.url)))
const fixture = async (name: string): Promise<File> => new File([await bytesOf(name)], name)
const read = async (name: string, options: Parameters<typeof readShapefile>[1] = {}) => readShapefile(await fixture(name), { createWorker: null, ...options })
const points = (extensions: string[]): Promise<File[]> => Promise.all(extensions.map(extension => fixture(`points.${extension}`)))
const coordinatesOf = (geometry: unknown): number[] => (geometry as { coordinates: number[] }).coordinates

// A worker in this thread, with what it sends copied as a real one would
const fakeWorker =
  <Request>(start: (post: (reply: unknown) => void) => (message: Request) => void) =>
  (): Worker => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (message: Request) => queueMicrotask(() => receive(structuredClone(message))),
      terminate: () => null,
    }
    const receive = start(reply => queueMicrotask(() => worker.onmessage?.({ data: structuredClone(reply) })))

    return worker as unknown as Worker
  }
const shift = { inverse: ([x, y]: [number, number]) => [(x - 652000) / 100000 + 3, (y - 6862000) / 100000 + 48] }

it('reads polygons with holes, two outer rings and attributes of each kind', async () => {
  const { data, warnings, layers } = await read('polygons.zip')
  const [first, second, third] = data.features

  expect(layers).toEqual(['polygons'])
  expect(first!.geometry).toMatchObject({ type: 'Polygon', coordinates: [expect.any(Array), expect.any(Array)] })
  expect(second!.geometry).toMatchObject({ type: 'MultiPolygon', coordinates: [[expect.any(Array), expect.any(Array)], [expect.any(Array)]] })
  expect(third!.geometry).toBeNull()
  expect(first!.properties).toEqual({ name: 'é one', count: 3, big: '123456789012345678', ratio: 0.5, open: true, when: '2026-01-02' })
  expect(Object.values(second!.properties!)).toEqual([null, null, null, null, null, null])
  expect(warnings.join()).toMatch(/no geometry/)

  const [outer, hole] = (first!.geometry as { coordinates: number[][][] }).coordinates
  const area = (ring: number[][]) =>
    ring.reduce((sum, [x, y], index) => sum + x! * ring[(index + 1) % ring.length]![1]! - ring[(index + 1) % ring.length]![0]! * y!, 0)

  expect(area(outer!)).toBeGreaterThan(0)
  expect(area(hole!)).toBeLessThan(0)
})

it('reads lines with heights, multipoints and several layers', async () => {
  const lines = await read('lines.zip')

  expect(lines.data.features.map(feature => feature.geometry)).toMatchObject([
    {
      type: 'LineString',
      coordinates: [
        [0, 0, 5],
        [1, 1, 6],
      ],
    },
    { type: 'MultiLineString' },
  ])
  expect((await read('multipoint.zip')).data.features[0]!.geometry).toMatchObject({ type: 'MultiPoint' })

  const all = await read('layers.zip')

  expect(all.layers.toSorted()).toEqual(['points', 'polygons'])
  expect(all.data.features).toHaveLength(5)
  expect((await read('layers.zip', { layer: 'Points' })).data.features).toHaveLength(2)
  await expect(read('layers.zip', { layer: 'roads' })).rejects.toThrow(/No shapefile "roads"/)
})

it('reads files chosen together, with their encoding, columns and ids', async () => {
  const files = await points(['shp', 'shx', 'dbf', 'prj', 'cpg'])
  const { data } = await readShapefile(files, { createWorker: null, idColumn: 'name' })

  expect(data.features.map(feature => feature.id)).toEqual(['Zoé', 'b'])
  expect(coordinatesOf(data.features[0]!.geometry)).toEqual([2.35, 48.85])
  await expect(readShapefile(files, { createWorker: null, columns: ['nmu'] })).rejects.toThrow(/No column "nmu"/)

  const bare = await readShapefile(await fixture('points.shp'), { createWorker: null })

  expect(bare.warnings.join()).toMatch(/no \.prj/)
  expect(bare.data.features[0]!.properties).toEqual({})
  await expect(readShapefile(await points(['dbf', 'prj']), { createWorker: null })).rejects.toThrow(/No \.shp/)
})

it('skips deleted rows with their shapes and follows the index', async () => {
  const dbf = new Uint8Array(await bytesOf('points.dbf'))
  const view = new DataView(dbf.buffer)

  dbf[view.getUint16(8, true)] = 0x2a
  const files = [...(await points(['shp', 'prj'])), new File([dbf], 'points.dbf')]
  const { data } = await readShapefile(files, { createWorker: null })

  expect(data.features.map(feature => feature.properties!['name'] as string)).toEqual(['b'])

  // An index that names the first record twice reads it twice, until that would pass the size of the file
  const shx = new Uint8Array(await bytesOf('points.shx'))
  const long = new Uint8Array(100 + 8 * 50)

  long.set(shx.subarray(0, 100))
  for (let index = 0; index < 50; index++) long.set(shx.subarray(100, 108), 100 + 8 * index)

  await expect(readShapefile([await fixture('points.shp'), new File([long], 'points.shx')], { createWorker: null })).rejects.toThrow(/overlap/)
})

it('converts Web Mercator and nearby datums without a projection, and asks for one otherwise', async () => {
  const [mercator] = (await read('mercator.zip')).data.features
  const [longitude, latitude] = coordinatesOf(mercator!.geometry)

  expect(longitude).toBeCloseTo(2.35, 4)
  expect(latitude).toBeCloseTo(48.8566, 3)
  expect(coordinatesOf((await read('nad83.zip')).data.features[0]!.geometry)).toEqual([-100, 40])
  await expect(read('lambert.zip')).rejects.toThrow(/"RGF_1993_Lambert_93" is not built in/)
})

it('uses the projection the app gives, and leaves out what it cannot place', async () => {
  const systems: string[] = []
  const { data } = await read('lambert.zip', { projection: system => (systems.push(system.definition!.slice(0, 6)), shift) })

  expect(coordinatesOf(data.features[0]!.geometry)).toEqual([3, 48])
  expect(systems).toEqual(['PROJCS'])

  const lost = await read('lambert.zip', { projection: { inverse: () => [Number.NaN, 0] } })

  expect(lost.data.features[0]!.geometry).toBeNull()
  expect(lost.warnings.join()).toMatch(/could not be projected/)
})

it('asks the page to project from a worker, for objects and tables', async () => {
  const file = await fixture('lambert.zip')
  const objects = fakeWorker<FeatureRequest<ShapefileOptions> | ProjectReply | null>(post => createFeatureSender(parseShapefile, post))
  const tables = fakeWorker<FeatureTableRequest<ShapefileOptions> | ProjectReply>(post => createTableSender(parseShapefile, post))
  const { data } = await readShapefile(file, { createWorker: objects, projection: shift })

  expect(coordinatesOf(data.features[0]!.geometry)).toEqual([3, 48])

  const table = await readShapefileTable(file, { createWorker: tables, projection: shift })

  expect(table.data.length).toBe(1)
  await expect(
    readShapefile(file, {
      createWorker: objects,
      projection: () => {
        throw new Error('no such system')
      },
    }),
  ).rejects.toThrow(/no such system/)
})

it('rejects a damaged file without hanging', async () => {
  const bytes = new Uint8Array(await bytesOf('points.shp'))

  await expect(readShapefile(new Blob([bytes.subarray(0, 110)]), { createWorker: null })).rejects.toThrow(/^Shapefile: /)
  await expect(readShapefile(new Blob(['not a shapefile'.repeat(20)]), { createWorker: null })).rejects.toThrow(/not a \.shp file/)

  for (let at = 100; at < bytes.length; at += 3) {
    const damaged = bytes.slice()

    damaged[at] = 0xff
    await readShapefile(new Blob([damaged]), { createWorker: null }).catch((error: Error) => expect(error.message).toMatch(/^Shapefile: /))
  }
})

it('gives a hole to the smallest ring holding it, and takes files wound the other way', () => {
  const square = (from: number, to: number, clockwise: boolean): number[][] => {
    const ring = [
      [from, from],
      [to, from],
      [to, to],
      [from, to],
      [from, from],
    ]

    return clockwise ? ring.toReversed() : ring
  }
  const nested = polygonsOf([square(0, 10, true), square(1, 9, false), square(2, 8, true), square(3, 7, false)])

  expect(nested.map(polygon => polygon.length)).toEqual([2, 2])
  expect(nested[1]![1]![0]).toEqual([3, 3])
  expect(polygonsOf([square(0, 10, false)])).toHaveLength(1)
  expect(polygonsOf([square(0, 2, true), square(5, 6, false)])).toHaveLength(2)
})

it('takes holes that touch their ring, and holes and rings wound the other way', () => {
  const outer = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ]
  // Its first point is on the outer ring's right edge
  const touching = [
    [10, 5],
    [8, 6],
    [8, 4],
    [10, 5],
  ]

  // Rings are turned in place, so each call gets its own
  expect(polygonsOf([[...outer], [...touching]]).map(polygon => polygon.length)).toEqual([2])
  expect(polygonsOf([outer.toReversed(), touching.toReversed()]).map(polygon => polygon.length)).toEqual([2])
})

it('matches many holes without testing every ring', () => {
  const rings = Array.from({ length: 5000 }, (_value, index) => {
    const [x, y] = [(index % 100) * 10, Math.floor(index / 100) * 10]

    return [
      [
        [x, y],
        [x, y + 5],
        [x + 5, y + 5],
        [x + 5, y],
        [x, y],
      ],
      [
        [x + 1, y + 1],
        [x + 2, y + 1],
        [x + 2, y + 2],
        [x + 1, y + 1],
      ],
    ]
  }).flat()
  const polygons = polygonsOf(rings)

  expect(polygons).toHaveLength(5000)
  expect(polygons.every(polygon => polygon.length === 2)).toBe(true)
})

it('reads a character field that has decimals, and leaves out a number that is not one', async () => {
  const dbf = new Uint8Array(await bytesOf('points.dbf'))

  dbf[32 + 17] = 2

  const files = [...(await points(['shp', 'prj', 'cpg'])), new File([dbf], 'points.dbf')]

  expect((await readShapefile(files, { createWorker: null })).data.features[1]!.properties).toEqual({ name: 'b' })
})

it('matches many holes of a ring with many points', () => {
  // A comb: 50,000 points along the top edge
  const outer = [[0, 0], [0, 1000], ...Array.from({ length: 50_000 }, (_value, index) => [(index + 1) / 50, 1000 - (index % 2)]), [1000, 0], [0, 0]]
  const holes = Array.from({ length: 1500 }, (_value, index) => {
    const [x, y] = [(index % 50) * 10 + 1, Math.floor(index / 50) * 10 + 1]

    return [
      [x, y],
      [x + 1, y],
      [x + 1, y + 1],
      [x, y],
    ]
  })
  const polygons = polygonsOf([outer, ...holes])

  expect(polygons.map(polygon => polygon.length)).toEqual([1501])
})
