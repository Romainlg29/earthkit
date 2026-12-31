import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

import { createTableSender, type FeatureTableRequest } from '../src/features/featureTable.js'
import type { ProjectReply } from '../src/features/featureSender.js'
import { readGeoParquetTable } from '../src/geoparquet-table.js'
import { readGeoParquet } from '../src/geoparquet.js'
import { parseGeoParquet, type GeoParquetOptions } from '../src/parquet/parseGeoParquet.js'
import { readWkb } from '../src/wkb/readWkb.js'
import { fakeWorker } from './workerStandIn.js'
import type { RowGroup } from 'hyparquet'

import { systemOfProjJson, type ProjJson } from '../src/crs/coordinateSystem.js'
import { isProjected } from '../src/crs/project.js'
import { mayMeet } from '../src/parquet/bounds.js'

// Written by pyarrow 27
const fixture = async (name: string): Promise<Blob> =>
  new Blob([new Uint8Array(await readFile(new URL(`fixtures/geoparquet/${name}.parquet`, import.meta.url)))])
const read = async (name: string, options: Parameters<typeof readGeoParquet>[1] = {}) => readGeoParquet(await fixture(name), { createWorker: null, ...options })
const coordinatesOf = (geometry: unknown): number[] => (geometry as { coordinates: number[] }).coordinates
const shift = { inverse: ([east, north]: [number, number]) => [(east - 652000) / 100000 + 3, (north - 6862000) / 100000 + 48] }

it.each(['snappy', 'zstd', 'gzip', 'none'])('reads every geometry and column type from a %s file', async codec => {
  const { data, warnings } = await read(codec)

  expect(data.features.map(feature => feature.geometry?.type ?? null)).toEqual([
    'Point',
    'LineString',
    'Polygon',
    'MultiPolygon',
    'Point',
    'LineString',
    'Point',
    null,
    null,
  ])
  expect(coordinatesOf(data.features[6]!.geometry)).toEqual([1, 2, 3])
  expect(data.features[0]!.properties).toEqual({
    name: 'é one',
    count: 3,
    big: '1152921504606846976',
    ratio: null,
    day: '2026-01-02',
    when: '2026-01-02T03:04:05.000Z',
    price: 12.5,
    tags: ['a', 'b'],
    info: { size: 1, label: 'x' },
  })
  expect(warnings.join()).toMatch(/binary column/)
  expect(warnings.join()).toMatch(/collection/)
})

it('reads the columns asked for, ids, and rejects what it cannot read', async () => {
  const { data } = await read('zstd', { columns: ['count'], idColumn: 'name' })

  expect(data.features[0]).toMatchObject({ id: 'é one', properties: { count: 3, name: 'é one' } })
  await expect(read('zstd', { columns: ['nmae'] })).rejects.toThrow(/No column "nmae"/)
  await expect(read('brotli')).rejects.toThrow(/Brotli compression is not read/)
  await expect(read('arrow')).rejects.toThrow(/Only WKB/)
  await expect(read('plain')).rejects.toThrow(/not a GeoParquet file/)
  await expect(read('zstd', { geometryColumn: 'name' })).rejects.toThrow(/No geometry column "name"/)
  await expect(readGeoParquet(new Blob(['not parquet'.repeat(10)]), { createWorker: null })).rejects.toThrow(/^GeoParquet: /)
})

it('reads only the area asked for', async () => {
  const { data } = await read('boxed', { bounds: [2, 2, 3, 3] })

  expect(data.features).toHaveLength(101)
  expect(data.features[0]!.properties).toEqual({ num: 200 })
  expect((await read('boxed', { bounds: [170, -10, 1, 10] })).data.features).toHaveLength(101)
})

it('keeps a row group whose statistics cannot rule it out', () => {
  const groupOf = (boxes: [number, number][], nulls = 0) =>
    ({
      columns: boxes.map(([least, most], index) => ({
        meta_data: { path_in_schema: ['bbox', `${index}`], statistics: { min_value: least, max_value: most, null_count: BigInt(nulls) } },
      })),
    }) as unknown as RowGroup
  const covering = { xmin: ['bbox', '0'], ymin: ['bbox', '1'], xmax: ['bbox', '2'], ymax: ['bbox', '3'] }
  // A box from 179 to -179 beside points near -165: the extremes alone look like -170 to -160
  const crossing = groupOf([
    [-170, 179],
    [0, 0],
    [-179, -160],
    [0, 0],
  ])

  expect(mayMeet(crossing, covering, [178, -1, 179.9, 1])).toBe(true)
  expect(mayMeet(crossing, covering, [178, 5, 179.9, 6])).toBe(false)

  const plain = [
    [0, 1],
    [0, 1],
    [0, 1],
    [0, 1],
  ] satisfies [number, number][]

  // One box from 50 east round to 120 west
  expect(
    mayMeet(
      groupOf([
        [50, 50],
        [0, 0],
        [-120, -120],
        [0, 0],
      ]),
      covering,
      [100, -1, 110, 1],
    ),
  ).toBe(true)
  expect(mayMeet(groupOf(plain), covering, [5, 0, 6, 1])).toBe(false)
  expect(mayMeet(groupOf(plain, 1), covering, [5, 0, 6, 1])).toBe(true)
})

it('refuses a system in grads unless the app states a converter', () => {
  const system = systemOfProjJson({ type: 'GeographicCRS', name: 'NTF (Paris)', coordinate_system: { axis: [{ unit: 'grad' }] } })

  const degree = { type: 'AngularUnit', name: 'Degree', conversion_factor: 0.0174532925199433 }
  const esri = systemOfProjJson({
    type: 'GeographicCRS',
    name: 'GCS_WGS_1984',
    datum: { name: 'World Geodetic System 1984' },
    coordinate_system: { axis: [{ unit: degree }] },
  })

  expect(isProjected(esri, 'foreign')).toBe(false)
  expect(() => isProjected(systemOfProjJson({ type: 'CompoundCRS', components: [system.definition as ProjJson] }), 'foreign')).toThrow(/grads/)
  expect(() => isProjected(system, 'foreign')).toThrow(/grads/)
  expect(isProjected(system, 'every')).toBe(true)
})

it('converts with the app projection, and reads an unknown system as degrees', async () => {
  await expect(read('lambert')).rejects.toThrow(/"RGF93 \/ Lambert-93" is not built in/)

  const { data } = await read('lambert', { projection: shift })

  expect(coordinatesOf(data.features[0]!.geometry)).toEqual([3, 48])

  const unknown = await read('unknown')

  expect(unknown.warnings.join()).toMatch(/does not know its coordinate system/)
  expect(coordinatesOf(unknown.data.features[0]!.geometry)).toEqual([2, 48])
})

it('builds a table in a worker that asks the page to project', async () => {
  const worker = fakeWorker<FeatureTableRequest<GeoParquetOptions> | ProjectReply>(post => createTableSender(parseGeoParquet, post))
  const table = await readGeoParquetTable(await fixture('lambert'), { createWorker: worker, projection: shift })

  expect(table.data.length).toBe(1)
})

it('rejects damaged files and geometries without hanging', async () => {
  const bytes = new Uint8Array(await (await fixture('zstd')).arrayBuffer())

  // Damaged pages inside can stall hyparquet, which is why the reads run in a worker; a cut file fails at once
  // Damaged page headers would stall hyparquet: they are refused first
  for (let at = 4; at < bytes.length - 400; at += 7) {
    const damaged = bytes.slice()

    damaged[at] = 0xff
    await readGeoParquet(new Blob([damaged]), { createWorker: null }).catch((error: Error) => expect(error.message).toMatch(/^GeoParquet: /))
  }

  for (const end of [0, 8, 100, bytes.length - 9]) {
    await expect(readGeoParquet(new Blob([bytes.subarray(0, end)]), { createWorker: null })).rejects.toThrow(/^GeoParquet: /)
  }

  // A line that claims far more points than it holds, and collections nested too deeply
  expect(() => readWkb(new Uint8Array([1, 2, 0, 0, 0, 255, 255, 255, 127]))).toThrow(/ends early/)
  expect(() => readWkb(new Uint8Array(Array.from({ length: 12 }, () => [1, 7, 0, 0, 0, 1, 0, 0, 0]).flat()))).toThrow(/nested|ends early/)
})

it('reads EWKB flags and big endian', () => {
  const view = new DataView(new ArrayBuffer(29))

  view.setUint32(1, 0xa0000001, false)
  view.setUint32(5, 4326, false)
  view.setFloat64(9, 2, false)
  view.setFloat64(17, 48, false)
  const point = new Uint8Array(33)

  point.set(new Uint8Array(view.buffer, 0, 25))
  new DataView(point.buffer).setFloat64(25, 7, false)
  expect(readWkb(point)).toEqual([{ type: 'Point', coordinates: [2, 48, 7] }])
})
