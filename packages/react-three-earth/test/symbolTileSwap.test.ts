import { PerspectiveCamera } from 'three'
import { describe, expect, it } from 'vitest'

import { ScreenSymbols, type ScreenSymbolsHost, type SymbolFrame, symbolTileKey } from '../src/vector/symbols/ScreenSymbols.js'
import type { SymbolTile } from '../src/vector/symbols/symbolTiles.js'
import { GlyphAtlasTexture, ImageAtlasTexture } from '../src/vector/VectorTileMeshes.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import type { TileBucket, TileRequest } from '../src/vector/worker/types.js'
import { ViewMorph } from '../src/view/ViewMorph.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { drawLocalGlyph } from './helpers/glyphFixtures.js'
import { baseUrl, labelStyle, labelTile } from './helpers/symbolFixtures.js'

const FRAME_MILLISECONDS = 16
/** The same ground, laid out for two zooms: the second takes over from the first as the camera nears. */
const far: TileRequest = { sourceId: 'base', x: 1, y: 2, z: 10, zoom: 10, symbols: true }
const near: TileRequest = { ...far, zoom: 11 }

/** Labels whose requested tiles the test chooses. */
class ChosenTiles extends ScreenSymbols {
  wanted: TileRequest[] = [far]

  protected override requestTiles(): void {
    for (const request of this.wanted) if (!this.tiles.has(symbolTileKey(request))) this.addTile(symbolTileKey(request), request)

    this.requestedKeys = new Set(this.wanted.map(symbolTileKey))
  }

  tile(request: TileRequest): SymbolTile | undefined {
    return this.tiles.get(symbolTileKey(request))
  }
}

const createLabels = async (): Promise<ChosenTiles> => {
  const { fetch } = createFakeFetch({ 'https://maps.test/tiles/10/1/2.pbf': labelTile() })
  const processor = await MapStyleProcessor.create(
    { style: labelStyle(), baseUrl, requestHeaders: {}, localFontFamily: 'x', screenSymbols: true },
    { fetch, drawLocalGlyph },
  )
  const buckets = new Map<string, TileBucket>()

  for (const request of [far, near]) buckets.set(symbolTileKey(request), await processor.processTile(request))

  return new ChosenTiles({
    summary: {} as ScreenSymbolsHost['summary'],
    glyphAtlas: new GlyphAtlasTexture(),
    imageAtlas: new ImageAtlasTexture(),
    maximumZoom: 14,
    opacity: 1,
    acquireSymbolTile: request => ({ promise: Promise.resolve({ bucket: buckets.get(symbolTileKey(request))! }), release: () => {} }),
  } as ScreenSymbolsHost)
}

/** Runs frames one by one, with this many terrain reads in each. */
const createRunner = (labels: ChosenTiles) => {
  const camera = new PerspectiveCamera(50, 1, 10, 1e8)
  let timeMilliseconds = 1000

  return async (readsPerFrame: number): Promise<boolean> => {
    const surface = labels.tile(far)?.surface

    if (surface !== undefined && surface.length > 0) {
      camera.position.set(surface[0]!, surface[1]!, surface[2]!).multiplyScalar(1.001)
      camera.lookAt(0, 0, 0)
    }

    const needsFrame = labels.update({
      camera,
      widthPixels: 800,
      heightPixels: 800,
      zoom: 11,
      centerDistanceMeters: 6000,
      centerHeightMeters: 0,
      view: new ViewMorph(),
      sampleTerrainElevation: () => 100,
      elevationBudget: { remaining: readsPerFrame, milliseconds: 5 },
      timeMilliseconds,
      deltaSeconds: FRAME_MILLISECONDS / 1000,
      requestFrame: () => {},
    } satisfies SymbolFrame)

    timeMilliseconds += FRAME_MILLISECONDS
    await Promise.resolve()

    return needsFrame
  }
}

/** The names at a point fully shown (a road's name moves along it between two zooms). */
const shownNames = (labels: ChosenTiles): string[] => {
  const shown = labels.getScreenLabels().filter(label => label.opacity === 1 && label.glyphAnglesRadians === null)

  return shown.map(label => label.text).toSorted()
}

describe('label tiles that change places', () => {
  it.each([0, 1, 3, 5])('keep every name shown, whenever the new tile arrives (after %i frames)', async framesBefore => {
    const labels = await createLabels()
    const runFrame = createRunner(labels)

    for (let frame = 0; frame < 60 + framesBefore; frame++) await runFrame(512)

    const names = shownNames(labels)

    expect(names).toEqual(['Fuji', 'Over'])
    labels.wanted = [near]
    labels.summaryChanged()

    for (let frame = 0; frame < 30; frame++) {
      // One read a frame: the new tile's labels get their heights one after the other.
      await runFrame(1)
      expect(shownNames(labels), `frame ${frame}`).toEqual(names)
    }

    expect(labels.tile(far)).toBeUndefined()
    expect(labels.tile(near)?.drawn).toBe(true)
  })

  it.each([1, 512])('change places at rest too, drawing only the frames asked for (%i reads each)', async readsPerFrame => {
    const labels = await createLabels()
    const runFrame = createRunner(labels)

    for (let frame = 0; frame < 60; frame++) await runFrame(512)

    labels.wanted = [near]
    labels.summaryChanged()
    // The frame that asks for the tile, then the one it asks for when it arrives.
    await runFrame(readsPerFrame)
    let frames = 0

    while ((await runFrame(readsPerFrame)) && frames < 100) frames++

    expect(frames).toBeLessThan(60)
    expect(labels.loading).toBe(false)
    expect(labels.tile(far)).toBeUndefined()
    expect(labels.tile(near)?.drawn).toBe(true)
  })

  it('drops a tile nothing replaces at the next placement, and comes to rest', async () => {
    const labels = await createLabels()
    const runFrame = createRunner(labels)

    for (let frame = 0; frame < 60; frame++) await runFrame(512)

    labels.wanted = []
    labels.summaryChanged()
    for (let frame = 0; frame < 10; frame++) await runFrame(512)

    expect(labels.tile(far)).toBeUndefined()
    expect(labels.inspect().tilesDrawn).toBe(0)
  })
})
