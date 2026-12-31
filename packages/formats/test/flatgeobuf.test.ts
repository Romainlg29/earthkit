import { readFile } from 'node:fs/promises'
import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it } from 'vitest'

import { FlatTable } from '../src/fgb/flatBuffer.js'
import { Frames } from '../src/fgb/frames.js'
import { geometriesOf } from '../src/fgb/geometry.js'
import { readFlatGeobufTable } from '../src/flatgeobuf-table.js'
import { readFlatGeobuf } from '../src/flatgeobuf.js'

// Written by GDAL 3.9
const fixture = async (name: string): Promise<Blob> => new Blob([await readFile(new URL(`fixtures/flatgeobuf/${name}.fgb`, import.meta.url))])
const read = async (name: string) => readFlatGeobuf(await fixture(name), { createWorker: null })

it('reads every geometry type and column type', async () => {
  const { data, warnings } = await read('all')
  const ring = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 0],
  ]
  const byType = data.features.map(feature => feature.geometry)

  expect(data.features[0]!.properties).toEqual({
    name: 'é one',
    count: 3,
    big: '12345678901234567',
    ratio: 0.5,
    open: true,
    when: expect.stringMatching(/^2026-01-02T03:04:05/) as unknown,
  })
  expect(byType).toEqual([
    { type: 'Point', coordinates: [2.35, 48.85] },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    { type: 'Polygon', coordinates: [ring, expect.any(Array)] },
    {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [2, 2],
          [3, 3],
          [4, 4],
        ],
      ],
    },
    { type: 'MultiPolygon', coordinates: [[ring], [expect.any(Array)]] },
    { type: 'Point', coordinates: [1, 2] },
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
  ])
  expect(warnings).toEqual(expect.arrayContaining([expect.stringMatching(/binary/), expect.stringMatching(/collection/)]))
})

it('passes over the spatial index', async () => {
  const { data } = await read('indexed')

  expect(data.features.map(feature => feature.properties!.num as number).toSorted((left, right) => left - right)).toEqual(
    Array.from({ length: 100 }, (_value, index) => index),
  )
})

it('keeps heights, the columns asked for and ids', async () => {
  const { data } = await readFlatGeobuf(await fixture('height'), { createWorker: null, columns: [], idColumn: 'num' })

  expect(data.features[0]).toEqual({ type: 'Feature', id: 1, properties: { num: 1 }, geometry: { type: 'Point', coordinates: [2, 48, 35.5] } })
})

it('rejects a projected file, an unknown column and a file that is not one', async () => {
  await expect(read('projected')).rejects.toThrow(/EPSG:3857/)
  await expect(readFlatGeobuf(await fixture('height'), { createWorker: null, columns: ['missing'] })).rejects.toThrow(/No column/)
  await expect(readFlatGeobuf(new Blob(['{"type":"FeatureCollection"}']), { createWorker: null })).rejects.toThrow(/not a FlatGeobuf/)
})

it('rejects a cut or damaged file without hanging', async () => {
  const whole = new Uint8Array(await (await fixture('indexed')).arrayBuffer())

  for (const length of [0, 6, 11, 100, whole.length - 3]) {
    await expect(readFlatGeobuf(new Blob([whole.slice(0, length)]), { createWorker: null })).rejects.toThrow(/FlatGeobuf/)
  }

  for (let at = 8; at < whole.length; at += 211) {
    const damaged = whole.slice()

    damaged.fill(0xff, at, at + 4)
    await readFlatGeobuf(new Blob([damaged]), { createWorker: null }).catch((error: unknown) =>
      expect((error as Error).message).toMatch(/FlatGeobuf|CRS|column/i),
    )
  }
})

it('gives the same frames however the bytes are cut', () => {
  const bytes = new Uint8Array(200_000).map((_value, index) => index % 251)
  const frames = new Frames()
  let from = 0

  new DataView(bytes.buffer).setUint32(0, 100_000, true)
  for (const to of [3, 70_000, bytes.length]) {
    frames.push(bytes.subarray(from, to))
    from = to
    if (to === 3) expect(frames.takePrefixed()).toBeUndefined()
  }

  const sizes = [frames.takePrefixed()!.length, frames.length]

  expect(sizes).toEqual([100_000, 99_996])
})

it('builds a table', async () => {
  const { data } = await readFlatGeobufTable(await fixture('indexed'), { createWorker: null })

  expect(data).toBeInstanceOf(ShapeTable)
  expect(data.length).toBe(100)
})

// A geometry table of `type`, with `parts` pointing at the same child, built by hand
const geometryBytes = (type: number, ends: number[], xy: number[], sharedParts = 0): Uint8Array => {
  const view = new DataView(new ArrayBuffer(2048))
  // vtable: its size, the table's size, then the offset of ends, xy, z, m, t, tm, type and parts
  const vtable = [20, 16, ends.length > 0 ? 4 : 0, 8, 0, 0, 0, 0, 12, sharedParts > 0 ? 16 : 0]
  const table = 64

  view.setUint32(0, table, true)
  vtable.forEach((value, index) => view.setUint16(8 + 2 * index, value, true))
  view.setInt32(table, table - 8, true)
  view.setUint32(table + 4, 200 - (table + 4), true)
  view.setUint32(table + 8, 1500 - (table + 8), true)
  view.setUint8(table + 12, type)
  view.setUint32(table + 16, 600 - (table + 16), true)
  view.setUint32(200, ends.length, true)
  ends.forEach((value, index) => view.setUint32(204 + 4 * index, value, true))
  view.setUint32(1500, xy.length, true)
  xy.forEach((value, index) => view.setFloat64(1504 + 8 * index, value, true))
  view.setUint32(600, sharedParts, true)
  // Every part is a line string table at 900, sharing the coordinates
  for (let index = 0; index < sharedParts; index++) view.setUint32(604 + 4 * index, 1200 - (604 + 4 * index), true)

  view.setInt32(1200, 1200 - 1220, true)
  ;[20, 16, 0, 8, 0, 0, 0, 0, 12, 0].forEach((value, index) => view.setUint16(1220 + 2 * index, value, true))
  view.setUint32(1208, 1500 - 1208, true)
  view.setUint8(1212, 2)

  return new Uint8Array(view.buffer)
}
const geometries = (bytes: Uint8Array, budget = bytes.length) => geometriesOf(FlatTable.root(bytes), 0, { bytes: budget })

it('stops parts that repeat the same data', () => {
  const bytes = geometryBytes(
    7,
    [],
    Array.from({ length: 20 }, () => 1),
    100,
  )

  expect(() => geometries(bytes)).toThrow(/repeats/)
  // Empty runs cost no coordinates, so the ends are counted too
  const emptyRuns = geometryBytes(5, [...Array.from({ length: 40 }, () => 0), 1], [1, 1])

  expect(() => geometries(emptyRuns, 100)).toThrow(/repeats/)
})

it('gives nothing for an unknown type or an empty point, and refuses coordinates outside every part', () => {
  expect(geometries(geometryBytes(0, [], [1, 2]))).toEqual([undefined])
  expect(geometries(geometryBytes(1, [], [Number.NaN, Number.NaN]))).toEqual([])
  expect(() => geometries(geometryBytes(5, [2], [0, 0, 1, 1, 2, 2]))).toThrow(/no part/)
  expect(geometries(geometryBytes(6, [], [0, 0, 1, 0, 1, 1, 0, 0]))).toMatchObject([{ type: 'MultiPolygon', coordinates: [[expect.any(Array)]] }])
})

it('refuses a mistyped id column', async () => {
  await expect(readFlatGeobuf(await fixture('height'), { createWorker: null, idColumn: 'nmu' })).rejects.toThrow(/No column "nmu"/)
})
