import { readFile } from 'node:fs/promises'
import type { FeatureCollection, Geometry } from 'geojson'
import { expect, it, vi } from 'vitest'

import { readGeoJson, writeGeoJson } from '../src/geojson.js'

const local = { createWorker: null }
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const parse = (input: string) => readGeoJson(new Blob([input]), local)
const point = '{"type":"Point","coordinates":[15,49,12]}'

it('round-trips an out-of-order collection, foreign members, heights and ids even with a misleading extension', async () => {
  const text = await fixture('survey.geojson')
  const result = await readGeoJson(new File([text], 'wrong.ndjson'), local)
  const expected = JSON.parse(text) as FeatureCollection

  expect(result).toEqual({ data: expected, layers: [], warnings: [] })

  const file = await writeGeoJson(result.data)

  expect(file.type).toBe('application/geo+json')
  expect(JSON.parse(await file.text())).toEqual(expected)
})

it('allows a BOM, Windows lines, empty lines, record separators and a final line without a newline', async () => {
  const rows = (await fixture('observations.geojsonl')).trimEnd().split('\n')
  const input = `\uFEFF\r\n\u001E${rows.join('\r\n \t\r\n\u001E')}`
  const { data, warnings } = await readGeoJson(new File([input], 'misleading.geojson'), local)

  expect(data.features).toEqual(rows.map(row => JSON.parse(row) as unknown))
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toMatch(/2 features/)

  const output = await writeGeoJson(data, { newlineDelimited: true })

  expect(output.type).toBe('application/x-ndjson')
  expect(await output.text()).toBe(`${rows.join('\n')}\n`)
})

it('recognises record separators between two objects even without newlines', async () => {
  const result = await parse(`\u001E${point}\u001E${point}`)

  expect(result.data.features).toHaveLength(2)
})

it('combines collections without applying one bbox to the other records', async () => {
  const collection = '{"type":"FeatureCollection","bbox":[0,0,1,1],"features":[]}'
  const { data, warnings } = await parse([collection, point, collection].join('\n'))

  expect(data.bbox).toBeUndefined()
  expect(data.features).toHaveLength(1)
  expect(warnings).toHaveLength(1)
})

it('decodes UTF-8, escaped keys, escaped quotes and brackets split at every byte', async () => {
  const text = JSON.stringify({
    features: [{ type: 'Feature', geometry: null, properties: { note: 'č🌍"\\]},', crs: 'not a CRS' } }],
    type: 'FeatureCollection',
    nested: { features: [1, 2] },
  }).replace('"features"', '"featu\\u0072es"')
  const bytes = new TextEncoder().encode(`\uFEFF${text}`)
  const file = new Blob([bytes])
  let index = 0

  vi.spyOn(file, 'stream').mockReturnValue(
    new ReadableStream({
      pull(controller) {
        if (index === bytes.length) controller.close()
        else {
          controller.enqueue(bytes.subarray(index, index + 1))
          index++
        }
      },
    }),
  )
  const { data } = await readGeoJson(file, local)

  expect(data).toEqual(JSON.parse(text))
})

it('wraps a bare geometry and keeps it as supplied', async () => {
  const geometry = { type: 'GeometryCollection', geometries: [JSON.parse(point) as Geometry], source: 'survey' }

  expect((await parse(JSON.stringify(geometry))).data.features).toEqual([{ type: 'Feature', geometry, properties: {} }])
})

it('keeps a bare feature without geometry and counts it once', async () => {
  const { data, warnings } = await parse('{"type":"Feature","id":"here","properties":{}}')

  expect(data.features).toEqual([{ type: 'Feature', id: 'here', properties: {}, geometry: null }])
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toMatch(/1 feature has/)
})

it.each(['CRS84', 'EPSG:4326', 'urn:ogc:def:crs:EPSG::4326', 'urn:ogc:def:crs:OGC:1.3:CRS84'])('accepts %s without swapping axes', async name => {
  const geometry = { type: 'Point', coordinates: [-105, 50], crs: { type: 'name', properties: { name } } }

  expect((await parse(JSON.stringify(geometry))).data.features[0]?.geometry).toEqual(geometry)
})

it('rejects projected coordinates even when the CRS follows the entire features array', async () => {
  await expect(parse(await fixture('mercator.geojson'))).rejects.toThrow(/EPSG:3857.*Reproject.*4326/)
})

it.each(['EPSG:3857', 'notEPSG:4326', 'urn:ogc:def:crs:FAKE::4326', null])('rejects a nested geometry with unsupported CRS %s', async crs => {
  const record = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 2], crs } }

  await expect(parse(`${point}\n${JSON.stringify(record)}`)).rejects.toThrow(/line 2.*Reproject/)
})

it.each(['{"type":', '{"type":bad}', '{}', '{"type":"Point","coordinates":[0,null]}', 'not json', '[]'])('reports the physical line of %s', async input => {
  await expect(parse(`\uFEFF\r\n${point}\r\n\r\n\u001E${input}`)).rejects.toThrow(/line 4/)
})

it.each([
  '',
  `${point}${point}`,
  '{"type":"FeatureCollection"}',
  '{"type":"FeatureCollection","features":{}}',
  '{"type":"FeatureCollection","features":[null]}',
  '{"type":"FeatureCollection","features":[{"type":"Feature"},]}',
  '{"type":"FeatureCollection","features":[],"features":[]}',
  '{"features":[{"type":"Feature"}] "type":"FeatureCollection"}',
  '{"type":"Point","coordinates":[1e999,2]}',
  '{"type":"LineString","coordinates":[1,2]}',
  '{"type":"GeometryCollection","geometries":[null]}',
  '{"type":"Feature","geometry":false}',
])('rejects invalid input %s', async input => {
  await expect(parse(input)).rejects.toThrow(/GeoJSON/)
})

it.each([false, true])('round-trips an empty collection (newlineDelimited %s)', async newlineDelimited => {
  const input: FeatureCollection = { type: 'FeatureCollection', features: [] }
  const output = await writeGeoJson(input, { newlineDelimited })

  expect((await readGeoJson(output, local)).data).toEqual(input)
})

it.each([Number.NaN, Infinity, -Infinity])('refuses %s in a nested height', async height => {
  const child: Geometry = { type: 'MultiPolygon', coordinates: [[[[0, 0, height]]]] }
  const geometry: Geometry = { type: 'GeometryCollection', geometries: [child] }
  const data: FeatureCollection = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry, properties: null }] }

  await expect(writeGeoJson(data)).rejects.toThrow(/finite/)
  await expect(writeGeoJson(data, { newlineDelimited: true })).rejects.toThrow(/finite/)
})

it('rejects unsafe integer ids before returning rounded data and preserves strings with the same digits', async () => {
  const digits = '9007199254740993'
  const record = `{"type":"Feature","id":${digits},"properties":null,"geometry":null}`

  await expect(parse(record)).rejects.toThrow(/string.*id.*safe integer/)

  const { data } = await parse(record.replace(digits, JSON.stringify(digits)))

  expect(await (await writeGeoJson(data, { newlineDelimited: true })).text()).toContain(`"${digits}"`)
  data.features[0]!.id = Number(digits)
  await expect(writeGeoJson(data)).rejects.toThrow(/string.*id.*safe integer/)
  await expect(writeGeoJson(data, { newlineDelimited: true })).rejects.toThrow(/string.*id.*safe integer/)
})

it.each(['feature', 'geometry', 'child'])('refuses a projected %s on input and in both output formats', async location => {
  const projected = { crs: 'EPSG:3857' }
  const child = { type: 'Point' as const, coordinates: [50, 60], ...(location === 'child' ? projected : {}) }
  const geometry = { type: 'GeometryCollection' as const, note: 'x'.repeat(10_000), geometries: [child], ...(location === 'geometry' ? projected : {}) }
  const feature = { type: 'Feature' as const, properties: null, geometry, ...(location === 'feature' ? projected : {}) }
  const first = { type: 'Feature' as const, properties: { note: 'x'.repeat(40_000) }, geometry: null }
  const input = { type: 'FeatureCollection' as const, features: [first, feature] }
  const advice = /EPSG:3857.*Reproject.*4326/

  await expect(parse(JSON.stringify(input))).rejects.toThrow(advice)
  await expect(writeGeoJson(input)).rejects.toThrow(advice)
  await expect(writeGeoJson(input, { newlineDelimited: true })).rejects.toThrow(advice)
})

it.each([false, true])('checks CRS only on GeoJSON objects and leaves user data intact (newlineDelimited %s)', async newlineDelimited => {
  const foreign = { type: 'GeometryCollection', crs: 'EPSG:3857', geometries: [{ crs: 'local' }] }
  const child = { type: 'Point' as const, coordinates: [1, 2, 55], crs: 'CRS84' }
  const geometry = { type: 'GeometryCollection' as const, geometries: [child], crs: { type: 'name', properties: { name: 'EPSG:4326' } } }
  const feature = Object.freeze({ type: 'Feature' as const, properties: foreign, extra: foreign, geometry, crs: 'EPSG:4326' })
  const input = { type: 'FeatureCollection' as const, features: [feature] }
  const output = await writeGeoJson(input, { newlineDelimited })

  expect((await readGeoJson(output, local)).data).toEqual(input)
})

it.each([false, true])('refuses a non-finite height after a large first member (newlineDelimited %s)', async newlineDelimited => {
  const geometry = { type: 'Point' as const, coordinates: [1, 2, Infinity] }
  const feature = { type: 'Feature' as const, properties: { note: 'x'.repeat(40_000) }, geometry }
  const input = { type: 'FeatureCollection' as const, features: [feature] }

  await expect(writeGeoJson(input, { newlineDelimited })).rejects.toThrow(/finite/)
})

it('keeps an empty point and counts it with the features without a geometry', async () => {
  const empty = '{"type":"Feature","properties":null,"geometry":{"type":"Point","coordinates":[]}}'
  const { data, warnings } = await parse(`${empty}\n{"type":"Feature","properties":null,"geometry":null}\n${point}`)

  expect(data.features[0]).toEqual(JSON.parse(empty))
  expect(warnings).toEqual([expect.stringMatching(/^2 features/)])
})

it('reads a null id as no id', async () => {
  const { data } = await parse('{"type":"Feature","id":null,"properties":null,"geometry":null}')

  expect(data.features).toEqual([{ type: 'Feature', properties: null, geometry: null }])
})

it.each([
  ['broken JSON', 'oops', /line 6 \(feature 2\)[\s\S]*Check the JSON/],
  ['a missing latitude', '', /line 6 \(feature 2\): Give each position at least a longitude and latitude\.$/],
])('says which feature of a formatted collection has %s', async (_problem, latitude, message) => {
  const feature = '{"type":"Feature","properties":null,"geometry":null}'
  const bad = `{"type":"Feature","properties":null,"geometry":{"type":"Point","coordinates":[1${latitude === '' ? '' : `,${latitude}`}]}}`

  await expect(parse(`{\n"type":"FeatureCollection",\n"features":[\n${feature},\n${feature},\n${bad}\n]}`)).rejects.toThrow(message)
})

it.each(['{"type":"FeatureCollection","features":[{"type":"Feature"}}', '{"type":"FeatureCollection","features":[{"type":"Feature","a":[}]}]}', '{"a":1]'])(
  'rejects mismatched brackets %s',
  async input => {
    await expect(parse(input)).rejects.toThrow(/GeoJSON at line 1/)
  },
)

it.each([
  ['an open string', '{"type":"Feature","properties":{"name":"open}}'],
  ['a missing brace', '{"type":"Feature","properties":{"name":"open"}'],
  ['its end cut off', undefined],
])('names the line of a feature with %s, not the start or end of the file', async (_problem, bad) => {
  const feature = '{"type":"Feature","properties":null}'
  const text =
    bad === undefined
      ? `{"type":"FeatureCollection","features":[\n${feature},\n{"type":"Fea`
      : `{"type":"FeatureCollection","features":[\n${feature},\n${bad},\n${feature}\n]}\n`

  await expect(parse(text)).rejects.toThrow(/line 3: Incomplete/)
})
