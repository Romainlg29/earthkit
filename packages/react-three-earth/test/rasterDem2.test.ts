import { describe, expect, it, vi } from 'vitest'

import { RasterDemSource } from '../src/core/sources.js'
import {
  buildDemTileSurface,
  buildPolarCapSurface,
  buildSurface,
  holdsFilledSea,
  demTileGeometricError,
  sampleRaster,
  webMercatorTileBounds,
  type ElevationRaster,
  type TerrainSurface,
} from '../src/tiles/dem/demSurface.js'
import type { DemImageDecoder } from '../src/tiles/dem/demTasks.js'
import { RasterDemTerrainPlugin } from '../src/tiles/RasterDemTerrainPlugin.js'
import { DemMeshBuilder } from '../src/tiles/dem/DemMeshBuilder.js'
import { demUnpackFactors } from '../src/vector/raster/rasterTiles.js'
import { earthCenteredToGeodetic, type GeodeticRadians } from '../src/core/geodesy.js'
import { WEB_MERCATOR_MAX_LATITUDE_RADIANS } from '../src/view/webMercator.js'
import { terrariumDecoder, fakeTiles, PluginTile, start, parse } from './helpers/rasterDemHelpers.js'

describe('RasterDemTerrainPlugin (2 of 5)', () => {
  it('draws past the data from kept rasters, down to a cell per pixel', async () => {
    const { plugin, tileset } = await start(0)
    const level0 = tileset.root.children[0]!

    await parse(plugin, level0)
    // 256-pixel rasters on 64-cell grids: two levels past the data.
    const child = level0.children[0]!

    expect(child.content!.uri).toBe('https://example.com/dem/0/0/0.png')
    // Served from the kept raster, with no request.
    expect(plugin.fetchData('https://example.com/dem/0/0/0.png')).toBeInstanceOf(ArrayBuffer)
    expect(plugin.fetchData('https://example.com/dem/1/0/0.png')).toBeUndefined()
    await parse(plugin, child)
    const grandchild = child.children[0]!

    expect(grandchild.content!.uri).toBe('https://example.com/dem/0/0/0.png')
    await parse(plugin, grandchild)
    expect(grandchild.children).toHaveLength(0)
  })

  it('lets the nearest ancestor the server has stand in for a missing tile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const requested: string[] = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
      const url = String(input)

      requested.push(url)

      return Promise.resolve(url.endsWith('/0/0/0.png') ? new Response(new Uint8Array(8)) : new Response(null, { status: 404 }))
    })

    try {
      const { plugin, tileset } = await start(3)
      const level0 = tileset.root.children[0]!

      await parse(plugin, level0)
      const child = level0.children[0]!
      const served = await plugin.fetchData(child.content!.uri)

      expect(served).toBeInstanceOf(ArrayBuffer)
      expect(requested).toEqual(['https://example.com/dem/1/0/1.png', 'https://example.com/dem/0/0/0.png'])
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no elevation tiles at zoom 1 .* set maximumZoom to 0/))
      // The child reads the zoom 0 raster, and so do its children, with no further request.
      await parse(plugin, child)
      expect(child.children[0]!.content!.uri).toBe('https://example.com/dem/0/0/0.png')
      expect(plugin.fetchData('https://example.com/dem/0/0/0.png')).toBeInstanceOf(ArrayBuffer)
      // Asked again (the tile reloaded), the missing tile goes straight to its stand-in.
      requested.length = 0
      await plugin.fetchData(child.content!.uri)
      expect(requested).toEqual([])
    } finally {
      fetchMock.mockRestore()
      warn.mockRestore()
    }
  })
})

describe('RasterDemTerrainPlugin (3 of 5)', () => {
  it('reads the template, zoom range and attribution from a TileJSON', async () => {
    const onTileJson = vi.fn()
    const plugin = new RasterDemTerrainPlugin({ tileJsonUrl: 'https://example.com/tiles.json', factors: demUnpackFactors({}), createWorker: null, onTileJson })
    const tiles = fakeTiles()

    tiles.invokeOnePlugin.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ tiles: ['dem/{z}/{x}/{y}.webp'], maxzoom: 12, attribution: '© DEM' }))),
    )
    plugin.init(tiles as never)
    const tileset = (await plugin.loadRootTileset()) as { root: { children: PluginTile[] } }

    expect(tileset.root.children[0]!.content!.uri).toBe('https://example.com/dem/0/0/0.webp')
    expect(onTileJson).toHaveBeenCalledWith(expect.objectContaining({ attribution: '© DEM', levels: 13 }))
  })
})

describe('RasterDemTerrainPlugin (4 of 5)', () => {
  it("fills deeper tiles' sea from the seafloor zoom's raster, kept or fetched once", async () => {
    // Bytes starting with 1 hold a seafloor 30 m down; others the sea filled with sea level.
    const decodeImage: DemImageDecoder = bytes => Promise.resolve(terrariumDecoder(new Uint8Array(bytes)[0] === 1 ? -30 : 0)(bytes))
    const requested: string[] = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
      requested.push(String(input))

      return Promise.resolve(new Response(new Uint8Array([1, 0, 0, 0])))
    })

    try {
      const plugin = new RasterDemTerrainPlugin({
        url: 'https://example.com/dem/{z}/{x}/{y}.png',
        maximumZoom: 3,
        factors: demUnpackFactors({ encoding: 'terrarium' }),
        createWorker: null,
        decodeImage,
        floorHeightMeters: 0,
        seafloorMaximumZoom: 1,
      })

      plugin.init(fakeTiles() as never)
      const tileset = (await plugin.loadRootTileset()) as { root: { children: PluginTile[] } }
      const parseWith = async (tile: PluginTile, first: number) => {
        ;(tile as unknown as { engineData: object }).engineData = { boundingVolume: { setRegionData: vi.fn() } }
        const mesh = (await plugin.parseToMesh(
          new Uint8Array([first, 0, 0, 0]).buffer,
          tile,
          'png',
          tile.content!.uri,
          new AbortController().signal,
        )) as unknown as { geometry: { getAttribute(name: string): { array: Float32Array } } }

        return Math.min(...mesh.geometry.getAttribute('terrainElevation').array)
      }
      const level0 = tileset.root.children[0]!

      // At or above the seafloor's zoom, a tile keeps its own heights.
      expect(await parseWith(level0, 0)).toBeCloseTo(0, 3)
      const level1 = level0.children[0]!

      expect(await parseWith(level1, 1)).toBeCloseTo(-30, 3)
      // Below it, the kept raster fills the sea: no request.
      const level2 = level1.children[0]!

      expect(await parseWith(level2, 0)).toBeCloseTo(-30, 3)
      expect(requested).toEqual([])
      // Under a zoom 1 tile whose raster is no longer kept, it is fetched once for all its descendants.
      const other = level0.children[3]!

      await parseWith(other, 0)
      ;(plugin as unknown as { seafloorRasters: Map<string, unknown> }).seafloorRasters.clear()
      expect(await parseWith(other.children[0]!, 0)).toBeCloseTo(-30, 3)
      expect(await parseWith(other.children[1]!, 0)).toBeCloseTo(-30, 3)
      expect(requested).toEqual([other.content!.uri])

      // A download that fails mid-body leaves the tile its own heights, and is not asked for again at once.
      ;(plugin as unknown as { seafloorRasters: Map<string, unknown> }).seafloorRasters.clear()
      requested.length = 0
      fetchMock.mockImplementation(input => {
        requested.push(String(input))

        return Promise.resolve({ ok: true, arrayBuffer: () => Promise.reject(new Error('connection reset')) } as unknown as Response)
      })
      expect(await parseWith(other.children[2]!, 0)).toBeCloseTo(0, 3)
      expect(await parseWith(other.children[3]!, 0)).toBeCloseTo(0, 3)
      expect(requested).toEqual([other.content!.uri])
    } finally {
      fetchMock.mockRestore()
    }
  })
})

describe('RasterDemTerrainPlugin (5 of 5)', () => {
  it('names the source when a tile cannot be decoded', async () => {
    const plugin = new RasterDemTerrainPlugin({
      url: 'https://example.com/{z}/{x}/{y}.png',
      factors: demUnpackFactors({}),
      createWorker: null,
      decodeImage: () => {
        return Promise.reject(new Error('not an image'))
      },
    })

    plugin.init(fakeTiles() as never)
    const tileset = (await plugin.loadRootTileset()) as { root: { children: PluginTile[] } }

    await expect(parse(plugin, tileset.root.children[0]!)).rejects.toThrow(/RasterDemSource: the elevation tile .* could not be decoded \(not an image\)/)
  })
})

describe('DemMeshBuilder', () => {
  it('builds the pending tiles on the main thread when the worker fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null as ((event: { message?: string }) => void) | null }
    const builder = new DemMeshBuilder(demUnpackFactors({ encoding: 'terrarium' }), () => worker as unknown as Worker, terrariumDecoder(42, 16))
    const result = builder.build(new ArrayBuffer(8), { kind: 'tile', x: 0, y: 0, z: 1, subview: [0, 0, 1, 1], segments: 2, skirtLengthMeters: 1 })

    worker.onerror!({ message: 'failed to load' })
    expect((await result).surface.maximumHeightMeters).toBeCloseTo(42, 3)
    expect(worker.terminate).toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/main thread/))
    // Later tiles skip the worker.
    await builder.build(new ArrayBuffer(8), { kind: 'tile', x: 0, y: 0, z: 1, subview: [0, 0, 1, 1], segments: 2, skirtLengthMeters: 1 })
    expect(worker.postMessage).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
