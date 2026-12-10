import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { GlyphAtlas, GlyphProvider, parseFontName, parseGlyphRange, type Glyph } from '../src/vector/worker/glyphs.js'
import { CollisionGrid, layoutLineLabels, shapeText, type ShapingOptions } from '../src/vector/worker/labels.js'
import { MapStyleProcessor, resolveTokens } from '../src/vector/worker/MapStyleProcessor.js'
import { ShapeBuilder, splitIntoDashes } from '../src/vector/worker/ShapeBuilder.js'
import { compileStyleLayers, toRgba } from '../src/vector/worker/styleLayers.js'
import { PMTilesFetcher, resolveTemplate } from '../src/vector/worker/tileSources.js'
import type { TileBucket } from '../src/vector/worker/types.js'
import { createFakeFetch, encodeGlyphRange, encodePMTiles } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { triangleArea, drawLocalGlyph, square, testStyle, lookup, options } from './helpers/vectorHelpers.js'

describe('style layers', () => {
  it('compiles filters and properties, numbers source groups and skips unsupported layers', () => {
    const { layers, skipped } = compileStyleLayers(testStyle({ type: 'vector' }).layers)

    expect(layers.map(layer => layer.id)).toEqual(['background', 'water', 'roads', 'places'])
    expect(skipped).toEqual(['heat'])
    const roads = layers.find(layer => layer.id === 'roads')!

    expect(roads.accepts(10, { type: 2, properties: { class: 'primary' } })).toBe(true)
    expect(roads.accepts(10, { type: 2, properties: { class: 'minor' } })).toBe(false)
    expect(roads.evaluateColor('line-color', 10, undefined)).toEqual([255, 0, 0, 255])
    expect(layers.find(layer => layer.id === 'background')!.evaluateColor('background-color', 5, undefined)).toEqual([128, 128, 128, 255])
  })

  it('skips a layer with an invalid expression instead of failing its tiles', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { layers, skipped } = compileStyleLayers([{ id: 'bad', type: 'line', source: 's', paint: { 'line-width': ['interpolate', ['linear'], ['zoom']] } }])

    expect(layers).toEqual([])
    expect(skipped).toEqual(['bad'])
    warn.mockRestore()
  })

  it('converts premultiplied style colours to straight-alpha bytes', () => {
    const { layers } = compileStyleLayers([{ id: 'fill', type: 'fill', source: 's', paint: { 'fill-color': 'rgba(255, 0, 0, 0.5)' } }])

    expect(layers[0]!.evaluateColor('fill-color', 0, undefined, 0.5)).toEqual([255, 0, 0, 64])
    expect(toRgba(undefined)).toEqual([0, 0, 0, 0])
  })

  it('resolves legacy {token} text fields', () => {
    expect(resolveTokens('{name} ({ref})', { name: 'Route', ref: 1 })).toBe('Route (1)')
    expect(resolveTokens('{missing}', {})).toBe('')
  })
})

describe('ShapeBuilder (1 of 4)', () => {
  it('triangulates polygons with holes', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.setColor([1, 2, 3, 4])
    const hole = [
      { x: 25, y: 25 },
      { x: 25, y: 75 },
      { x: 75, y: 75 },
      { x: 75, y: 25 },
    ]

    builder.addPolygons([[square(0, 100).map(([x, y]) => ({ x, y })), hole]])
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(100 * 100 - 50 * 50)
    expect([...mesh.colors.subarray(0, 4)]).toEqual([1, 2, 3, 4])
  })

  it('strokes a straight line to its width, mitred corners without overlap', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 10 },
    )
    let mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(1000)

    const corner = new ShapeBuilder()

    corner.setGroup(0)
    corner.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
      { width: 10, join: 'miter' },
    )
    mesh = corner.build()!
    // Two 100 × 10 bands meeting at a right angle, mitred: 2 × 1000 exactly.
    expect(triangleArea(mesh.positions, mesh.indices)).toBeCloseTo(2000)
  })
})

describe('ShapeBuilder (2 of 4)', () => {
  it('adds round caps and splits dashes', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 10, cap: 'round' },
    )
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(1000 + 0.9 * Math.PI * 25)
    const dashes = splitIntoDashes(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      [10, 10],
    )

    expect(dashes).toHaveLength(5)
    expect(dashes[1]).toEqual([
      { x: 20, y: 0 },
      { x: 30, y: 0 },
    ])
  })

  it('extends square caps past the line ends', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      { width: 2, cap: 'square' },
    )
    const { positions, indices } = builder.build()!

    expect(triangleArea(positions, indices)).toBeCloseTo(20 + 2 * 2)
    const xs = [...positions].filter((_value, index) => index % 2 === 0)

    expect(Math.min(...xs)).toBeCloseTo(-1)
    expect(Math.max(...xs)).toBeCloseTo(11)
  })
})

describe('ShapeBuilder (3 of 4)', () => {
  it('draws zero-length dashes with round caps as dots', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addLine(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { width: 4, cap: 'round', dashes: [0, 20] },
    )
    const mesh = builder.build()!

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(5 * 0.9 * Math.PI * 4)
  })

  it('fills round joins on the outer side only, around the line vertex, also with a gap', () => {
    const turn = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ]
    const solid = new ShapeBuilder()

    solid.setGroup(0)
    solid.addLine(turn, { width: 10, join: 'round' })
    let mesh = solid.build()!

    // Two full 100 × 10 bands plus a quarter disc of radius 5 (polygonal, so slightly less).
    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(2000 + (0.95 * (Math.PI * 25)) / 4)
    expect(triangleArea(mesh.positions, mesh.indices)).toBeLessThan(2000 + (Math.PI * 25) / 4 + 0.01)

    const casing = new ShapeBuilder()

    casing.setGroup(0)
    casing.addLine(turn, { width: 2, gapWidth: 10, join: 'round' })
    mesh = casing.build()!
    // The outer band (radii 5 to 7) gets a quarter annulus; the inner band none.
    const bands = 2 * 2 * 100 * 2

    expect(triangleArea(mesh.positions, mesh.indices)).toBeGreaterThan(bands + (0.95 * (Math.PI * (49 - 25))) / 4)
    expect(triangleArea(mesh.positions, mesh.indices)).toBeLessThan(bands + (Math.PI * (49 - 25)) / 4 + 0.01)
  })
})

describe('ShapeBuilder (4 of 4)', () => {
  it('records draw groups for consecutive layers of a source', () => {
    const builder = new ShapeBuilder()

    builder.setGroup(0)
    builder.addCircle({ x: 0, y: 0 }, 1)
    builder.setGroup(2)
    builder.addCircle({ x: 0, y: 0 }, 1)
    const { groups, indices } = builder.build()!

    expect(groups).toEqual([
      { group: 0, start: 0, count: indices.length / 2 },
      { group: 2, start: indices.length / 2, count: indices.length / 2 },
    ])
  })
})

describe('glyphs', () => {
  it('decodes a glyph range PBF', () => {
    const glyphs = parseGlyphRange(
      encodeGlyphRange('Noto Sans Regular', '0-255', [
        { id: 65, width: 12, height: 15, left: 1, top: -9, advance: 14 },
        { id: 32, width: 0, height: 0, left: 0, top: 0, advance: 6 },
      ]),
    )

    expect(glyphs).toHaveLength(2)
    expect(glyphs[0]).toMatchObject({ id: 65, width: 12, height: 15, left: 1, top: -9, advance: 14 })
    expect(glyphs[0]!.bitmap).toHaveLength(18 * 21)
    expect(glyphs[1]).toMatchObject({ id: 32, bitmap: null, advance: 6 })
  })

  it('packs glyphs into an atlas that only grows, and reports what changed', () => {
    const atlas = new GlyphAtlas()
    const first = atlas.add(20, 30, new Uint8Array(600))!
    const second = atlas.add(20, 30, new Uint8Array(600))!

    expect(second.y).toBe(first.y)
    expect(second.x).toBeGreaterThan(first.x)
    for (let index = 0; index < 400; index++) atlas.add(40, 40, new Uint8Array(1600))

    expect(atlas.height).toBeGreaterThan(256)
    const update = atlas.takeUpdate()!

    expect(update.glyphs).toHaveLength(402)
    expect(update.height).toBe(atlas.height)
    expect(atlas.takeUpdate()).toBeNull()
  })

  it('takes glyphs from the server, falls back to local ones, and requests each range once', async () => {
    const { fetch, requests } = createFakeFetch({
      'https://glyphs.test/Noto%20Sans%20Regular/0-255.pbf': encodeGlyphRange('Noto Sans Regular', '0-255', [
        { id: 65, width: 12, height: 15, left: 1, top: -9, advance: 14 },
      ]),
    })
    const provider = new GlyphProvider({
      glyphsUrl: 'https://glyphs.test/{fontstack}/{range}.pbf',
      requestHeaders: {},
      localFontFamily: 'sans-serif',
      fetch,
      drawLocalGlyph,
    })

    await Promise.all([provider.load('Noto Sans Regular', [65, 66]), provider.load('Noto Sans Regular', [65])])
    expect(provider.get('Noto Sans Regular', 65)).toMatchObject({ advance: 14 })
    expect(provider.get('Noto Sans Regular', 66)).toMatchObject({ advance: 12 }) // local
    expect(requests).toHaveLength(1)
  })

  it('reads weight and style from font names', () => {
    expect(parseFontName('Noto Sans Bold Italic,Arial Unicode MS Bold')).toEqual({ fontWeight: 'bold', fontStyle: 'italic' })
    expect(parseFontName('Open Sans Regular')).toEqual({ fontWeight: 'normal', fontStyle: 'normal' })
  })
})

describe('labels (1 of 2)', () => {
  it('centres a single line on its anchor', () => {
    const shaped = shapeText([{ text: 'ABCD', fontStack: 'f', scale: 1 }], options, lookup)!

    expect(shaped.glyphs).toHaveLength(4)
    expect(shaped.left).toBeCloseTo(-24)
    expect(shaped.right).toBeCloseTo(24)
  })

  it('wraps at spaces past the maximum width and aligns to the anchor', () => {
    const shaped = shapeText([{ text: 'AAAA BBBB CCCC', fontStack: 'f', scale: 1 }], { ...options, maximumWidthEms: 3, anchor: 'top-left' }, lookup)!

    expect(shaped.glyphs).toHaveLength(12)
    expect(shaped.left).toBeCloseTo(0)
    expect(shaped.top).toBeCloseTo(0)
    expect(shaped.bottom).toBeCloseTo(3 * 1.2 * 24)
  })

  it('places line labels along a line, upright, and not past its ends', () => {
    const shaped = shapeText([{ text: 'ROAD', fontStack: 'f', scale: 1 }], options, lookup)!
    const lineOptions = {
      pixelsToUnits: 8,
      spacingUnits: 2000,
      maximumAngleRadians: Math.PI / 4,
      keepUpright: true,
      paddingUnits: 0,
      center: false,
      extent: 4096,
    }
    const westward = layoutLineLabels(
      shaped,
      [
        { x: 4000, y: 100 },
        { x: 100, y: 100 },
      ],
      lineOptions,
    )

    expect(westward.length).toBeGreaterThan(0)
    const quads = westward[0]!.quads

    // Upright: reading order goes west to east even though the line runs east to west.
    expect(quads[0]!.corners[0].x).toBeLessThan(quads.at(-1)!.corners[0].x)
    expect(
      layoutLineLabels(
        shaped,
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        lineOptions,
      ),
    ).toEqual([])
  })
})

describe('labels (2 of 2)', () => {
  it('detects overlapping label boxes', () => {
    const grid = new CollisionGrid()

    grid.insert([{ minimumX: 0, minimumY: 0, maximumX: 100, maximumY: 100 }])
    expect(grid.overlaps([{ minimumX: 50, minimumY: 50, maximumX: 150, maximumY: 150 }])).toBe(true)
    expect(grid.overlaps([{ minimumX: 600, minimumY: 0, maximumX: 700, maximumY: 100 }])).toBe(false)
  })
})
