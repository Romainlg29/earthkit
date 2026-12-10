import { describe, expect, it } from 'vitest'

import { bucketKey } from '../src/vector/MapStyleOverlay.js'
import { Vector3 } from 'three'
import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { rayHitsTerrain } from '../src/vector/symbols/ScreenSymbols.js'
import { boundBoxes, moveToAnchor, CollisionGrid, SymbolPlacement, type PlacementCandidate } from '../src/vector/symbols/SymbolPlacement.js'
import { SymbolStateTexture, SYMBOL_STATE_WIDTH } from '../src/vector/symbols/symbolMaterial.js'
import type { Glyph } from '../src/vector/worker/glyphs.js'
import { lineLabelPaths, radialAnchorOffset, textOffsetForAnchor, variableAnchorShifts } from '../src/vector/worker/labels.js'
import { featureKey } from '../src/vector/worker/featureState.js'
import { iconPaddingPixels, MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import {
  ICON_GLYPH_INDEX,
  SDF_ICON_GLYPH_INDEX,
  SymbolBuilder,
  SYMBOL_ALLOW_OVERLAP,
  SYMBOL_ICON,
  SYMBOL_ICON_ONLY,
  SYMBOL_KEEP_UPRIGHT,
  SYMBOL_LINE,
  type ScreenLabel,
} from '../src/vector/worker/symbols.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { drawLocalGlyph, baseUrl, labelStyle, labelTile, candidate, peak, glyph, label } from './helpers/symbolsHelpers.js'

describe('labels facing the viewer, in the worker (1 of 4)', () => {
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

describe('labels facing the viewer, in the worker (2 of 4)', () => {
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

describe('labels facing the viewer, in the worker (3 of 4)', () => {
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

describe('labels facing the viewer, in the worker (4 of 4)', () => {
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

describe('CollisionGrid', () => {
  it('finds boxes overlapping across cells, and none that only touch', () => {
    const grid = new CollisionGrid(64)

    grid.reset(500, 300)
    grid.insert(50, 50, 150, 80)
    expect(grid.hits(140, 70, 200, 90)).toBe(true)
    expect(grid.hits(150, 50, 200, 80)).toBe(false)
    // Boxes partly off the screen are clamped into the grid.
    grid.insert(-50, -50, 10, 10)
    expect(grid.hits(-10, -10, 0, 0)).toBe(true)
    grid.reset(500, 300)
    expect(grid.hits(140, 70, 200, 90)).toBe(false)
  })
})

describe('SymbolPlacement (1 of 2)', () => {
  it('places top layers first, then by sort key, and hides what collides', () => {
    const placement = new SymbolPlacement()
    const low = candidate('a', 100, 100, { layerIndex: 1 })
    const high = candidate('b', 110, 100, { layerIndex: 2 })
    const sortedFirst = candidate('c', 300, 100, { sortKey: 1 })
    const sortedSecond = candidate('d', 310, 100, { sortKey: 5, order: -1 })

    placement.place([low, high, sortedSecond, sortedFirst], 800, 600)
    expect(high.placed).toBe(true)
    expect(low.placed).toBe(false)
    expect(sortedFirst.placed).toBe(true)
    expect(sortedSecond.placed).toBe(false)
  })

  it('lets allow-overlap labels through and ignore-placement labels leave no box', () => {
    const placement = new SymbolPlacement()
    const first = candidate('a', 100, 100, { ignorePlacement: true, layerIndex: 3 })
    const second = candidate('b', 105, 100, { layerIndex: 2 })
    const third = candidate('c', 110, 100, { allowOverlap: true, layerIndex: 1 })

    placement.place([first, second, third], 800, 600)
    expect([first.placed, second.placed, third.placed]).toEqual([true, true, true])
  })

  it('does not place labels off the screen', () => {
    const placement = new SymbolPlacement()
    const outside = candidate('a', -100, 100)

    placement.place([outside], 800, 600)
    expect(outside.placed).toBe(false)
  })

  it('drops duplicates of the same label from overlapping tiles, and carries the fade to its replacement', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0.2 })
    const parent = candidate('town', 200, 200, { order: 2 })
    const child = candidate('town', 203, 201, { order: 1 })

    placement.place([parent, child], 800, 600)
    // The child places first (lower order); the parent repeats it.
    expect(child.placed).toBe(true)
    expect(parent.fade).toBeNull()
    placement.fade(0.1)
    expect(child.fade!.opacity).toBeCloseTo(0.5)
    // The parent tile goes away; a new copy of the child (another zoom) takes over its fade state.
    const replacement = candidate('town', 205, 202)

    placement.place([replacement], 800, 600)
    expect(replacement.fade).toBe(child.fade)
    placement.fade(0.1)
    expect(replacement.fade!.opacity).toBeCloseTo(1)
  })
})

describe('SymbolPlacement (2 of 2)', () => {
  it('keeps a label that shows over an equal one that would replace it', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0 })
    const shown = candidate('a', 100, 100, { order: 5 })

    placement.place([shown], 800, 600)
    placement.fade(0.016)
    const newcomer = candidate('b', 110, 100, { order: 0 })

    placement.place([newcomer, shown], 800, 600)
    expect(shown.placed).toBe(true)
    expect(newcomer.placed).toBe(false)
  })

  it('fades collided labels out and forgets them once hidden and unseen', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0.3 })
    const label = candidate('a', 100, 100)

    placement.place([label], 800, 600)
    expect(placement.fade(0.3)).toBe(false)
    expect(label.fade!.opacity).toBe(1)
    placement.place([], 800, 600)
    expect(placement.fade(0.15)).toBe(true)
    expect(label.fade!.opacity).toBeCloseTo(0.5)
    placement.fade(0.15)
    expect(placement.fadeCount).toBe(0)
  })
})

describe('SymbolStateTexture', () => {
  it('hands out slot ranges, reuses freed ones and grows when full', () => {
    const state = new SymbolStateTexture()
    const firstAllocation = state.allocate(600)
    const secondAllocation = state.allocate(300)

    expect([firstAllocation, secondAllocation]).toEqual([0, 600])
    state.write(firstAllocation, 10, 20, 0.5, 1)
    state.release(firstAllocation, 600)
    expect(state.data[3]).toBe(0)
    expect(state.allocate(500)).toBe(0)
    const thirdAllocation = state.allocate(SYMBOL_STATE_WIDTH)

    expect(thirdAllocation).toBe(900)
    expect(state.capacity).toBe(SYMBOL_STATE_WIDTH * 2)
    // Freed neighbours merge back into one range.
    state.release(0, 500)
    state.release(600, 300)
    state.release(500, 100)
    expect(state.allocate(900)).toBe(0)
  })
})
