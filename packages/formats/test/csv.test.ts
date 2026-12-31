import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it, vi } from 'vitest'

import { readCsvTable } from '../src/csv-table.js'
import { readCsv, writeCsv } from '../src/csv.js'
import { CsvTokenizer } from '../src/csv/tokenizer.js'
import { createFeatureSender, type FeatureReply } from '../src/features/featureSender.js'
import { parseCsv, type CsvColumns } from '../src/csv/parseCsv.js'
import { answerFeatureTable, type FeatureTableReply, type FeatureTableRequest } from '../src/features/featureTable.js'

const read = (text: string, options: CsvColumns = {}) => readCsv(new Blob([text]), { createWorker: null, ...options })

it('reads points, types and empty cells', async () => {
  const { data, warnings, layers } = await read('﻿name,Lat,LON,code,count\r\n"Paris, ""centre""",48.85,2.35,007,12\r\nnowhere,,,x,\r\n', {
    idColumn: 'code',
  })

  expect(data.features).toEqual([
    { type: 'Feature', id: '007', geometry: { type: 'Point', coordinates: [2.35, 48.85] }, properties: { name: 'Paris, "centre"', code: '007', count: 12 } },
    { type: 'Feature', id: 'x', geometry: null, properties: { name: 'nowhere', code: 'x', count: null } },
  ])
  expect(layers).toEqual([])
  expect(warnings).toEqual([expect.stringMatching(/1 feature has no geometry/)])
})

it('reads semicolons with decimal commas, a height column and long integers as text', async () => {
  const { data } = await read('x;y;alt;big\n2,35;48,85;35,5;12345678901234567890', { heightColumn: 'alt' })

  expect(data.features[0]).toMatchObject({ geometry: { coordinates: [2.35, 48.85, 35.5] }, properties: { big: '12345678901234567890' } })
})

it('reads WKT, including quoted line breaks and measures', async () => {
  const { data } = await read(
    'wkt,name\n"POLYGON ((0 0, 1 0,\n 1 1, 0 0))",area\n"MULTIPOINT (1 2, 3 4)",dots\n"LINESTRING ZM (0 0 5 9, 1 1 6 9)",line\nPOINT EMPTY,none',
  )

  expect(data.features.map(feature => feature.geometry)).toEqual([
    {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
    {
      type: 'MultiPoint',
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [0, 0, 5],
        [1, 1, 6],
      ],
    },
    null,
  ])
})

it('gives the same rows however the text is cut', () => {
  const text = 'a,b\r\n"x""y","line\nbreak"\r\n\r\n1,2\r\n"",end'
  const whole = new CsvTokenizer().push(text, true)

  for (let size = 1; size < 8; size++) {
    const tokenizer = new CsvTokenizer()
    const rows = []

    for (let start = 0; start < text.length; start += size) rows.push(...tokenizer.push(text.slice(start, start + size)))

    rows.push(...tokenizer.push('', true))
    expect(rows).toEqual(whole)
  }

  expect(whole.map(row => row.line)).toEqual([1, 2, 5, 6])
})

it.each([
  ['no coordinate columns', 'a,b\n1,2', /longitudeColumn/],
  ['a named column that is missing', 'lon,lat\n1,2', /no column "when"/, { idColumn: 'when' }],
  ['a projected file', 'x,y\n600000,200000', /line 2.*Reproject/],
  ['a bad number', 'lon,lat\n1,2\nabc,2', /line 3.*not a number/],
  ['an open quote', 'lon,lat\n"1,2', /never ends/],
  ['another SRID', 'wkt\nSRID=3857;POINT (1 2)', /SRID 3857/],
  ['an empty file', '', /header row/],
])('rejects %s', async (_kind, text, message, options?: CsvColumns) => {
  await expect(read(text, options)).rejects.toThrow(message)
})

it('reads another encoding', async () => {
  const file = new Blob([new Uint8Array([108, 111, 110, 44, 108, 97, 116, 44, 110, 117, 109, 10, 49, 44, 50, 44, 233])])

  await expect(readCsv(file, { createWorker: null })).rejects.toThrow(/utf-8/)
  expect((await readCsv(file, { createWorker: null, encoding: 'windows-1252' })).data.features[0]!.properties).toEqual({ num: 'é' })
})

// Both ends of the wire with real transfers
class CsvWorker {
  onmessage: ((event: MessageEvent<FeatureReply>) => void) | null = null
  readonly terminate = vi.fn()
  batches = 0
  readonly createWorker = () => this as unknown as Worker
  readonly postMessage = createFeatureSender(parseCsv, (reply, transfer) => {
    const data = structuredClone(reply, { transfer })

    if (data.batch !== undefined) this.batches++

    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<FeatureReply>))
  })
}

it('sends a large file from the worker in batches', async () => {
  const rows = Array.from({ length: 20_000 }, (_value, index) => `${index % 100},${index % 80},site ${index}`)
  const worker = new CsvWorker()
  const { data } = await readCsv(new Blob([`lon,lat,name\n${rows.join('\n')}`]), { createWorker: worker.createWorker })

  expect(data.features.length).toBe(20_000)
  expect(data.features[19_999]!.properties).toEqual({ name: 'site 19999' })
  expect(worker.batches).toBeGreaterThan(4)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('builds a table in the worker or on the page', async () => {
  const file = new Blob(['lon,lat,name\n2.35,48.85,Paris'])
  const terminate = vi.fn()
  const worker = {
    onmessage: null as ((event: MessageEvent<FeatureTableReply>) => void) | null,
    terminate,
    postMessage(request: FeatureTableRequest<CsvColumns>) {
      void answerFeatureTable(parseCsv, request, (reply, transfer) => {
        const data = structuredClone(reply, { transfer })

        queueMicrotask(() => this.onmessage?.({ data } as MessageEvent<FeatureTableReply>))
      })
    },
  }

  for (const createWorker of [() => worker as unknown as Worker, null]) {
    const { data } = await readCsvTable(file, { createWorker })

    expect(data).toBeInstanceOf(ShapeTable)
    expect(data.getProperty(0, 'name')).toBe('Paris')
  }

  expect(terminate).toHaveBeenCalledTimes(1)
})

it('writes points and reads them back', async () => {
  const features = [
    { type: 'Feature' as const, id: 7, geometry: { type: 'Point' as const, coordinates: [2.35, 48.85, 35] }, properties: { name: 'a "b", c', tags: ['x'] } },
    { type: 'Feature' as const, geometry: null, properties: { name: ' padded ' } },
  ]
  const blob = await writeCsv({ type: 'FeatureCollection', features })
  const { data } = await read(await blob.text(), { idColumn: 'id', heightColumn: 'height' })

  expect(data.features[0]).toMatchObject({ id: 7, geometry: features[0]!.geometry, properties: { name: 'a "b", c', tags: '["x"]' } })
  expect(data.features[1]).toMatchObject({ geometry: null, properties: { name: ' padded ' } })
})

it('writes other geometries as WKT and reads them back', async () => {
  const geometries = [
    {
      type: 'MultiPolygon' as const,
      coordinates: [
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      ],
    },
    {
      type: 'MultiLineString' as const,
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
      ],
    },
    { type: 'MultiPoint' as const, coordinates: [[0, 0]] },
    { type: 'Point' as const, coordinates: [1, 2] },
  ]
  const blob = await writeCsv({ type: 'FeatureCollection', features: geometries.map(geometry => ({ type: 'Feature', geometry, properties: { wkt: 'own' } })) })
  const { data } = await read(await blob.text())

  expect(data.features.map(feature => feature.geometry)).toEqual(geometries)
  expect(data.features[0]!.properties).toEqual({ wkt_2: 'own' })
})

it('keeps a WKT geometry ahead of x and y properties on a round trip', async () => {
  const geometry = {
    type: 'LineString' as const,
    coordinates: [
      [0, 0],
      [1, 1],
    ],
  }
  const blob = await writeCsv({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry, properties: { x: 5, y: 6 } }] })

  expect((await read(await blob.text())).data.features[0]!.geometry).toEqual(geometry)
})

it.each([
  ['lone carriage returns', 'lon,lat\r1,2\r3,4\r'],
  ['a blank first line', '\r\nlon;lat\r\n1;2\r\n3;4'],
  ["Excel's sep line", 'sep=;\nlon;lat\n1;2\n3;4'],
])('reads %s', async (_kind, text) => {
  expect((await read(text)).data.features.map(feature => feature.geometry)).toEqual([
    { type: 'Point', coordinates: [1, 2] },
    { type: 'Point', coordinates: [3, 4] },
  ])
})

it('keeps ids apart', async () => {
  const text = 'lon,lat,code\n1,2,1.10\n1,2,1.1'

  expect((await read(text, { idColumn: 'code' })).data.features.map(feature => feature.id)).toEqual(['1.10', 1.1])
  expect((await read(text, { idColumn: 'code', parseNumbers: false })).data.features.map(feature => feature.id)).toEqual(['1.10', '1.1'])
})

it('reads the other WKT spellings', async () => {
  const { data } = await read('wkt\nPOINTZ (1 2 3)\nPOINT (-.5 +5.)\nPOINTM (1 2 3)')

  expect(data.features.map(feature => feature.geometry)).toEqual([
    { type: 'Point', coordinates: [1, 2, 3] },
    { type: 'Point', coordinates: [-0.5, 5] },
    { type: 'Point', coordinates: [1, 2] },
  ])
})

it.each([
  ['a WKT multipoint with two positions in one point', 'wkt\n"MULTIPOINT ((1 2, 3 4))"', /one position/],
  ['a thousands separator in a TSV', 'lon\tlat\talt\n1\t2\t1,234', /not a number/],
  ['a hexadecimal coordinate', 'lon,lat\n0x10,2', /not a number/],
])('rejects %s', async (_kind, text, message) => {
  await expect(read(text, text.includes('alt') ? { heightColumn: 'alt' } : {})).rejects.toThrow(message)
})

it('gives up quickly on a large file without line breaks', async () => {
  const started = performance.now()

  await expect(read('{"a":1}'.repeat(300_000))).rejects.toThrow(/coordinate columns/)
  expect(performance.now() - started).toBeLessThan(2000)
})

it('reads the coordinates when a geometry column holds something else', async () => {
  const { data } = await read('lat,lon,geom\n48,2,0101000020E6100000')

  expect(data.features[0]).toMatchObject({ geometry: { type: 'Point', coordinates: [2, 48] }, properties: { geom: '0101000020E6100000' } })
})

it('keeps a lone coordinate-named column beside a WKT column', async () => {
  expect((await read('wkt,x,name\nPOINT (1 2),77,a')).data.features[0]!.properties).toEqual({ x: 77, name: 'a' })
})
