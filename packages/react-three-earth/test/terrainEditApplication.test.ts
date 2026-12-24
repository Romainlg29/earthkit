import { WGS84_ELLIPSOID, type Tile } from '3d-tiles-renderer'
import type { Matrix4 } from 'three'
import { BufferAttribute, BufferGeometry, Mesh, Object3D } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from '../src/geodesy.js'
import { TerrainEditSet } from '../src/index.js'
import { applyTerrainEdits } from '../src/tiles/terrainEditApplication.js'
import { TerrainEditTiles } from '../src/tiles/TerrainEditTiles.js'
import { TERRAIN_SOURCE_ELEVATION_ATTRIBUTE, TERRAIN_SOURCE_NORMAL_ATTRIBUTE, TERRAIN_SOURCE_POSITION_ATTRIBUTE } from '../src/tiles/terrainEditSource.js'
import { forgetTileScene, keepTileSplitsOnSourceHeights, rememberTileScene } from '../src/tiles/terrainEditSplits.js'
import { TERRAIN_ELEVATION_ATTRIBUTE } from '../src/tiles/terrainSurface.js'

const DEGREES = Math.PI / 180
const ORIGIN_LONGITUDE = 6.5
const ORIGIN_LATITUDE = 45.9
const SIDE = 9
/** Latitude and longitude steps of about 50 m. */
const STEP_LATITUDE = 50 / 6_367_400
const STEP_LONGITUDE = 50 / (6_388_000 * Math.cos(ORIGIN_LATITUDE * DEGREES))
const SKIRT_METERS = 100

/**
 * A 9 × 9 tile on a slope (height rising 10 m per column), centred on the origin, as 3DTilesRenderer builds them: positions
 * relative to the tile centre in a mesh whose matrix adds the centre back, uvs, a surface group, and a skirt along the
 * south edge (the same uvs, 100 m lower) in a second group.
 */
const slopedTile = (): { mesh: Mesh; meshToEarth: Matrix4; heightAt(column: number): number } => {
  const center = new Float64Array(3)

  geodeticToEarthCentered(ORIGIN_LONGITUDE * DEGREES, ORIGIN_LATITUDE * DEGREES, 0, center)
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const earthCentered = new Float64Array(3)
  const heightAt = (column: number): number => 400 + column * 10
  const push = (row: number, column: number, heightMeters: number): void => {
    const longitude = ORIGIN_LONGITUDE * DEGREES + (column - (SIDE - 1) / 2) * STEP_LONGITUDE
    const latitude = ORIGIN_LATITUDE * DEGREES + (row - (SIDE - 1) / 2) * STEP_LATITUDE

    geodeticToEarthCentered(longitude, latitude, heightMeters, earthCentered)
    positions.push(earthCentered[0]! - center[0]!, earthCentered[1]! - center[1]!, earthCentered[2]! - center[2]!)
    uvs.push(column / (SIDE - 1), row / (SIDE - 1))
  }

  for (let row = 0; row < SIDE; row++) for (let column = 0; column < SIDE; column++) push(row, column, heightAt(column))

  for (let row = 0; row + 1 < SIDE; row++) {
    for (let column = 0; column + 1 < SIDE; column++) {
      const corner = row * SIDE + column

      indices.push(corner, corner + 1, corner + SIDE, corner + 1, corner + SIDE + 1, corner + SIDE)
    }
  }

  const surfaceIndexCount = indices.length
  const skirtStart = positions.length / 3

  for (let column = 0; column < SIDE; column++) push(0, column, heightAt(column) - SKIRT_METERS)

  for (let column = 0; column + 1 < SIDE; column++) {
    indices.push(column, skirtStart + column, column + 1, column + 1, skirtStart + column, skirtStart + column + 1)
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.addGroup(0, surfaceIndexCount, 0)
  geometry.addGroup(surfaceIndexCount, indices.length - surfaceIndexCount, 1)
  const mesh = new Mesh(geometry)

  mesh.position.set(center[0]!, center[1]!, center[2]!)
  mesh.updateMatrix()

  return { mesh, meshToEarth: mesh.matrix.clone(), heightAt }
}

const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
const heightOf = (geometry: BufferGeometry, meshToEarth: Matrix4, vertex: number): number => {
  const position = geometry.getAttribute('position')
  const matrix = meshToEarth.elements
  const x = position.getX(vertex)
  const y = position.getY(vertex)
  const z = position.getZ(vertex)

  earthCenteredToGeodetic(
    matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
    matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
    matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
    geodetic,
  )

  return geodetic.heightMeters
}

/** A 150 m square around the origin flattened to 425 m, with a 50 m band. */
const pad = new TerrainEditSet({
  origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE],
  edits: [
    {
      type: 'flatten',
      ring: [
        [-75, -75],
        [75, -75],
        [75, 75],
        [-75, 75],
      ],
      heightMeters: 425,
      blendWidthMeters: 50,
    },
  ],
})

describe('applying terrain edits to a tile', () => {
  it('levels the vertices inside, eases the band and leaves the rest', () => {
    const { mesh, meshToEarth, heightAt } = slopedTile()
    const geometry = mesh.geometry

    expect(applyTerrainEdits(geometry, meshToEarth, { editSets: [pad], region: null })).toBe(true)
    const centre = 4 * SIDE + 4

    expect(heightOf(geometry, meshToEarth, centre)).toBeCloseTo(425, 1)
    // Two columns east of the centre: 100 m east, inside the band (25 m beyond the square's edge).
    expect(heightOf(geometry, meshToEarth, 4 * SIDE + 6)).not.toBeCloseTo(heightAt(6), 0)
    // The corner, 280 m away on both axes: untouched, bit for bit.
    expect(heightOf(geometry, meshToEarth, 0)).toBeCloseTo(heightAt(0), 3)
    expect(geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE)).toBeDefined()
    expect(geometry.getAttribute(TERRAIN_SOURCE_NORMAL_ATTRIBUTE)).toBeDefined()
  })

  it('moves skirt vertices with the surface vertex above them', () => {
    // A pad over the south edge, where the skirt hangs.
    const southPad = new TerrainEditSet({
      origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE],
      edits: [
        {
          type: 'flatten',
          ring: [
            [-75, -260],
            [75, -260],
            [75, -150],
            [-75, -150],
          ],
          heightMeters: 300,
          blendWidthMeters: 0,
        },
      ],
    })
    const { mesh, meshToEarth } = slopedTile()

    applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [southPad], region: null })
    const surface = 4
    const skirt = SIDE * SIDE + 4

    expect(heightOf(mesh.geometry, meshToEarth, surface)).toBeCloseTo(300, 1)
    expect(heightOf(mesh.geometry, meshToEarth, surface) - heightOf(mesh.geometry, meshToEarth, skirt)).toBeCloseTo(SKIRT_METERS, 1)
  })

  it('applies edits again from the source, and puts the source back without edits', () => {
    const { mesh, meshToEarth } = slopedTile()
    const geometry = mesh.geometry
    const source = Float32Array.from(geometry.getAttribute('position').array as Float32Array)
    const sourceNormals = Float32Array.from(geometry.getAttribute('normal').array as Float32Array)

    applyTerrainEdits(geometry, meshToEarth, { editSets: [pad], region: null })
    const once = Float32Array.from(geometry.getAttribute('position').array as Float32Array)

    applyTerrainEdits(geometry, meshToEarth, { editSets: [pad], region: null })
    expect(geometry.getAttribute('position').array).toEqual(once)
    expect(applyTerrainEdits(geometry, meshToEarth, { editSets: [], region: null })).toBe(true)
    expect(geometry.getAttribute('position').array).toEqual(source)
    expect(geometry.getAttribute('normal').array).toEqual(sourceNormals)
    expect(geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE)).toBeUndefined()
    expect(applyTerrainEdits(geometry, meshToEarth, { editSets: [], region: null })).toBe(false)
  })
})

describe('light and coverage of edited tiles', () => {
  it('turns the normals of the flattened ground up', () => {
    const { mesh, meshToEarth } = slopedTile()

    applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [pad], region: null })
    const normal = mesh.geometry.getAttribute('normal')
    const centre = 4 * SIDE + 4
    const up = [
      Math.cos(ORIGIN_LATITUDE * DEGREES) * Math.cos(ORIGIN_LONGITUDE * DEGREES),
      Math.cos(ORIGIN_LATITUDE * DEGREES) * Math.sin(ORIGIN_LONGITUDE * DEGREES),
      Math.sin(ORIGIN_LATITUDE * DEGREES),
    ]
    const dot = normal.getX(centre) * up[0]! + normal.getY(centre) * up[1]! + normal.getZ(centre) * up[2]!

    expect(dot).toBeGreaterThan(0.9999)
  })
})

describe('terrain edits on tiles they miss, and on tiles split from a parent', () => {
  it('skips tiles whose region misses every edit', () => {
    const { mesh, meshToEarth } = slopedTile()
    const farAway = { west: 0.1, south: 0.1, east: 0.11, north: 0.11 }

    expect(applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [pad], region: farAway })).toBe(false)
  })

  it('lets the quantized mesh splitter clip the source heights', () => {
    const { mesh, meshToEarth } = slopedTile()

    applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [pad], region: null })
    const parent = new Object3D()

    parent.add(mesh)
    const edited = mesh.geometry.getAttribute('position').array
    let seenDuringClip: ArrayLike<number> | null = null
    const plugin = {
      parseToMesh(_buffer: ArrayBuffer, _tile: unknown, extension: string, _url: string): unknown {
        if (extension === 'quantized_tile_split') seenDuringClip = Float32Array.from(mesh.geometry.getAttribute('position').array as Float32Array)

        return null
      },
    }

    keepTileSplitsOnSourceHeights(plugin)
    plugin.parseToMesh(new ArrayBuffer(0), { parent: { engineData: { scene: parent } } }, 'quantized_tile_split', 'https://example.invalid/0/0/0.terrain')
    expect(seenDuringClip).toEqual(mesh.geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE).array)
    expect(mesh.geometry.getAttribute('position').array).toBe(edited)
  })

  it('clips the source heights while the parent is still being processed', () => {
    // QuantizedMeshPlugin splits from the scene plugins are still processing: engineData.scene is not set yet.
    const { mesh, meshToEarth } = slopedTile()
    const parentScene = new Object3D()

    parentScene.add(mesh)
    const parentTile = { engineData: { scene: null } }

    rememberTileScene(parentTile, parentScene)
    applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [pad], region: null })
    let seenDuringClip: ArrayLike<number> | null = null
    const plugin = {
      parseToMesh(_buffer: ArrayBuffer, _tile: unknown, extension: string, _url: string): unknown {
        if (extension === 'quantized_tile_split') seenDuringClip = Float32Array.from(mesh.geometry.getAttribute('position').array as Float32Array)

        return null
      },
    }

    keepTileSplitsOnSourceHeights(plugin)
    plugin.parseToMesh(new ArrayBuffer(0), { parent: parentTile }, 'quantized_tile_split', 'https://example.invalid/0/0/0.terrain')
    expect(seenDuringClip).toEqual(mesh.geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE).array)
    // A disposed tile's scene is let go: nothing keeps its geometry alive.
    forgetTileScene(parentTile)
    plugin.parseToMesh(new ArrayBuffer(0), { parent: parentTile }, 'quantized_tile_split', 'https://example.invalid/0/0/0.terrain')
    expect(seenDuringClip).toEqual(mesh.geometry.getAttribute('position').array)
  })
})

describe('what terrain edits leave alone', () => {
  it('adds no copies when the tile overlaps an edit set but no vertex moves', () => {
    const { mesh, meshToEarth } = slopedTile()
    const beyondTheTile = new TerrainEditSet({
      origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE],
      edits: [
        {
          type: 'flatten',
          ring: [
            [1000, 1000],
            [1100, 1000],
            [1100, 1100],
            [1000, 1100],
          ],
          heightMeters: 0,
          blendWidthMeters: 0,
        },
      ],
    })

    expect(applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [beyondTheTile], region: null })).toBe(false)
    expect(mesh.geometry.getAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE)).toBeUndefined()
  })

  it('leaves skirt walls out of the normals when the mesh has no groups', () => {
    const { mesh, meshToEarth } = slopedTile()

    mesh.geometry.clearGroups()
    const sourceNormals = Float32Array.from(mesh.geometry.getAttribute('normal').array as Float32Array)
    const southPad = new TerrainEditSet({
      origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE],
      edits: [
        {
          type: 'flatten',
          ring: [
            [-400, -400],
            [400, -400],
            [400, -100],
            [-400, -100],
          ],
          heightMeters: 300,
          blendWidthMeters: 0,
        },
      ],
    })

    applyTerrainEdits(mesh.geometry, meshToEarth, { editSets: [southPad], region: null })
    const normal = mesh.geometry.getAttribute('normal')
    const up = [
      Math.cos(ORIGIN_LATITUDE * DEGREES) * Math.cos(ORIGIN_LONGITUDE * DEGREES),
      Math.cos(ORIGIN_LATITUDE * DEGREES) * Math.sin(ORIGIN_LONGITUDE * DEGREES),
      Math.sin(ORIGIN_LATITUDE * DEGREES),
    ]
    // A surface vertex on the south edge, in the levelled ground: up, untilted by the skirt wall below it.
    const edge = 4

    expect(normal.getX(edge) * up[0]! + normal.getY(edge) * up[1]! + normal.getZ(edge) * up[2]!).toBeGreaterThan(0.999)
    for (let skirt = SIDE * SIDE; skirt < SIDE * SIDE + SIDE; skirt++) {
      expect([normal.getX(skirt), normal.getY(skirt), normal.getZ(skirt)]).toEqual([
        sourceNormals[skirt * 3],
        sourceNormals[skirt * 3 + 1],
        sourceNormals[skirt * 3 + 2],
      ])
    }
  })
})

describe('terrain edits over floored seafloor', () => {
  it('carries the edits into the true heights under floored seafloor', () => {
    const { mesh, meshToEarth, heightAt } = slopedTile()
    const geometry = mesh.geometry
    const count = geometry.getAttribute('position').count
    // Every vertex is floored: its true height is 30 m below the drawn one.
    const trueHeights = new Float32Array(count)

    for (let vertex = 0; vertex < count; vertex++) trueHeights[vertex] = heightOf(geometry, meshToEarth, vertex) - 30

    geometry.setAttribute(TERRAIN_ELEVATION_ATTRIBUTE, new BufferAttribute(Float32Array.from(trueHeights), 1))
    const levelled = (heightMeters: number): TerrainEditSet =>
      new TerrainEditSet({
        origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE],
        edits: [
          {
            type: 'flatten',
            ring: [
              [-75, -75],
              [75, -75],
              [75, 75],
              [-75, 75],
            ],
            heightMeters,
            blendWidthMeters: 0,
          },
        ],
      })

    applyTerrainEdits(geometry, meshToEarth, { editSets: [levelled(460)], region: null })
    const elevation = geometry.getAttribute(TERRAIN_ELEVATION_ATTRIBUTE)
    const centre = 4 * SIDE + 4
    const corner = 0

    // The true heights are edited from the true heights: a flatten reaches its level there too.
    expect(heightAt(4)).toBeLessThan(460)
    expect(elevation.getX(centre)).toBeCloseTo(460, 2)
    expect(elevation.getX(corner)).toBe(trueHeights[corner])
    applyTerrainEdits(geometry, meshToEarth, { editSets: [levelled(380)], region: null })
    expect(elevation.getX(centre)).toBeCloseTo(380, 2)
    // A flatten at the drawn height moves nothing drawn, but still levels the seafloor under it.
    applyTerrainEdits(geometry, meshToEarth, { editSets: [levelled(heightAt(4))], region: null })
    expect(elevation.getX(centre)).toBeCloseTo(heightAt(4), 2)
    applyTerrainEdits(geometry, meshToEarth, { editSets: [], region: null })
    expect(elevation.array).toEqual(trueHeights)
    expect(geometry.getAttribute(TERRAIN_SOURCE_ELEVATION_ATTRIBUTE)).toBeUndefined()
  })
})

describe('TerrainEditTiles', () => {
  it('leaves a tile alone when edits elsewhere change, and moves it when its own do', () => {
    const { mesh, meshToEarth } = slopedTile()
    const west = ORIGIN_LONGITUDE * DEGREES - 5 * STEP_LONGITUDE
    const south = ORIGIN_LATITUDE * DEGREES - 5 * STEP_LATITUDE
    const region = [west, south, west + 10 * STEP_LONGITUDE, south + 10 * STEP_LATITUDE, 300, 500]
    const tile = { boundingVolume: { region } } as unknown as Tile
    const edits = new TerrainEditTiles({
      tiles: { forEachLoadedModel: callback => callback(mesh, tile) },
      meshToEarth: () => meshToEarth,
      onMeshMoved: vi.fn<() => void>(),
    })
    const ring = [
      [-50, -50],
      [50, -50],
      [0, 50],
    ] as const
    const elsewhere = new TerrainEditSet({
      origin: [ORIGIN_LONGITUDE + 1, ORIGIN_LATITUDE],
      edits: [{ type: 'flatten', ring, heightMeters: 0, blendWidthMeters: 10 }],
    })
    const position = mesh.geometry.getAttribute('position') as BufferAttribute

    expect(edits.show([pad])).toBe(1)
    const { version } = position

    expect(edits.show([pad, elsewhere])).toBe(0)
    expect(edits.show([pad])).toBe(0)
    expect(position.version).toBe(version)
    expect(edits.show([elsewhere])).toBe(1)
    expect(position.version).toBeGreaterThan(version)
  })
  it('bounds ground edited beyond its region as it is drawn, exaggerated', () => {
    const { mesh, meshToEarth } = slopedTile()
    const west = ORIGIN_LONGITUDE * DEGREES - 5 * STEP_LONGITUDE
    const south = ORIGIN_LATITUDE * DEGREES - 5 * STEP_LATITUDE
    const region = [west, south, west + 10 * STEP_LONGITUDE, south + 10 * STEP_LATITUDE, 300, 500]
    const setRegionData = vi.fn<(ellipsoid: unknown, ...region: number[]) => void>()
    const tile = { boundingVolume: { region }, engineData: { boundingVolume: { setRegionData } } } as unknown as Tile
    const edits = new TerrainEditTiles({
      tiles: { ellipsoid: WGS84_ELLIPSOID, forEachLoadedModel: callback => callback(mesh, tile) },
      exaggeration: 3,
      meshToEarth: () => meshToEarth,
      onMeshMoved: vi.fn<() => void>(),
    })
    const ring = [
      [-50, -50],
      [50, -50],
      [0, 50],
    ] as const

    edits.show([
      new TerrainEditSet({ origin: [ORIGIN_LONGITUDE, ORIGIN_LATITUDE], edits: [{ type: 'flatten', ring, heightMeters: 1000, blendWidthMeters: 10 }] }),
    ])
    expect(region[5]).toBeCloseTo(1000, 0)
    expect(setRegionData).toHaveBeenCalledOnce()
    expect(setRegionData.mock.calls[0]!.slice(5)).toEqual([region[4]! * 3, region[5]! * 3])
  })
})
