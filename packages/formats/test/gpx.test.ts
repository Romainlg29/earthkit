import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it } from 'vitest'

import { readGpxTable } from '../src/gpx-table.js'
import { readGpx, writeGpx } from '../src/gpx.js'
import { XmlTokenizer, type XmlHandler } from '../src/xml/XmlTokenizer.js'

const gpx = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="watch" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">${body}</gpx>`
const read = (text: string, heightOffsetMeters?: number) => readGpx(new Blob([text]), { createWorker: null, heightOffsetMeters })

const walk = gpx(`
  <metadata><name>not a feature</name></metadata>
  <wpt lat="48.85" lon="2.35"><ele>35</ele><time>2026-01-01T10:00:00Z</time><name>Caf&#233; &amp; <![CDATA[<bar>]]></name><link href="page.html"><text>page</text></link></wpt>
  <rte><name>plan</name><rtept lat="1" lon="2"/><rtept lat="1.5" lon="2.5"/></rte>
  <trk><name>walk</name>
    <trkseg>
      <trkpt lat="1" lon="2"><ele>10</ele><time>2026-01-01T10:00:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>101</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>
      <trkpt lat="1.1" lon="2.1"><ele>11</ele></trkpt>
    </trkseg>
    <trkseg><trkpt lat="9" lon="9"/></trkseg>
    <trkseg><trkpt lat="3" lon="4"/><trkpt lat="3.1" lon="4.1"/></trkseg>
  </trk>`)

it('reads waypoints, routes and tracks with their times and sensor values', async () => {
  const { data, warnings } = await read(walk, 45)

  expect(data.features).toEqual([
    {
      type: 'Feature',
      properties: { gpxType: 'waypoint', name: 'Café & <bar>', link: 'page.html', time: '2026-01-01T10:00:00Z' },
      geometry: { type: 'Point', coordinates: [2.35, 48.85, 80] },
    },
    {
      type: 'Feature',
      properties: { gpxType: 'route', name: 'plan' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [2, 1],
          [2.5, 1.5],
        ],
      },
    },
    {
      type: 'Feature',
      properties: {
        gpxType: 'track',
        name: 'walk',
        coordinateProperties: {
          times: [
            ['2026-01-01T10:00:00Z', null],
            [null, null],
          ],
          hr: [
            [101, null],
            [null, null],
          ],
        },
      },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [2, 1, 55],
            [2.1, 1.1, 56],
          ],
          [
            [4, 3],
            [4.1, 3.1],
          ],
        ],
      },
    },
  ])
  expect(warnings).toEqual([expect.stringMatching(/1 track segments/)])
})

it('writes what it reads back', async () => {
  const { data } = await read(walk)
  const blob = await writeGpx(data, { creator: 'a "test"' })
  const again = await read(await blob.text())

  expect(again.data.features[0]!.properties).toMatchObject({ name: 'Café & <bar>', time: '2026-01-01T10:00:00Z' })
  expect(again.data.features[0]!.geometry).toEqual(data.features[0]!.geometry)
  expect(again.data.features[1]!.properties).toMatchObject({ gpxType: 'route', name: 'plan' })
  expect(again.data.features[2]!.geometry).toEqual(data.features[2]!.geometry)
})

it('refuses areas on writing', async () => {
  const polygon = {
    type: 'Polygon' as const,
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  }

  await expect(writeGpx({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: polygon }] })).rejects.toThrow(/Polygon/)
})

it.each([
  ['another XML file', '<kml></kml>', /not <gpx>/],
  ['a cut file', gpx('<trk><trkseg>').slice(0, -6), /ends too early/],
  ['mismatched tags', gpx('<trk></rte>'), /not open/],
  ['text that is not XML', 'hello', /outside the root/],
  ['a point without a position', gpx('<wpt lat="x" lon="1"/>'), /lat from -90/],
  ['an empty file', '', /ends too early/],
])('rejects %s', async (_kind, text, message) => {
  await expect(read(text)).rejects.toThrow(message)
})

it('never expands entities a document defines', async () => {
  const { data } = await read(
    `<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]>${gpx('<wpt lat="1" lon="1"><name>&b;</name></wpt>').slice(39)}`,
  )

  expect(data.features[0]!.properties!.name).toBe('&b;')
})

it('reads another encoding from its declaration', async () => {
  const text = '<?xml version="1.0" encoding="ISO-8859-1"?><gpx><wpt lat="1" lon="1"><name>é</name></wpt></gpx>'
  const bytes = Uint8Array.from(text, character => character.charCodeAt(0))

  expect((await readGpx(new Blob([bytes]), { createWorker: null })).data.features[0]!.properties!.name).toBe('é')
})

it('reports the same however the text is cut', () => {
  const text = '<?xml version="1.0"?><!DOCTYPE a [<!ELEMENT a ANY>]><a x="1>2" y=\'&lt;\'><!-- > --><b/>one &amp; two<![CDATA[<c>]]></a>'
  const parse = (size: number): string => {
    let out = ''
    const handler: XmlHandler = {
      open: (name, attributes) => {
        out += `(${name}${JSON.stringify([...attributes])}`
      },
      text: value => {
        out += value
      },
      close: name => {
        out += `${name})`
      },
    }
    const tokenizer = new XmlTokenizer(handler, 'XML')

    for (let start = 0; start < text.length; start += size) tokenizer.push(text.slice(start, start + size))

    tokenizer.push('', true)

    return out
  }

  expect(parse(text.length)).toContain('one & two<c>a)')
  for (let size = 1; size < 12; size++) expect(parse(size)).toBe(parse(text.length))
})

it('builds a table', async () => {
  const { data } = await readGpxTable(new Blob([walk]), { createWorker: null })

  expect(data).toBeInstanceOf(ShapeTable)
  expect(data.length).toBe(3)
})

it.each([
  ['a long tag without attributes', `<gpx ${'a'.repeat(400_000)}></gpx>`],
  ['a large file on one line', `<gpx>${'<wpt lat="1" lon="2"/>'.repeat(50_000)}</gpx>`],
])('reads %s in linear time', async (_kind, text) => {
  const started = performance.now()

  await read(text)
  expect(performance.now() - started).toBeLessThan(3000)
})

it('ignores points nested inside extensions', async () => {
  const { data } = await read(
    gpx(`<trk><trkseg><trkpt lat="1" lon="2"><time>T1</time><extensions><x><trkpt lat="5" lon="5"/><times>7</times></x></extensions></trkpt>
      <trkpt lat="3" lon="4"/></trkseg></trk><wpt lat="1" lon="1"><trkpt lat="9" lon="9"/></wpt>`),
  )

  expect(data.features[0]!.geometry).toEqual({
    type: 'LineString',
    coordinates: [
      [2, 1],
      [4, 3],
    ],
  })
  expect(data.features[0]!.properties!.coordinateProperties).toEqual({ times: ['T1', null] })
  expect(data.features[1]!.geometry).toEqual({ type: 'Point', coordinates: [1, 1] })
})

it('leaves out an unreadable point and keeps the rest', async () => {
  const { data, warnings } = await read(
    gpx(
      '<trk><trkseg><trkpt lat="1" lon="2"><speed>3</speed></trkpt><trkpt lat="NaN" lon="NaN"/><trkpt lat="0x10" lon="1"/><trkpt lat="3" lon="4"/></trkseg></trk><wpt lat="x" lon="1"/>',
    ),
  )

  expect(data.features).toHaveLength(1)
  expect(data.features[0]!.properties!.coordinateProperties).toEqual({ speed: [3, null] })
  expect(warnings).toEqual([expect.stringMatching(/3 points without/)])
})

it('takes a declared UTF-16 that is not one as UTF-8', async () => {
  const { data } = await read('<?xml version="1.0" encoding="utf-16"?><gpx><wpt lat="1" lon="1"><name>é</name></wpt></gpx>\u0000\u0000')

  expect(data.features[0]!.properties!.name).toBe('é')
})

const written = async (geometry: { type: 'Point'; coordinates: number[] }, properties: Record<string, unknown> = {}) =>
  (await writeGpx({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry, properties }] })).text()

it('writes numbers, longitudes and times that GPX readers take', async () => {
  const text = await written({ type: 'Point', coordinates: [190, 1e-7, 0.1 + 0.2 - 0.3] }, { time: new Date(0), name: { first: 1 }, link: 'a&b' })

  expect(text).toContain('<wpt lat="0.0000001" lon="-170"><ele>0</ele><time>1970-01-01T00:00:00.000Z</time><link href="a&amp;b"/></wpt>')
  await expect(written({ type: 'Point', coordinates: [1, 95] })).rejects.toThrow(/latitudes/)
  await expect(written({ type: 'Point', coordinates: [1, 1] }, { time: 1_700_000_000_000 })).rejects.toThrow(/ISO 8601/)
})

it('writes the loose times that files hold', async () => {
  const times = ['2026-01-01T10:00:00+0000', '2026-01-01 10:00:00', '2026-01-01', '2026-01-01T12:00+02:00']
  const text = await Promise.all(times.map(time => written({ type: 'Point', coordinates: [179.999_999_999_9, 1] }, { time })))

  expect(text.map(value => /<time>(.*?)<\/time>/.exec(value)![1])).toEqual([
    '2026-01-01T10:00:00.000Z',
    '2026-01-01T10:00:00.000Z',
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T10:00:00.000Z',
  ])
  expect(text[0]).toContain('lon="-180"')
})
