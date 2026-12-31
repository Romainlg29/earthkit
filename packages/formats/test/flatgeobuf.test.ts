import { readFile } from 'node:fs/promises'
import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it } from 'vitest'

import { Frames } from '../src/fgb/frames.js'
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
