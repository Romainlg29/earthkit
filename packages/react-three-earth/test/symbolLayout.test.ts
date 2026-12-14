import { describe, expect, it } from 'vitest'

import { bucketKey } from '../src/vector/MapStyleOverlay.js'
import { featureKey } from '../src/vector/worker/featureState.js'
import { lineLabelPaths } from '../src/vector/worker/labels.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { SYMBOL_ALLOW_OVERLAP, SYMBOL_KEEP_UPRIGHT, SYMBOL_LINE } from '../src/vector/worker/symbols.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { baseUrl, labelStyle, labelTile } from './helpers/symbolFixtures.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'

describe('labels facing the viewer in the worker, feature identity', () => {
  it('keeps the feature each label belongs to, and answers feature queries for labels hit on the screen', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const processor = await MapStyleProcessor.create(
      { style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const symbols = (await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })).symbols!

    expect(symbols.sourceLayers).toEqual(['roads', 'roads', 'places', 'places'])
    expect([...symbols.featureIndices]).toEqual([0, 0, 0, 1])
    const hit = { sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, layerId: 'places', sourceLayer: 'places', featureIndex: 0 }
    const features = await processor.queryRenderedFeatures({
      geometry: [{ x: 0, y: 0 }],
      tiles: [],
      layers: null,
      filter: null,
      tolerancePixels: 0,
      screenLabels: [hit],
    })

    expect(features.map(feature => [feature.layer.id, feature.properties.name])).toEqual([['places', 'Fuji']])
    // Layer and filter options apply to them too.
    expect(
      await processor.queryRenderedFeatures({
        geometry: [{ x: 0, y: 0 }],
        tiles: [],
        layers: ['roads'],
        filter: null,
        tolerancePixels: 0,
        screenLabels: [hit],
      }),
    ).toEqual([])
    expect(
      await processor.queryRenderedFeatures({
        geometry: [{ x: 0, y: 0 }],
        tiles: [],
        layers: null,
        filter: ['==', ['get', 'rank'], 1],
        tolerancePixels: 0,
        screenLabels: [hit],
      }),
    ).toEqual([])
  })
})

describe('labels facing the viewer in the worker, point labels around their anchor', () => {
  it('lays out point labels around their anchor for symbol requests, with sizes at the tile zoom and the next', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const processor = await MapStyleProcessor.create(
      { style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const bucket = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })

    expect(bucket.shapes).toBeNull()
    expect(bucket.text).toBeNull()
    const symbols = bucket.symbols!

    // The two road names come first, in layer order; point labels follow.
    expect(symbols.keys).toEqual(['road-names\u0000Long Road Name', 'road-names\u0000Long Road Name', 'places\u0000Fuji', 'over\u0000Over'])
    const points = 2

    expect([...symbols.anchors.subarray(points * 2)]).toEqual([1000, 1000, 2000, 1000])
    expect([...symbols.sizes.subarray(points * 2)]).toEqual([12, 20, 12, 12])
    expect([...symbols.sortKeys.subarray(points)]).toEqual([2, 0])
    expect([...symbols.paddings.subarray(points)]).toEqual([3, 2])
    expect(symbols.flags[points]).toBe(0)
    expect(symbols.flags[points + 1]).toBe(SYMBOL_ALLOW_OVERLAP)
    expect([...symbols.layerIndices.subarray(points)]).toEqual([2, 3])
    // "Fuji": 4 glyphs of 12-pixel advances, centred on the anchor, in pixels of a 24 px font.
    const [left, top, right, bottom] = symbols.boxes.subarray(points * 4, points * 4 + 4)

    expect(left).toBeCloseTo(-24)
    expect(right).toBeCloseTo(24)
    expect(top!).toBeLessThan(0)
    expect(bottom!).toBeGreaterThan(0)
    const roadGlyphs = 'LongRoadName'.length * 2

    expect(symbols.indices.length).toBe((roadGlyphs + 4 + 4) * 6)
    expect(symbols.labelIndices[0]).toBe(0)
    expect(symbols.labelIndices.at(-1)).toBe(3)
    // Point glyphs carry no glyph index; line glyphs carry their own.
    expect(symbols.glyphIndices.at(-1)).toBe(-1)
    expect(symbols.glyphIndices[0]).toBe(0)
    // text-opacity is baked into the colours; the halo width stays in pixels.
    const fujiVertex = roadGlyphs * 4

    expect([...symbols.colors.subarray(fujiVertex * 4, fujiVertex * 4 + 4)]).toEqual([16, 32, 48, 128])
    expect(symbols.haloWidths[fujiVertex]).toBe(2)
  })
})

describe('labels facing the viewer in the worker, draped tiles and GeoJSON sources', () => {
  it('leaves every label out of draped tiles when labels face the viewer', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const draped = await MapStyleProcessor.create({ style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x' }, { fetch, drawLocalGlyph })
    const screen = await MapStyleProcessor.create(
      { style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const request = { sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10 }

    expect((await draped.processTile(request)).text?.indices.length).toBeGreaterThan(0)
    expect((await screen.processTile(request)).text).toBeNull()
  })

  it('lays out labels of GeoJSON sources, whose layers have no source-layer, with the query and state keys of their single layer', async () => {
    const { fetch } = createFakeFetch({})
    const data = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', id: 7, properties: { name: 'Peak' }, geometry: { type: 'Point', coordinates: [10, 10] } }],
    }
    const style = {
      version: 8,
      sources: { peaks: { type: 'geojson', data } },
      layers: [
        {
          id: 'peak-names',
          type: 'symbol',
          source: 'peaks',
          layout: { 'text-field': ['get', 'name'] },
          paint: { 'text-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ff0000', '#000000'] },
        },
      ],
    }
    const processor = await MapStyleProcessor.create(
      { style, baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const bucket = await processor.processTile({ sourceId: 'peaks', x: 0, y: 0, z: 0, zoom: 0, symbols: true })

    expect(bucket.symbols?.keys).toEqual(['peak-names\u0000Peak'])
    expect(bucket.rebuildFeatureKeys).toEqual([featureKey('peaks', undefined, 7)])
    const hit = { sourceId: 'peaks', x: 0, y: 0, z: 0, zoom: 0, layerId: 'peak-names', sourceLayer: bucket.symbols!.sourceLayers[0]!, featureIndex: 0 }
    const features = await processor.queryRenderedFeatures({
      geometry: [{ x: 0, y: 0 }],
      tiles: [],
      layers: null,
      filter: null,
      tolerancePixels: 0,
      screenLabels: [hit],
    })

    expect(features.map(feature => [feature.id, feature.properties.name])).toEqual([[7, 'Peak']])
  })
})

describe('labels facing the viewer in the worker, line label roads and symbol tile keys', () => {
  it('stores the road around each line label anchor and every glyph offset along it', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const processor = await MapStyleProcessor.create(
      { style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const symbols = (await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })).symbols!

    expect(symbols.flags[0]! & SYMBOL_LINE).toBe(SYMBOL_LINE)
    expect(symbols.flags[0]! & SYMBOL_KEEP_UPRIGHT).toBe(SYMBOL_KEEP_UPRIGHT)
    expect(symbols.flags[2]! & SYMBOL_LINE).toBe(0)
    // The path is a run of points on the road (y = 3000), with the anchor inside it.
    const start = symbols.lineStarts[0]!
    const length = symbols.lineLengths[0]!
    const anchor = symbols.lineAnchors[0]!

    expect(length).toBeGreaterThanOrEqual(2)
    expect(anchor).toBeLessThan(length)
    for (let point = 0; point < length; point++) expect(symbols.linePoints[(start + point) * 2 + 1]).toBe(3000)

    expect(symbols.linePoints[(start + anchor) * 2]).toBe(symbols.anchors[0])
    expect(symbols.maximumAngles[0]).toBeCloseTo((45 * Math.PI) / 180)
    // "Long Road Name": 12 drawn glyphs, offsets from the label middle, symmetric and increasing.
    const first = symbols.glyphStarts[0]!
    const count = symbols.glyphCounts[0]!

    expect(count).toBe(12)
    const offsets = [...symbols.glyphOffsets.subarray(first, first + count)]

    for (let glyph = 1; glyph < count; glyph++) expect(offsets[glyph]!).toBeGreaterThan(offsets[glyph - 1]!)

    expect(offsets[0]! + offsets.at(-1)!).toBeCloseTo(0)
    expect(symbols.glyphHalfWidths[first]).toBeCloseTo(6)
    // Point labels keep no path.
    expect(symbols.lineLengths[2]).toBe(0)
    expect(symbols.glyphCounts[2]).toBe(0)
  })

  it('keys symbol tiles apart from draped tiles of the same coordinates', () => {
    const request = { sourceId: 'base', x: 1, y: 2, z: 10, zoom: 11 }

    expect(bucketKey({ ...request, symbols: true })).not.toBe(bucketKey(request))
    expect(bucketKey({ ...request, symbols: true })).toBe('s:11/10/1/2/base')
  })
})

describe('line labels on the screen', () => {
  it('keeps the stretch of line around each anchor, one window on each side, with the anchor among its points', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 2000, y: 1000 },
    ]
    const paths = lineLabelPaths(line, 200, { spacingUnits: 3000, center: false, extent: 4096, windowUnits: 300 })

    expect(paths).toHaveLength(1)
    const { points, anchorIndex } = paths[0]!

    // The anchor sits halfway along (1500 units: x = 1000, y = 500); the window reaches 1200 to 1800.
    expect(points[anchorIndex]).toEqual({ x: 1000, y: 500 })
    expect(points).toEqual([
      { x: 1000, y: 200 },
      { x: 1000, y: 500 },
      { x: 1000, y: 800 },
    ])
    // A window over a corner keeps the corner.
    const wide = lineLabelPaths(line, 200, { spacingUnits: 3000, center: false, extent: 4096, windowUnits: 700 })[0]!

    expect(wide.points).toEqual([
      { x: 800, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 500 },
      { x: 1000, y: 1000 },
      { x: 1200, y: 1000 },
    ])
    expect(wide.anchorIndex).toBe(2)
    // Too short for the label, or an anchor outside the tile: nothing.
    expect(lineLabelPaths(line, 5000, { spacingUnits: 3000, center: false, extent: 4096, windowUnits: 300 })).toEqual([])
    expect(lineLabelPaths(line, 200, { spacingUnits: 3000, center: false, extent: 1000, windowUnits: 300 })).toEqual([])
  })
})

describe('variable anchors in the worker', () => {
  it('lays the text out centred and stores a shift per anchor, radial offset in pixels of a 24 px font', async () => {
    const style = labelStyle()

    style.layers = style.layers.filter(layer => layer.id === 'over') as typeof style.layers
    Object.assign(style.layers[0]!.layout!, { 'text-variable-anchor': ['top', 'left'], 'text-radial-offset': 0.5 })
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
    const processor = await MapStyleProcessor.create(
      { style, baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
      { fetch, drawLocalGlyph },
    )
    const symbols = (await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })).symbols!

    expect(symbols.keys).toEqual(['over\u0000Over'])
    expect(symbols.anchorShiftCounts[0]).toBe(2)
    const [left, top, right, bottom] = symbols.boxes

    expect(left! + right!).toBeCloseTo(0)
    const shifts = [...symbols.anchorShifts]

    // "top": the text below the point by half its height plus 12 px; "left": right of it by half its width plus 12 px.
    expect(shifts[0]).toBeCloseTo(0)
    expect(shifts[1]).toBeCloseTo(-top! + 12)
    expect(shifts[2]).toBeCloseTo(-left! + 12)
    expect(shifts[3]).toBeCloseTo(-(top! + bottom!) / 2)
  })
})
