import { describe, expect, it } from 'vitest'

import { boundBoxes, moveToAnchor } from '../src/vector/symbols/SymbolPlacement.js'
import { iconPaddingPixels } from '../src/vector/worker/MapStyleProcessor.js'
import { ICON_GLYPH_INDEX, SDF_ICON_GLYPH_INDEX, SYMBOL_ICON, SYMBOL_ICON_ONLY } from '../src/vector/worker/symbols.js'
import { candidate, iconSymbols } from './helpers/symbolsHelpers.js'

describe('icons, atlas images and icon-size', () => {
  it('lays an icon at the point under its text, from the image atlas, sized by icon-size', async () => {
    const bucket = await iconSymbols([
      {
        id: 'places',
        type: 'symbol',
        source: 'base',
        'source-layer': 'places',
        filter: ['==', ['get', 'name'], 'Fuji'],
        layout: { 'text-field': '{name}', 'text-size': 12, 'icon-image': 'pin', 'icon-size': 2 },
      },
    ])
    const symbols = bucket.symbols!

    expect(bucket.images).toEqual(['pin'])
    expect(symbols.keys).toEqual(['places\u0000Fuji\u0000pin'])
    expect(symbols.flags[0]! & (SYMBOL_ICON | SYMBOL_ICON_ONLY)).toBe(SYMBOL_ICON)
    // 8 map pixels at icon-size 1, centred; the icon keeps its own sizes (24 × icon-size), apart from the text's.
    expect([...symbols.iconBoxes.subarray(0, 4)]).toEqual([-4, -4, 4, 4])
    expect([...symbols.iconSizes.subarray(0, 2)]).toEqual([48, 48])
    expect([...symbols.sizes.subarray(0, 2)]).toEqual([12, 12])
    // The icon's quad comes first (drawn under the text), then the four glyphs.
    expect(symbols.glyphIndices[0]).toBe(ICON_GLYPH_INDEX)
    expect(symbols.glyphIndices[4]).toBe(-1)
    expect(symbols.indices.length).toBe((1 + 4) * 6)
    // Its colour stays the image's: white, at icon-opacity.
    expect([...symbols.colors.subarray(0, 4)]).toEqual([255, 255, 255, 255])
  })

  it('scales an icon alone by icon-size between zooms, tints SDF icons and records missing images', async () => {
    const bucket = await iconSymbols([
      {
        id: 'peaks',
        type: 'symbol',
        source: 'base',
        'source-layer': 'places',
        filter: ['==', ['get', 'name'], 'Fuji'],
        layout: { 'icon-image': 'peak', 'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 1, 11, 2] },
        paint: { 'icon-color': '#ff0000' },
      },
      { id: 'missing', type: 'symbol', source: 'base', 'source-layer': 'places', filter: ['==', ['get', 'name'], 'Over'], layout: { 'icon-image': 'nowhere' } },
    ])
    const symbols = bucket.symbols!

    expect(bucket.missingImages).toEqual(['nowhere'])
    expect(symbols.keys).toEqual(['peaks\u0000\u0000peak'])
    expect(symbols.flags[0]! & SYMBOL_ICON_ONLY).toBe(SYMBOL_ICON_ONLY)
    // The label scales as a 24 px font times icon-size; its corners are in image pixels at its pixel ratio.
    expect([...symbols.sizes]).toEqual([24, 48])
    expect([...symbols.boxes.subarray(0, 4)]).toEqual([-4, -4, 4, 4])
    expect(symbols.glyphIndices[0]).toBe(SDF_ICON_GLYPH_INDEX)
    expect([...symbols.colors.subarray(0, 4)]).toEqual([255, 0, 0, 255])
    // icon-padding is a Padding (four sides): its widest side, MapLibre's default 2.
    expect(symbols.paddings[0]).toBe(2)
  })
})

describe('icons, padding and variable anchors', () => {
  it('reads icon-padding as its widest side', () => {
    expect(iconPaddingPixels({ values: [1, 6, 2, 3] })).toBe(6)
    expect(iconPaddingPixels(4)).toBe(4)
  })

  it('moves only the text box with a variable anchor; the icon box stays at the point', () => {
    const label = candidate('label', 200, 200, {
      anchorShifts: new Float32Array([0, 0, 10, 0]),
      anchorBoxStart: 4,
      boxes: [190, 190, 210, 210, 180, 212, 220, 228],
    })

    boundBoxes(label)
    moveToAnchor(label, 1)
    expect(label.boxes).toEqual([190, 190, 210, 210, 190, 212, 230, 228])
    expect([label.minimumXPixels, label.maximumXPixels]).toEqual([190, 230])
  })
})
