import { VectorTileLayer } from '@mapbox/vector-tile'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { WorkerLayerTypeDescriptor } from '../src/plugins/styleLayerTypes.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile, type EncodedFeature } from './helpers/encodeVectorTile.js'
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

const draw = async (layers: object[], layerTypes: WorkerLayerTypeDescriptor[] = []) => {
  const { fetch } = createFakeFetch({ 'https://maps.test/0/0/0.pbf': encodeVectorTile([{ name: 'roads', extent: 4096, features: roads }]) })
  const style = { version: 8, sources: { base: { type: 'vector', tiles: [TILES] } }, layers }
  const processor = await MapStyleProcessor.create({ style, baseUrl, requestHeaders: {}, localFontFamily: 'x', layerTypes }, { fetch })
  const feature = vi.spyOn(VectorTileLayer.prototype, 'feature')
  const bucket = await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 0, zoom: 1 })

  const decoded = feature.mock.calls.length

  feature.mockRestore()

  return { bucket, decoded }
}

afterEach(() => vi.restoreAllMocks())

describe('features read by several style layers', () => {
  it('are decoded once, and draw what each layer draws alone', async () => {
    const layers = [line('streets', '#ff0000', 'street'), line('paths', '#00ff00', 'path')]
    const { bucket, decoded } = await draw(layers)

    expect(decoded).toBe(COUNT)
    const streets = await draw([layers[0]!])
    const paths = await draw([layers[1]!])

    expect([...bucket.shapes!.positions]).toEqual([...streets.bucket.shapes!.positions, ...paths.bucket.shapes!.positions])
    expect([...bucket.shapes!.colors]).toEqual([...streets.bucket.shapes!.colors, ...paths.bucket.shapes!.colors])
  })

  it('give a casing and its line the same roads', async () => {
    const casing = { ...line('casing', '#000000', 'street'), paint: { 'line-color': '#000000', 'line-width': 6 } }
    const layers = [casing, line('streets', '#ff0000', 'street')]
    const together = (await draw(layers)).bucket.shapes!
    const alone = [(await draw([layers[0]!])).bucket.shapes!, (await draw([layers[1]!])).bucket.shapes!]
    const vertices = alone[0]!.positions.length / 2

    expect([...together.positions]).toEqual(alone.flatMap(shapes => [...shapes.positions]))
    expect([...together.colors]).toEqual(alone.flatMap(shapes => [...shapes.colors]))
    expect([...together.indices]).toEqual([...alone[0]!.indices, ...alone[1]!.indices.map(index => index + vertices)])
  })

  it('are not the ones a custom layer gets, which it may change', async () => {
    const source = `export const change = () => ({ createTileBuilder: () => ({ addFeature: ({ properties }) => { properties.kind = 'changed' }, finish: () => null }) })`
    const type = { type: 'change', paint: {}, layout: {}, geometry: null, maximumReachPixels: 0, revision: 1 }
    const layerTypes = [{ ...type, module: { href: `data:text/javascript,${encodeURIComponent(source)}`, exportName: 'change' } }]
    const lines = [line('streets', '#ff0000', 'street'), line('streets-again', '#00ff00', 'street')]
    const change = { id: 'change', type: 'change', source: 'base', 'source-layer': 'roads' }
    const { bucket, decoded } = await draw([lines[0]!, change, lines[1]!], layerTypes)

    const { shapes } = (await draw(lines)).bucket

    expect(bucket.shapes!.positions).toEqual(shapes!.positions)
    expect(bucket.shapes!.colors).toEqual(shapes!.colors)
    // Once for the lines, once for the custom layer
    expect(decoded).toBe(COUNT * 2)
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
