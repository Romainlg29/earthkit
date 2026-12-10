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
import { glyph, shaped, label } from './helpers/symbolsHelpers.js'

describe('SymbolBuilder', () => {
  it('hands out exactly sized arrays of the mesh types, 16-bit indices up to 65535 vertices and 32-bit past them', () => {
    const builder = new SymbolBuilder()

    builder.add(label())
    builder.add(
      label({
        key: 'road',
        shaped: shaped(3),
        line: {
          points: [
            { x: 0, y: 10 },
            { x: 50, y: 10 },
            { x: 100, y: 10 },
          ],
          anchorIndex: 1,
          maximumAngleRadians: 0.5,
          keepUpright: true,
        },
      }),
    )
    const mesh = builder.build()!

    for (const name of ['linePoints', 'glyphOffsets', 'glyphHalfWidths', 'glyphIndices', 'corners', 'uvs', 'labelIndices', 'haloWidths'] as const) {
      expect(mesh[name]).toBeInstanceOf(Float32Array)
    }

    expect(mesh.colors).toBeInstanceOf(Uint8Array)
    expect(mesh.haloColors).toBeInstanceOf(Uint8Array)
    expect(mesh.indices).toBeInstanceOf(Uint16Array)
    // The buffers are transferred to the main thread: each holds exactly its array.
    for (const array of [
      mesh.linePoints,
      mesh.glyphOffsets,
      mesh.glyphHalfWidths,
      mesh.glyphIndices,
      mesh.corners,
      mesh.uvs,
      mesh.labelIndices,
      mesh.colors,
      mesh.haloColors,
      mesh.haloWidths,
      mesh.indices,
    ]) {
      expect(array.buffer.byteLength).toBe(array.byteLength)
    }

    // Five glyphs, four vertices each.
    expect(mesh.labelIndices).toHaveLength(20)
    expect(mesh.corners).toHaveLength(40)
    expect(mesh.uvs).toHaveLength(40)
    expect(mesh.colors).toHaveLength(80)
    expect(mesh.indices).toHaveLength(30)
    expect(Array.from(mesh.labelIndices)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
    expect(Array.from(mesh.glyphIndices)).toEqual([-1, -1, -1, -1, -1, -1, -1, -1, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2])
    expect(Array.from(mesh.uvs.subarray(0, 8))).toEqual([40, 60, 56, 60, 56, 80, 40, 80])
    expect(Array.from(mesh.colors.subarray(0, 4))).toEqual([10, 20, 30, 255])
    expect(Array.from(mesh.haloColors.subarray(76, 80))).toEqual([255, 255, 255, 128])
    expect(mesh.haloWidths[19]).toBe(1.5)
    expect(Array.from(mesh.indices.subarray(24, 30))).toEqual([16, 17, 18, 16, 18, 19])
    expect(Array.from(mesh.linePoints)).toEqual([0, 10, 50, 10, 100, 10])
    expect(Array.from(mesh.glyphOffsets)).toEqual([-12, 0, 12])
    expect(Array.from(mesh.glyphHalfWidths)).toEqual([6, 6, 6])
    // The line label's first glyph: its bitmap's corners around its advance centre on the baseline.
    expect(Array.from(mesh.corners.subarray(16, 24))).toEqual([-9, -20, 7, -20, 7, 0, -9, 0])

    // 16,385 one-glyph labels: 65,540 vertices.
    const large = new SymbolBuilder()

    for (let index = 0; index < 16_385; index++) large.add(label({ shaped: shaped(1) }))

    const largeMesh = large.build()!

    expect(largeMesh.indices).toBeInstanceOf(Uint32Array)
    expect(largeMesh.indices).toHaveLength(16_385 * 6)
    expect(largeMesh.indices.buffer.byteLength).toBe(largeMesh.indices.byteLength)
    expect(Math.max(...largeMesh.indices)).toBe(65_539)
  })
})
