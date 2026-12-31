import { PerspectiveCamera } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { setCameraView } from '../src/core/camera.js'
import { Extrusions, type ExtrusionFrame } from '../src/vector/extrusions/Extrusions.js'
import { createExtrusionTile, initializeGrid, type ExtrusionTile } from '../src/vector/extrusions/extrusionTiles.js'
import type { MapStyleSummary, TileBucket } from '../src/vector/worker/types.js'
import { ViewMorph } from '../src/view/ViewMorph.js'

describe('ground under buildings', () => {
  /** What the ground reads take of `Extrusions`: one held tile, its reads counted. */
  interface GroundReads {
    tiles: Map<string, ExtrusionTile>
    requestedKeys: Set<string>
    loading: boolean
    readElevations(frame: ExtrusionFrame): void
  }

  const groundReads = () => {
    const acquireExtrusionTile = () => ({ value: null, ready: new Promise<never>(() => {}), release: () => {} }) as never
    const extrusions = new Extrusions({ summary: null, maximumZoom: 14, opacity: 1, acquireExtrusionTile }, () => {}) as unknown as GroundReads
    const request = { sourceId: 'base', x: 8000, y: 6000, z: 14, zoom: 14, extrusions: true }
    const tile = createExtrusionTile('tile', request, acquireExtrusionTile())

    Object.assign(tile, { loaded: true, extrusions: {} })
    initializeGrid(tile)
    extrusions.tiles.set('tile', tile)
    extrusions.requestedKeys.add('tile')
    let reads = 0
    // No terrain under the tile's western half.
    const sampleTerrainElevation = (longitude: number) => {
      reads++

      return longitude < ((8000.5 / 2 ** 14) * 2 - 1) * Math.PI ? null : 100
    }
    const readAt = (timeMilliseconds: number, terrainVersion: number): number => {
      const before = reads

      extrusions.readElevations({
        timeMilliseconds,
        terrainVersion,
        sampleTerrainElevation,
        elevationBudget: { remaining: Infinity, milliseconds: Infinity },
      } as unknown as ExtrusionFrame)

      return reads - before
    }

    return { extrusions, tile, readAt }
  }

  it('reads the ground again only once the drawn terrain changed, so a city whose edges have no terrain comes to rest', () => {
    const { extrusions, tile, readAt } = groundReads()
    const points = tile.grid.length

    expect(readAt(0, 1)).toBe(points)
    expect(tile.gridUnknown).toBeGreaterThan(0)
    expect(readAt(600, 1)).toBe(0)
    expect(readAt(5000, 1)).toBe(0)
    expect(extrusions.loading).toBe(false)
    // New tiles: all of it, then rest again.
    expect(readAt(5100, 2)).toBe(points)
    expect(readAt(5200, 2)).toBe(0)
    expect(extrusions.loading).toBe(false)
    // Changed again soon after: the unknown points first, everything a second after the last full read.
    expect(readAt(5700, 3)).toBe(tile.gridUnknown)
    expect(extrusions.loading).toBe(true)
    expect(readAt(6200, 3)).toBe(points)
    expect(readAt(6900, 3)).toBe(0)
    expect(extrusions.loading).toBe(false)
  })
})

describe('frames asked for by buildings', () => {
  it('asks for none while tiles only download, and for one when a tile arrives', async () => {
    let arrive = (_bucket: { bucket: TileBucket }): void => {}
    const promise = new Promise<{ bucket: TileBucket }>(resolve => {
      arrive = resolve
    })
    const summary = {
      sources: [{ id: 'base', type: 'vector', minimumZoom: 0, maximumZoom: 14 }],
      extrusionLayers: [{ id: 'buildings', source: 'base', minimumZoom: 0, maximumZoom: 24 }],
    } as unknown as MapStyleSummary
    const extrusions = new Extrusions({ summary, maximumZoom: 14, opacity: 1, acquireExtrusionTile: () => ({ promise, release: () => {} }) }, () => {})
    const camera = new PerspectiveCamera(60, 1, 1, 1e8)
    const requestFrame = vi.fn()

    setCameraView(camera, { center: [7, 46], distanceMeters: 1000, headingDegrees: 0, pitchDegrees: -90 })
    const frame = {
      camera,
      widthPixels: 500,
      heightPixels: 500,
      view: new ViewMorph(),
      zoom: 14,
      timeMilliseconds: 1000,
      centerHeightMeters: 0,
      sunDirection: null,
      sampleTerrainElevation: null,
      elevationBudget: { remaining: Infinity, milliseconds: Infinity },
      requestFrame,
    } as unknown as ExtrusionFrame

    expect(extrusions.update(frame)).toBe(false)
    expect(extrusions.inspect().tilesRequested).toBeGreaterThan(0)
    expect(extrusions.loading).toBe(true)
    expect(requestFrame).not.toHaveBeenCalled()
    arrive({ bucket: {} as TileBucket })
    await promise
    expect(requestFrame).toHaveBeenCalled()
    extrusions.update(frame)
    expect(extrusions.loading).toBe(false)
  })
})
