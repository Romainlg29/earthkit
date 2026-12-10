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
import { drawLocalGlyph, baseUrl, labelStyle, labelTile, candidate, pin, peak, iconSymbols, glyph, shaped, label } from './helpers/symbolsHelpers.js'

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

describe('placing labels with one box per glyph', () => {
  it('lets a curved label sit where its bounding box overlaps another label but none of its glyphs do', () => {
    const placement = new SymbolPlacement()
    const point = candidate('point', 200, 200, { layerIndex: 2 })
    // An L-shaped road label around the point label's corner: its bounds cover the point label, its glyphs miss it.
    const road = candidate('road', 200, 200, {
      layerIndex: 1,
      minimumXPixels: 150,
      minimumYPixels: 150,
      maximumXPixels: 260,
      maximumYPixels: 260,
      boxes: [150, 150, 260, 160, 250, 150, 260, 260],
    })
    const crossing = candidate('crossing', 200, 200, {
      layerIndex: 0,
      minimumXPixels: 100,
      minimumYPixels: 195,
      maximumXPixels: 300,
      maximumYPixels: 205,
      boxes: [100, 195, 300, 205],
    })

    placement.place([point, road, crossing], 800, 600)
    expect([point.placed, road.placed, crossing.placed]).toEqual([true, true, false])
  })

  it('fades out a hidden label where it is, leaving its room to others', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 1 })
    const road = candidate('road', 200, 200, { layerIndex: 2 })

    placement.place([road], 800, 600)
    placement.fade(1)
    expect(road.fade?.opacity).toBe(1)
    // Its road no longer fits it on the screen: it keeps its fade state, fading out, and a label below takes the room.
    const hidden = candidate('road', 202, 200, { layerIndex: 2, hidden: true })
    const below = candidate('below', 200, 200, { layerIndex: 1 })

    placement.place([hidden, below], 800, 600)
    expect(hidden.fade).toBe(road.fade)
    expect(hidden.placed).toBe(false)
    expect(below.placed).toBe(true)
    placement.fade(0.5)
    expect(hidden.fade?.opacity).toBeCloseTo(0.5)
  })

  it("hands a hidden label's fade to the same label from another tile that fits", () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 1 })
    const road = candidate('road', 200, 200, { order: 0 })

    placement.place([road], 800, 600)
    placement.fade(1)
    const hidden = candidate('road', 201, 200, { order: 0, hidden: true })
    const otherTile = candidate('road', 203, 200, { order: 1 })

    placement.place([hidden, otherTile], 800, 600)
    expect(otherTile.fade).toBe(road.fade)
    expect(otherTile.placed).toBe(true)
    expect(hidden.fade).toBeNull()
  })
})

describe('variable anchors', () => {
  const box = { minimumX: -30, minimumY: -10, maximumX: 30, maximumY: 10 }

  it('shifts the centred box so the anchor names the side touching the point, then by the offset', () => {
    const shifts = variableAnchorShifts(box, ['center', 'left', 'top-right', 'bottom'], () => ({ x: 0, y: 0 }))

    expect(shifts).toEqual([0, 0, 30, 0, -30, 10, 0, -10])
    expect(variableAnchorShifts(box, ['left'], () => ({ x: 5, y: 1 }))).toEqual([35, 1])
  })

  it('points offsets away from the point (radial on a diagonal; text-offset by its size)', () => {
    expect(radialAnchorOffset('top', 2)).toEqual({ x: 0, y: 2 })
    expect(radialAnchorOffset('right', 2)).toEqual({ x: -2, y: 0 })
    const corner = radialAnchorOffset('bottom-left', 2)

    expect(corner.x).toBeCloseTo(Math.SQRT2)
    expect(corner.y).toBeCloseTo(-Math.SQRT2)
    expect(textOffsetForAnchor('top-right', { x: -1, y: -3 })).toEqual({ x: -1, y: 3 })
    expect(textOffsetForAnchor('center', { x: 1, y: 3 })).toEqual({ x: 0, y: 0 })
  })

  it('places a label at the first anchor that fits, and keeps the anchor it showed with', () => {
    const placement = new SymbolPlacement()
    const blocker = candidate('blocker', 230, 200, { layerIndex: 2 })
    // Box 40 × 16 around (200, 200); anchors: centre, then left of the point (shifted right 30), then right (shifted left 30).
    const shifts = new Float32Array([0, 0, 30, 0, -30, 0])
    const label = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([blocker, label], 800, 600)
    // Centre and "left" both hit the blocker at x 210-250; "right" sits at 150-190.
    expect(label.placed).toBe(true)
    expect(label.anchorIndex).toBe(2)
    expect(label.minimumXPixels).toBe(150)
    placement.fade(1)
    // The blocker gone, the label stays on the anchor it showed with rather than jumping back to the centre.
    const again = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([again], 800, 600)
    expect(again.anchorIndex).toBe(2)
    // Nowhere fits: not placed, left at the anchor it tried first.
    const wall = candidate('wall', 200, 200, { layerIndex: 2, minimumXPixels: 100, maximumXPixels: 300 })
    const blocked = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([wall, blocked], 800, 600)
    expect(blocked.placed).toBe(false)
    expect(blocked.anchorIndex).toBe(2)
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

describe('labels behind terrain', () => {
  const at = (longitudeDegrees: number, heightMeters: number) =>
    WGS84_ELLIPSOID.getCartographicToPosition(0, (longitudeDegrees * Math.PI) / 180, heightMeters, new Vector3()) as Vector3
  // A camera 1 km up at 0°, a label on the ground at 0.2° east (about 22 km).
  const camera = at(0, 1000)
  const label = at(0.2, 0)

  it('hides a label where the ground rises above the line of sight', () => {
    const ridge = (longitude: number) => (Math.abs((longitude * 180) / Math.PI - 0.1) < 0.02 ? 2000 : 0)

    expect(rayHitsTerrain(camera, label, ridge)).toBe(true)
  })

  it('keeps it over flat ground, a low bump, missing tiles and the slope it stands on', () => {
    expect(rayHitsTerrain(camera, label, () => 0)).toBe(false)
    // The line of sight is about 500 m up halfway: a 450 m hill stays under it.
    expect(rayHitsTerrain(camera, label, longitude => (Math.abs((longitude * 180) / Math.PI - 0.1) < 0.005 ? 450 : 0))).toBe(false)
    expect(rayHitsTerrain(camera, label, () => null)).toBe(false)
    // A label 300 m up a slope that rises all the way from the camera's valley.
    expect(rayHitsTerrain(camera, at(0.2, 300), longitude => ((longitude * 180) / Math.PI / 0.2) * 300)).toBe(false)
    // The same label behind a 300 m wall just in front of it, on flat ground: hidden.
    expect(rayHitsTerrain(camera, label, longitude => ((longitude * 180) / Math.PI > 0.195 ? 300 : 0))).toBe(true)
  })
})

describe('icons (1 of 2)', () => {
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

describe('icons (2 of 2)', () => {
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
