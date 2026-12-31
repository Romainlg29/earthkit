import { VectorTileLayer } from '@mapbox/vector-tile'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile, type EncodedFeature } from './helpers/encodeVectorTile.js'
import { createProcessor } from './helpers/geojsonFixtures.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'
import { TILES } from './helpers/styleFixtures.js'
import { baseUrl, labelStyle, labelTile } from './helpers/symbolFixtures.js'

const COUNT = 12
const roads: EncodedFeature[] = Array.from({ length: COUNT }, (_unused, id) => ({
  type: 'LineString',
  id,
  geometry: [
    [
      [100, 100 + id * 300],
      [2000, 160 + id * 300],
      [3900, 100 + id * 300],
    ],
  ],
  properties: { kind: id % 2 === 0 ? 'street' : 'path' },
}))
const line = (id: string, color: string, kind: string) => ({
  id,
  type: 'line',
  source: 'base',
  'source-layer': 'roads',
  filter: ['==', ['get', 'kind'], kind],
  paint: { 'line-color': color, 'line-width': 3 },
})

const draw = async (layers: object[]) => {
  const processor = await createProcessor({ base: { type: 'vector', tiles: [TILES] } }, layers, {
    'https://maps.test/0/0/0.pbf': encodeVectorTile([{ name: 'roads', extent: 4096, features: roads }]),
  })
  const feature = vi.spyOn(VectorTileLayer.prototype, 'feature')
  const bucket = await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 0, zoom: 1 })

  return { bucket, decoded: feature.mock.calls.length }
}

afterEach(() => vi.restoreAllMocks())

describe('features read by several style layers', () => {
  it('are decoded once, and draw what each layer draws alone', async () => {
    const layers = [line('streets', '#ff0000', 'street'), line('paths', '#00ff00', 'path')]
    const { bucket, decoded } = await draw(layers)

    expect(decoded).toBe(COUNT)
    vi.restoreAllMocks()
    const streets = await draw([layers[0]!])

    vi.restoreAllMocks()
    const paths = await draw([layers[1]!])

    expect([...bucket.shapes!.positions]).toEqual([...streets.bucket.shapes!.positions, ...paths.bucket.shapes!.positions])
    expect([...bucket.shapes!.colors]).toEqual([...streets.bucket.shapes!.colors, ...paths.bucket.shapes!.colors])
  })

  it('do not count layers that draw nothing at this zoom', async () => {
    const { decoded } = await draw([line('streets', '#ff0000', 'street'), { ...line('late', '#00ff00', 'path'), minzoom: 10 }])

    expect(decoded).toBe(COUNT)
  })
  it('are decoded once for labels that face the viewer too', async () => {
    const style = labelStyle()
    const places = style.layers.find(layer => layer.id === 'places')!

    style.layers.push({ ...places, id: 'places-again' })
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const processor = await MapStyleProcessor.create(
      { style, baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const feature = vi.spyOn(VectorTileLayer.prototype, 'feature')
    const { symbols } = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })
    const read = feature.mock.contexts.map((layer, call) => `${(layer as VectorTileLayer).name}/${feature.mock.calls[call]![0]}`)

    expect(symbols!.sourceLayers.filter(name => name === places['source-layer']).length).toBeGreaterThan(1)
    expect(read.length).toBe(new Set(read).size)
  })
})
