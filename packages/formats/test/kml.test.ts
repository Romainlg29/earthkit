import { ShapeTable } from '@earthkit/globe/vector'
import { expect, it } from 'vitest'

import { readKmlTable } from '../src/kml-table.js'
import { readKml, writeKml } from '../src/kml.js'
import type { KmlReading } from '../src/kml/parseKml.js'

const kml = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>${body}</Document></kml>`
const read = (text: string, options: KmlReading = {}) => readKml(new Blob([text]), { createWorker: null, ...options })

const sites = kml(`
  <name>not a folder</name>
  <Style id="red"><LineStyle><color>800000ff</color><width>3</width></LineStyle><PolyStyle><color>ff00ff00</color><outline>0</outline></PolyStyle></Style>
  <StyleMap id="map"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair></StyleMap>
  <Schema id="s"><SimpleField type="int" name="floors"/></Schema>
  <Folder><name>Sites</name><Folder><name>North</name>
    <Placemark id="p1"><name>Tower</name><description><![CDATA[<style>p{}</style><p>Tall &amp; old</p><script>alert(1)</script><a href="x">more</a>]]></description>
      <styleUrl>#map</styleUrl><ExtendedData><Data name="owner"><value>city</value></Data><SchemaData><SimpleData name="floors">7</SimpleData></SchemaData></ExtendedData>
      <Point><altitudeMode>absolute</altitudeMode><coordinates> 2.35, 48.85, 35 </coordinates></Point></Placemark>
  </Folder></Folder>
  <Placemark><name>area</name><styleUrl>#later</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0,5 1,0,5 1,1,5 0,0,5</coordinates></LinearRing></outerBoundaryIs>
    <innerBoundaryIs><LinearRing><coordinates>0.2,0.1 0.8,0.1 0.8,0.7 0.2,0.1</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>
  <Placemark><name>mixed</name><MultiGeometry><Point><coordinates>1,1</coordinates></Point><LineString><coordinates>0,0 1,1</coordinates></LineString>
    <LineString><coordinates>2,2 3,3</coordinates></LineString></MultiGeometry></Placemark>
  <Placemark><name>walk</name><gx:Track><when>2026-01-01T10:00:00Z</when><when>2026-01-01T10:00:05Z</when><gx:coord>1 2 3</gx:coord><gx:coord>1.1 2.1 4</gx:coord></gx:Track></Placemark>
  <NetworkLink><Link><href>other.kml</href></Link></NetworkLink>
  <Style id="later"><PolyStyle><color>ff0000ff</color></PolyStyle></Style>`)

it('reads placemarks with their folders, data, styles and tracks', async () => {
  const { data, layers, warnings } = await read(sites, { heightOffsetMeters: 45 })

  expect(layers).toEqual(['Sites/North'])
  expect(data.features.map(feature => feature.properties!.name as string)).toEqual(['Tower', 'area', 'mixed', 'mixed', 'walk'])
  expect(data.features[0]).toEqual({
    type: 'Feature',
    id: 'p1',
    geometry: { type: 'Point', coordinates: [2.35, 48.85, 80] },
    properties: {
      name: 'Tower',
      description: 'Tall & old\nmore',
      folder: 'Sites/North',
      owner: 'city',
      floors: 7,
      stroke: '#ff0000',
      'stroke-opacity': 0,
      'stroke-width': 3,
      fill: '#00ff00',
      'fill-opacity': 1,
    },
  })
  // Clamped altitudes are ignored, and a style defined later still counts
  expect(data.features[1]!.geometry).toMatchObject({
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
      expect.any(Array),
    ],
  })
  expect(data.features[1]!.properties!.fill).toBe('#ff0000')
  expect(data.features.slice(2, 4).map(feature => feature.geometry!.type)).toEqual(['Point', 'MultiLineString'])
  expect(data.features[4]!.geometry).toEqual({
    type: 'LineString',
    coordinates: [
      [1, 2],
      [1.1, 2.1],
    ],
  })
  expect(data.features[4]!.properties!.coordinateProperties).toEqual({ times: ['2026-01-01T10:00:00Z', '2026-01-01T10:00:05Z'] })
  expect(warnings).toEqual(expect.arrayContaining([expect.stringMatching(/network links/), expect.stringMatching(/mix kinds/)]))
})

it('keeps the HTML of descriptions when asked', async () => {
  const { data } = await read(kml('<Placemark><description><![CDATA[<b>bold</b>]]></description></Placemark>'), { keepDescriptionHtml: true })

  expect(data.features[0]).toMatchObject({ geometry: null, properties: { description: '<b>bold</b>' } })
})

it.each([false, true])('writes what it reads back, compressed %s', async compressed => {
  const { data } = await read(sites)
  const blob = await writeKml(data, { compressed })
  const again = await readKml(blob, { createWorker: null })

  expect(again.data.features.map(feature => feature.geometry)).toEqual(data.features.map(feature => feature.geometry))
  expect(again.data.features[0]!.properties).toEqual({ ...data.features[0]!.properties, floors: '7' })
  expect(again.data.features[4]!.properties!.coordinateProperties).toEqual(data.features[4]!.properties!.coordinateProperties)
})

it.each([
  ['another XML file', '<gpx></gpx>', /not <kml>/],
  ['a projected coordinate', kml('<Placemark><name>n</name><Point><coordinates>600000,200000</coordinates></Point></Placemark>'), /placemark "n".*longitude/],
  ['a damaged archive', 'PK\u0003\u0004nothing', /KMZ archive is damaged/],
])('rejects %s', async (_kind, text, message) => {
  await expect(read(text)).rejects.toThrow(message)
})

it('strips unclosed tags in linear time', async () => {
  const started = performance.now()

  await read(kml(`<Placemark><description><![CDATA[${'<script <a '.repeat(50_000)}]]></description></Placemark>`))
  expect(performance.now() - started).toBeLessThan(2000)
})

it('builds a table', async () => {
  const { data, layers } = await readKmlTable(new Blob([sites]), { createWorker: null })

  expect(data).toBeInstanceOf(ShapeTable)
  expect(data.length).toBe(5)
  expect(layers).toEqual(['Sites/North'])
})
