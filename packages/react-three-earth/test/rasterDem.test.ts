import { describe, expect, it, vi } from 'vitest'

import { RasterDemSource } from '../src/core/sources.js'
import { DemMeshBuilder } from '../src/tiles/dem/DemMeshBuilder.js'
import { runDemTask, type DemImageDecoder } from '../src/tiles/dem/demTasks.js'
import { RasterDemTerrainPlugin } from '../src/tiles/RasterDemTerrainPlugin.js'
import { demUnpackFactors } from '../src/vector/raster/rasterTiles.js'
import { WEB_MERCATOR_MAX_LATITUDE_RADIANS } from '../src/view/webMercator.js'
import type { PluginTile } from './helpers/rasterDemHelpers.js'
import { fakeTiles, parse, start, terrariumDecoder } from './helpers/rasterDemHelpers.js'

describe('RasterDemSource', () => {
  it('checks its URL and reads its encoding', () => {
    expect(() => new RasterDemSource({})).toThrow(/either `url`/)
    expect(() => new RasterDemSource({ url: 'https://example.com/dem.png' })).toThrow(/{z}, {x} and {y}/)
    expect(new RasterDemSource({ url: 'https://example.com/{z}/{x}/{y}.png', encoding: 'terrarium' }).factors).toEqual(
      demUnpackFactors({ encoding: 'terrarium' }),
    )
    // MapLibre's default encoding.
    expect(new RasterDemSource({ url: 'https://example.com/{z}/{x}/{y}.png' }).factors).toEqual(demUnpackFactors({ encoding: 'mapbox' }))
  })

  it('checks its sea level and adds the water mask plugin', () => {
    const url = 'https://example.com/{z}/{x}/{y}.png'

    expect(() => new RasterDemSource({ url, seaLevelMeters: Number.NaN })).toThrow(/seaLevelMeters/)
    expect(() => new RasterDemSource({ url, seaLevelMeters: null, flattenBelowSeaLevel: true })).toThrow(/needs a sea level/)
    expect(() => new RasterDemSource({ url, seafloorMaximumZoom: 10 })).toThrow(/pass flattenBelowSeaLevel/)
    expect(() => new RasterDemSource({ url, flattenBelowSeaLevel: true, seafloorMaximumZoom: 10.5 })).toThrow(/seafloorMaximumZoom must be a zoom level/)
    expect(() => new RasterDemSource({ url, flattenBelowSeaLevel: true, seafloorMaximumZoom: 10 })).not.toThrow()
    const plugins = new RasterDemSource({ url, flattenBelowSeaLevel: true }).createPlugins()

    expect(plugins.map(plugin => (plugin as { name: string }).name)).toEqual(['RASTER_DEM_TERRAIN_PLUGIN', 'TERRAIN_WATER_MASK_PLUGIN'])
  })
})

describe('RasterDemTerrainPlugin, the first zoom and meshes', () => {
  it('starts from zoom 0 and two polar caps', async () => {
    const { tiles, tileset } = await start(3)

    expect(tiles.errorTarget).toBe(2)
    expect(tiles.preprocessTileset).toHaveBeenCalledOnce()
    const [level0, northCap, southCap] = tileset.root.children

    expect(level0!.content!.uri).toBe('https://example.com/dem/0/0/0.png')
    expect(level0!.boundingVolume.region!.slice(0, 4)).toEqual(
      [-Math.PI, -WEB_MERCATOR_MAX_LATITUDE_RADIANS, Math.PI, WEB_MERCATOR_MAX_LATITUDE_RADIANS].map(value => expect.closeTo(value, 12) as number),
    )
    expect(northCap!.boundingVolume.region![3]).toBe(Math.PI / 2)
    expect(southCap!.boundingVolume.region![1]).toBe(-Math.PI / 2)
    expect(northCap!.geometricError).toBe(0)
  })

  it('builds meshes, fits regions to their heights and adds children', async () => {
    const { plugin, tileset } = await start(3)
    const level0 = tileset.root.children[0]!
    const { mesh, setRegionData } = await parse(plugin, level0)

    expect(mesh).toBeTruthy()
    expect(level0.boundingVolume.region![4]).toBeCloseTo(500, 3)
    expect(level0.boundingVolume.region![5]).toBeCloseTo(500, 3)
    expect(setRegionData).toHaveBeenCalledOnce()
    expect(level0.children.map(child => child.content!.uri)).toEqual([
      'https://example.com/dem/1/0/1.png',
      'https://example.com/dem/1/1/1.png',
      'https://example.com/dem/1/0/0.png',
      'https://example.com/dem/1/1/0.png',
    ])
    // Children start from the parent's heights, widened.
    expect(level0.children[0]!.boundingVolume.region![4]).toBeLessThan(500)
    expect(level0.children[0]!.boundingVolume.region![5]).toBeGreaterThan(500)
    // Parsing again (the tile reloaded) keeps the children.
    await parse(plugin, level0)
    expect(level0.children).toHaveLength(4)
    // The caps build too, with no children.
    const cap = tileset.root.children[1]!

    expect(await parse(plugin, cap).then(result => result.mesh)).toBeTruthy()
    expect(cap.children).toHaveLength(0)
  })
})

describe('RasterDemTerrainPlugin, drawing past the data', () => {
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

describe('RasterDemTerrainPlugin, TileJSON metadata', () => {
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

describe('RasterDemTerrainPlugin, deeper tiles', () => {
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

describe('RasterDemTerrainPlugin, undecodable tiles', () => {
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
    expect((await result).maximumHeightMeters).toBeCloseTo(42, 3)
    expect(worker.terminate).toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/main thread/))
    // Later tiles skip the worker.
    await builder.build(new ArrayBuffer(8), { kind: 'tile', x: 0, y: 0, z: 1, subview: [0, 0, 1, 1], segments: 2, skirtLengthMeters: 1 })
    expect(worker.postMessage).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('runDemTask', () => {
  it('keeps each tile its own raster while another tile builds during its seafloor decode', async () => {
    let releaseSeafloor = (): void => {}
    let seafloorRequested = (): void => {}
    const seafloorDecoded = new Promise<void>(resolve => {
      releaseSeafloor = resolve
    })
    const seafloorWaiting = new Promise<void>(resolve => {
      seafloorRequested = resolve
    })
    // Bytes starting with 1 hold a seafloor 30 m down, decoded once released; others the sea filled with sea level.
    const decodeWithSeafloor: DemImageDecoder = async bytes => {
      if (new Uint8Array(bytes)[0] !== 1) return terrariumDecoder(0, 16)(bytes)

      seafloorRequested()
      await seafloorDecoded

      return terrariumDecoder(-30, 16)(bytes)
    }
    const factors = demUnpackFactors({ encoding: 'terrarium' })
    const seaTile = runDemTask(
      {
        bytes: new Uint8Array([0]).buffer,
        seafloorBytes: new Uint8Array([1]).buffer,
        factors,
        task: { kind: 'tile', x: 0, y: 0, z: 2, subview: [0, 0, 1, 1], segments: 2, skirtLengthMeters: 1, floorHeightMeters: 0, seafloorSubview: [0, 0, 1, 1] },
      },
      decodeWithSeafloor,
    )

    // The hill tile is built while the sea tile waits for its seafloor.
    await seafloorWaiting
    const hillTile = await runDemTask(
      { bytes: new ArrayBuffer(8), factors, task: { kind: 'tile', x: 1, y: 1, z: 2, subview: [0, 0, 1, 1], segments: 2, skirtLengthMeters: 1 } },
      terrariumDecoder(500, 16),
    )

    releaseSeafloor()
    const sea = await seaTile

    expect(hillTile.maximumHeightMeters).toBeCloseTo(500, 3)
    expect(Math.min(...sea.elevations!)).toBeCloseTo(-30, 3)
    expect(sea.maximumHeightMeters).toBeCloseTo(0, 3)
    expect(sea.rasterWidth).toBe(16)
  })
})

describe('RasterDemTerrainPlugin outside a page', () => {
  it('asks for an absolute URL when given a relative one', async () => {
    const plugin = new RasterDemTerrainPlugin({
      url: 'dem/{z}/{x}/{y}.png',
      factors: demUnpackFactors({ encoding: 'terrarium' }),
      createWorker: null,
      decodeImage: terrariumDecoder(0),
    })

    plugin.init(fakeTiles() as never)
    await expect(plugin.loadRootTileset()).rejects.toThrow(/RasterDemSource: the URL dem\/\{z\}\/\{x\}\/\{y\}\.png is relative .*pass an absolute URL/)
  })
})
