import { describe, expect, it } from 'vitest'

import { bucketKey } from '../../src/vector/MapStyleOverlay.js'
import { Vector3 } from 'three'
import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { rayHitsTerrain } from '../../src/vector/symbols/ScreenSymbols.js'
import { boundBoxes, moveToAnchor, CollisionGrid, SymbolPlacement, type PlacementCandidate } from '../../src/vector/symbols/SymbolPlacement.js'
import { SymbolStateTexture, SYMBOL_STATE_WIDTH } from '../../src/vector/symbols/symbolMaterial.js'
import type { Glyph } from '../../src/vector/worker/glyphs.js'
import { lineLabelPaths, radialAnchorOffset, textOffsetForAnchor, variableAnchorShifts } from '../../src/vector/worker/labels.js'
import { featureKey } from '../../src/vector/worker/featureState.js'
import { iconPaddingPixels, MapStyleProcessor } from '../../src/vector/worker/MapStyleProcessor.js'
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
} from '../../src/vector/worker/symbols.js'
import { createFakeFetch } from './encodeArchives.js'
import { encodeVectorTile } from './encodeVectorTile.js'

/** Every character is a 10 × 14 box with a 12-pixel advance (spaces: no bitmap), as in vector.test.ts. */
export const drawLocalGlyph = (_fontStack: string, codePoint: number): Glyph => ({
  id: codePoint,
  bitmap: codePoint === 32 ? null : new Uint8Array(16 * 20).fill(200),
  width: codePoint === 32 ? 0 : 10,
  height: codePoint === 32 ? 0 : 14,
  left: 1,
  top: -6,
  advance: 12,
})

export const baseUrl = 'https://maps.test/style.json'

export const labelStyle = () => {
  return {
    version: 8,
    sources: { base: { type: 'vector', tiles: ['https://maps.test/tiles/{z}/{x}/{y}.pbf'], maxzoom: 14 } },
    layers: [
      { id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads', paint: { 'line-color': '#ff0000', 'line-width': 2 } },
      {
        id: 'road-names',
        type: 'symbol',
        source: 'base',
        'source-layer': 'roads',
        layout: { 'symbol-placement': 'line', 'text-field': '{name}', 'text-size': 12 },
      },
      {
        id: 'places',
        type: 'symbol',
        source: 'base',
        'source-layer': 'places',
        layout: {
          'text-field': '{name}',
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 12, 11, 20],
          'text-padding': 3,
          'symbol-sort-key': ['get', 'rank'],
        },
        filter: ['!=', ['get', 'name'], 'Over'],
        paint: { 'text-color': '#102030', 'text-halo-color': '#ffffff', 'text-halo-width': 2, 'text-opacity': 0.5 },
      },
      {
        id: 'over',
        type: 'symbol',
        source: 'base',
        'source-layer': 'places',
        filter: ['==', ['get', 'name'], 'Over'],
        layout: { 'text-field': '{name}', 'text-size': 12, 'text-allow-overlap': true },
      },
    ],
  }
}

export const labelTile = () => {
  return encodeVectorTile([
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
          properties: { name: 'Long Road Name' },
        },
      ],
    },
    {
      name: 'places',
      features: [
        { type: 'Point', geometry: [[[1000, 1000]]], properties: { name: 'Fuji', rank: 2 } },
        { type: 'Point', geometry: [[[2000, 1000]]], properties: { name: 'Over', rank: 1 } },
        // Outside the tile: its neighbour lays it out.
        { type: 'Point', geometry: [[[4200, 1000]]], properties: { name: 'Elsewhere', rank: 1 } },
      ],
    },
  ])
}

export const candidate = (key: string, x: number, y: number, options: Partial<PlacementCandidate> = {}): PlacementCandidate => {
  return {
    key,
    xPixels: x,
    yPixels: y,
    minimumXPixels: x - 20,
    minimumYPixels: y - 8,
    maximumXPixels: x + 20,
    maximumYPixels: y + 8,
    boxes: null,
    hidden: false,
    anchorShifts: null,
    anchorScale: 1,
    anchorIndex: 0,
    anchorBoxStart: 0,
    layerIndex: 0,
    sortKey: 0,
    allowOverlap: false,
    ignorePlacement: false,
    order: 0,
    fade: null,
    placed: false,
    match: null,
    ...options,
  }
}

/** A 16 × 16 image at pixel ratio 2 (8 × 8 map pixels). */
export const pin = { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(255), pixelRatio: 2, sdf: false }
export const peak = { ...pin, sdf: true }

export const iconSymbols = async (layers: object[]) => {
  const style = { ...labelStyle(), layers }
  const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
  const processor = await MapStyleProcessor.create(
    {
      style,
      baseUrl,
      requestHeaders: {},
      localFontFamily: 'x',
      screenSymbols: true,
      images: [
        ['pin', pin],
        ['peak', peak],
      ],
    },
    { fetch, drawLocalGlyph },
  )

  return processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true })
}

export const glyph = { width: 10, height: 14, left: 1, top: -6, advance: 12, x: 40, y: 60 }
export const shaped = (count: number) => ({
  glyphs: Array.from({ length: count }, (_value, index) => ({ glyph, codePoint: 65, x: index * 12 - 3, y: -20, scale: 1, centerX: index * 12 + 6 })),
  left: 0,
  top: -20,
  right: count * 12,
  bottom: 0,
})
export const label = (overrides: Partial<ScreenLabel> = {}): ScreenLabel => ({
  anchor: { x: 100, y: 200 },
  shaped: shaped(2),
  offset: { x: 0, y: 0 },
  rotationRadians: 0,
  sizePixels: 12,
  nextZoomSizePixels: 14,
  paddingPixels: 2,
  allowOverlap: false,
  ignorePlacement: false,
  layerIndex: 3,
  sortKey: 0,
  color: [10, 20, 30, 255],
  haloColor: [255, 255, 255, 128],
  haloWidthPixels: 1.5,
  key: 'label',
  sourceLayer: 'places',
  featureIndex: 7,
  ...overrides,
})
