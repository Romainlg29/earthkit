import { describe, expect, it } from 'vitest'

import { LabelProjector } from '../src/vector/symbols/LabelProjector.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { SYMBOL_ABSOLUTE_HEIGHT } from '../src/vector/worker/symbols.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'
import { baseUrl, labelStyle, labelTile } from './helpers/symbolFixtures.js'

/** The labels of a tile whose places have these layout properties on top of their own. */
const placeLabels = async (layout: object) => {
  const style = labelStyle()
  const places = style.layers.find(layer => layer.id === 'places')!

  Object.assign(places.layout!, layout)
  const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
  const processor = await MapStyleProcessor.create({ style, baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true }, { fetch, drawLocalGlyph })
  const symbols = (await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })).symbols!

  return { symbols, index: symbols.sourceLayers.indexOf('places') }
}

/** What the projector adds to the ground's height, half way between the tile's zoom and the next. */
const raiseAt = ({ symbols, index }: Awaited<ReturnType<typeof placeLabels>>, groundHeightMeters: number): number => {
  const projector = new LabelProjector() as unknown as { labelState: Float64Array; raise(tile: object, index: number, ground: number): number }

  projector.labelState[4] = 0.5

  return projector.raise({ symbols, raises: new Float32Array(symbols.keys.length) }, index, groundHeightMeters)
}

describe('labels raised above the ground (symbol-height-offset)', () => {
  it('stay on the ground without it', async () => {
    const labels = await placeLabels({})

    expect([...labels.symbols.heightOffsets]).toEqual(new Array(labels.symbols.keys.length * 2).fill(0))
    expect(raiseAt(labels, 1200)).toBe(0)
  })

  it('stand that far above the ground, by feature and by zoom', async () => {
    const labels = await placeLabels({ 'symbol-height-offset': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 'rank'], 100], 11, 400] })
    const { symbols, index } = labels

    // Fuji has rank 2.
    expect([...symbols.heightOffsets.subarray(index * 2, index * 2 + 2)]).toEqual([200, 400])
    expect(raiseAt(labels, 1200)).toBe(300)
  })

  it('stand at a height above sea level whatever the ground, when their anchor is absolute', async () => {
    const labels = await placeLabels({ 'symbol-height-offset': 5000, 'symbol-height-anchor': 'absolute' })

    expect(labels.symbols.flags[labels.index]! & SYMBOL_ABSOLUTE_HEIGHT).not.toBe(0)
    expect(raiseAt(labels, 1200)).toBe(3800)
  })
})
