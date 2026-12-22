import { describe, expect, it } from 'vitest'

import { Extrusions, type ExtrusionFrame } from '../src/vector/extrusions/Extrusions.js'
import { createExtrusionTile, initializeGrid, type ExtrusionTile } from '../src/vector/extrusions/extrusionTiles.js'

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
    const extrusions = new Extrusions({ summary: null, maximumZoom: 14, opacity: 1, acquireExtrusionTile }) as unknown as GroundReads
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
  it('is loading while a tile downloads, but asks for no frames until it arrives', () => {
    const { extrusions, tile } = groundReads()
    const frames = extrusions as unknown as { readingGround: boolean }

    expect(frames.readingGround).toBe(true)
    tile.loaded = false
    expect(extrusions.loading).toBe(true)
    expect(frames.readingGround).toBe(false)
  })
})
