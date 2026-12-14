import { describe, expect, it } from 'vitest'

import { GlyphAtlas, GlyphProvider, parseFontName, parseGlyphRange } from '../src/vector/worker/glyphs.js'
import { CollisionGrid, layoutLineLabels, shapeText } from '../src/vector/worker/labels.js'
import { createFakeFetch, encodeGlyphRange } from './helpers/encodeArchives.js'
import { lookup, options } from './helpers/vectorTileFixtures.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'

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

describe('labels, anchors, wrapping and lines', () => {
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

describe('labels, overlapping boxes', () => {
  it('detects overlapping label boxes', () => {
    const grid = new CollisionGrid()

    grid.insert([{ minimumX: 0, minimumY: 0, maximumX: 100, maximumY: 100 }])
    expect(grid.overlaps([{ minimumX: 50, minimumY: 50, maximumX: 150, maximumY: 150 }])).toBe(true)
    expect(grid.overlaps([{ minimumX: 600, minimumY: 0, maximumX: 700, maximumY: 100 }])).toBe(false)
  })
})
