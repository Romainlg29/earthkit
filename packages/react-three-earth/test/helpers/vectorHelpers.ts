import { describe, expect, it, vi } from 'vitest'

import { MapStyleSource } from '../../src/core/sources.js'
import { bucketKey, MapStyleOverlay } from '../../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../../src/vector/RefCountedCache.js'
import { GlyphAtlas, GlyphProvider, parseFontName, parseGlyphRange, type Glyph } from '../../src/vector/worker/glyphs.js'
import { CollisionGrid, layoutLineLabels, shapeText, type ShapingOptions } from '../../src/vector/worker/labels.js'
import { MapStyleProcessor, resolveTokens } from '../../src/vector/worker/MapStyleProcessor.js'
import { ShapeBuilder, splitIntoDashes } from '../../src/vector/worker/ShapeBuilder.js'
import { compileStyleLayers, toRgba } from '../../src/vector/worker/styleLayers.js'
import { PMTilesFetcher, resolveTemplate } from '../../src/vector/worker/tileSources.js'
import type { TileBucket } from '../../src/vector/worker/types.js'
import { createFakeFetch, encodeGlyphRange, encodePMTiles } from './encodeArchives.js'
import { encodeVectorTile } from './encodeVectorTile.js'

/** Area covered by a shape mesh's triangles (in tile units squared), counting overlaps twice. */
export const triangleArea = (positions: Float32Array, indices: Uint32Array, start = 0, count = indices.length): number => {
  let area = 0

  for (let index = start; index < start + count; index += 3) {
    const [cornerA, cornerB, cornerC] = [indices[index]!, indices[index + 1]!, indices[index + 2]!]
    const [ax, ay, bx, by, cx, cy] = [
      positions[cornerA * 2]!,
      positions[cornerA * 2 + 1]!,
      positions[cornerB * 2]!,
      positions[cornerB * 2 + 1]!,
      positions[cornerC * 2]!,
      positions[cornerC * 2 + 1]!,
    ]

    area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2
  }

  return area
}

/** A fake local glyph: every character is a 10 × 14 box with a 12-pixel advance (spaces: no bitmap). */
export const drawLocalGlyph = (_fontStack: string, codePoint: number): Glyph => ({
  id: codePoint,
  bitmap: codePoint === 32 ? null : new Uint8Array(16 * 20).fill(200),
  width: codePoint === 32 ? 0 : 10,
  height: codePoint === 32 ? 0 : 14,
  left: 1,
  top: -6,
  advance: 12,
})

export const square = (min: number, max: number) =>
  [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
    [min, min],
  ] as Array<[number, number]>

export const testStyle = (source: object) => {
  return {
    version: 8,
    sources: { base: source, unused: { type: 'raster', tiles: ['https://example.com/{z}/{x}/{y}.png'] } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': ['interpolate', ['linear'], ['zoom'], 0, '#000000', 10, '#ffffff'] } },
      { id: 'water', type: 'fill', source: 'base', 'source-layer': 'water', paint: { 'fill-color': '#0000ff', 'fill-opacity': 0.5 } },
      {
        id: 'roads',
        type: 'line',
        source: 'base',
        'source-layer': 'roads',
        filter: ['==', ['get', 'class'], 'primary'],
        paint: { 'line-color': '#ff0000', 'line-width': 4 },
      },
      { id: 'heat', type: 'heatmap', source: 'unused' },
      { id: 'places', type: 'symbol', source: 'base', 'source-layer': 'places', layout: { 'text-field': '{name}', 'text-size': 24 } },
    ],
  }
}

export const testTile = () => {
  return encodeVectorTile([
    { name: 'water', features: [{ type: 'Polygon', geometry: [square(0, 2048)] }] },
    {
      name: 'roads',
      features: [
        {
          type: 'LineString',
          geometry: [
            [
              [0, 3000],
              [4096, 3000],
            ],
          ],
          properties: { class: 'primary' },
        },
        {
          type: 'LineString',
          geometry: [
            [
              [0, 3500],
              [4096, 3500],
            ],
          ],
          properties: { class: 'minor' },
        },
      ],
    },
    { name: 'places', features: [{ type: 'Point', geometry: [[[1000, 1000]]], properties: { name: 'Fuji' } }] },
  ])
}

export const lookup = (_fontStack: string, codePoint: number) => {
  const glyph = drawLocalGlyph('', codePoint)

  return { ...glyph, x: 0, y: 0 }
}
export const options: ShapingOptions = { maximumWidthEms: 0, lineHeightEms: 1.2, letterSpacingEms: 0, anchor: 'center', justify: 'center' }

export const baseUrl = 'https://maps.test/styles/style.json'

export const overlayWithSource = (maximumZoom: number) => {
  const overlay = new MapStyleOverlay({ style: { version: 8, sources: {}, layers: [] }, baseUrl: 'https://maps.test/', createWorker: null })

  overlay.summary = {
    sources: [{ id: 'base', minimumZoom: 0, maximumZoom }],
    backgroundByZoom: [],
    skippedLayers: [],
    attributions: [],
    backgroundPatternByZoom: [],
    missingBackgroundImages: [],
    spriteImageIds: [],
    customLayerTypes: [],
    missingLayerTypes: [],
  }

  return overlay as unknown as {
    calculateLevel(range: number[]): number
    getRegionTiles(range: number[], level: number): Array<{ key: string; textOnly: boolean; column: number }>
  }
}
