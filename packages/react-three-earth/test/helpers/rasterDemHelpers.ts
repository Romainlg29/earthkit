import { describe, expect, it, vi } from 'vitest'

import { RasterDemSource } from '../../src/core/sources.js'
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
} from '../../src/tiles/dem/demSurface.js'
import type { DemImageDecoder } from '../../src/tiles/dem/demTasks.js'
import { RasterDemTerrainPlugin } from '../../src/tiles/RasterDemTerrainPlugin.js'
import { DemMeshBuilder } from '../../src/tiles/dem/DemMeshBuilder.js'
import { demUnpackFactors } from '../../src/vector/raster/rasterTiles.js'
import { earthCenteredToGeodetic, type GeodeticRadians } from '../../src/core/geodesy.js'
import { WEB_MERCATOR_MAX_LATITUDE_RADIANS } from '../../src/view/webMercator.js'

/** Geodetic coordinates of every vertex of a surface. */
export const vertices = (surface: TerrainSurface): GeodeticRadians[] => {
  const result: GeodeticRadians[] = []

  for (let index = 0; index < surface.positions.length / 3; index++) {
    result.push(
      earthCenteredToGeodetic(
        surface.positions[index * 3]! + surface.center[0],
        surface.positions[index * 3 + 1]! + surface.center[1],
        surface.positions[index * 3 + 2]! + surface.center[2],
        { longitude: 0, latitude: 0, heightMeters: 0 },
      ),
    )
  }

  return result
}

/** A raster whose pixels (centres) hold a function of their position in the raster, `u` east and `v` down. */
export const rasterOf = (size: number, height: (unitX: number, unitY: number) => number): ElevationRaster => {
  const elevations = new Float32Array(size * size)

  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) elevations[y * size + x] = height((x + 0.5) / size, (y + 0.5) / size)

  return { width: size, height: size, elevations }
}

/** The up component (along the ellipsoid normal) of each triangle's face normal, skirts left out. */
export const triangleUps = (surface: TerrainSurface, gridCount: number): number[] => {
  const { positions, indices, center } = surface
  const ups: number[] = []

  for (let first = 0; first < indices.length; first += 3) {
    const [cornerA, cornerB, cornerC] = [indices[first]!, indices[first + 1]!, indices[first + 2]!]

    if (cornerA >= gridCount || cornerB >= gridCount || cornerC >= gridCount) continue

    const positionAt = (i: number) => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!]
    const [pa, pb, pc] = [positionAt(cornerA), positionAt(cornerB), positionAt(cornerC)]
    const e1 = pb.map((value, axis) => value - pa[axis]!)
    const e2 = pc.map((value, axis) => value - pa[axis]!)
    const normal = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!]
    const up = pa.map((value, axis) => value + center[axis]!)
    const length = Math.hypot(...up)

    ups.push((normal[0]! * up[0]! + normal[1]! * up[1]! + normal[2]! * up[2]!) / length)
  }

  return ups
}

/** Terrarium pixels of a constant height. */
export const terrariumDecoder = (heightMeters: number, size = 256): DemImageDecoder => {
  return () => {
    const value = heightMeters + 32768
    const data = new Uint8Array(size * size * 4)

    for (let index = 0; index < size * size; index++) {
      data.set([Math.floor(value / 256), Math.floor(value) % 256, Math.floor((value % 1) * 256), 255], index * 4)
    }

    return Promise.resolve({ width: size, height: size, data })
  }
}

export const fakeTiles = () => {
  return {
    errorTarget: 16,
    rootURL: 'https://example.com/dem/{z}/{x}/{y}.png',
    fetchOptions: {},
    ellipsoid: {},
    invokeOnePlugin: vi.fn(),
    preprocessTileset: vi.fn(),
  }
}

export type PluginTile = Parameters<RasterDemTerrainPlugin['parseToMesh']>[1]

export const start = async (maximumZoom: number) => {
  const plugin = new RasterDemTerrainPlugin({
    url: 'https://example.com/dem/{z}/{x}/{-y}.png',
    maximumZoom,
    factors: demUnpackFactors({ encoding: 'terrarium' }),
    createWorker: null,
    decodeImage: terrariumDecoder(500),
  })
  const tiles = fakeTiles()

  plugin.init(tiles as never)
  const tileset = (await plugin.loadRootTileset()) as { root: { children: PluginTile[] } }

  return { plugin, tiles, tileset }
}

export const parse = async (plugin: RasterDemTerrainPlugin, tile: PluginTile) => {
  const setRegionData = vi.fn()

  ;(tile as unknown as { engineData: object }).engineData = { boundingVolume: { setRegionData } }
  const url = tile.content!.uri
  const mesh = await plugin.parseToMesh(new ArrayBuffer(8), tile, 'png', url, new AbortController().signal)

  return { mesh, setRegionData }
}
