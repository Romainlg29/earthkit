import { describe, expect, it } from 'vitest'

import { buildingElevations, extrusionTileKey, fillUnknownGridPoints } from '../src/vector/extrusions/Extrusions.js'
import type { PyramidTile } from '../src/vector/CameraTilePyramid.js'
import { collectDataTiles } from '../src/vector/extrusions/extrusionTiles.js'
import { bucketKey } from '../src/vector/MapStyleOverlay.js'
import { clipRingToSquare, ExtrusionBuilder, wallShade, type ExtrusionStyle } from '../src/vector/worker/extrusions.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { TILE_EXTENT, type ExtrusionMesh, type MapStyleSourceSummary } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'

const STYLE: ExtrusionStyle = {
  baseMeters: 0,
  heightMeters: 30,
  nextZoomBaseMeters: 0,
  nextZoomHeightMeters: 50,
  color: [200, 100, 50, 255],
  verticalGradient: false,
}
/** A square ring clockwise on the screen (an MVT outer ring), in tile units. */
const square = (minimumX: number, minimumY: number, size: number) => {
  return [
    { x: minimumX, y: minimumY },
    { x: minimumX + size, y: minimumY },
    { x: minimumX + size, y: minimumY + size },
    { x: minimumX, y: minimumY + size },
    { x: minimumX, y: minimumY },
  ]
}
/** Triangles as vertex triples. */
const triangles = (mesh: ExtrusionMesh): Array<[number, number, number]> => {
  const result: Array<[number, number, number]> = []

  for (let index = 0; index < mesh.indices.length; index += 3) result.push([mesh.indices[index]!, mesh.indices[index + 1]!, mesh.indices[index + 2]!])

  return result
}
const vertex = (mesh: ExtrusionMesh, index: number): [number, number, number] => {
  return [mesh.positions[index * 3]!, mesh.positions[index * 3 + 1]!, mesh.positions[index * 3 + 2]!]
}
/** Face normal of a triangle (right hand: counter-clockwise faces this way), not normalised. */
const faceNormal = (mesh: ExtrusionMesh, [vertexA, vertexB, vertexC]: [number, number, number]): [number, number, number] => {
  const [ax, ay, az] = vertex(mesh, vertexA)
  const [bx, by, bz] = vertex(mesh, vertexB)
  const [cx, cy, cz] = vertex(mesh, vertexC)
  const [ux, uy, uz] = [bx - ax, by - ay, bz - az]
  const [vx, vy, vz] = [cx - ax, cy - ay, cz - az]

  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}
const buildingTile = () => {
  return encodeVectorTile([
    {
      name: 'buildings',
      features: [
        {
          type: 'Polygon',
          id: 1,
          geometry: [square(1000, 1000, 200).map(({ x, y }) => [x, y] as [number, number])],
          properties: { height: 30, kind: 'house' },
        },
        {
          type: 'Polygon',
          id: 2,
          geometry: [square(2000, 2000, 300).map(({ x, y }) => [x, y] as [number, number])],
          properties: { height: 90, kind: 'tower' },
        },
      ],
    },
  ])
}
const buildingStyle = () => {
  return {
    version: 8,
    sources: { base: { type: 'vector', tiles: ['https://maps.test/tiles/{z}/{x}/{y}.pbf'], maxzoom: 14 } },
    layers: [
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'base',
        'source-layer': 'buildings',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': ['match', ['get', 'kind'], 'tower', '#ff0000', '#00ff00'],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['get', 'height']],
          'fill-extrusion-opacity': 0.8,
        },
      },
    ],
  }
}

describe('ExtrusionBuilder, boxes', () => {
  it('builds a box: a roof of two triangles facing up and four walls facing out', () => {
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 3, 1, 0.5)
    expect(builder.addBuilding([[square(1000, 1000, 200)]], STYLE)).toBe(true)
    const mesh = builder.build()!

    // Roof: 4 vertices, 2 triangles; walls: 4 vertices and 2 triangles each.
    expect(mesh.positions.length / 3).toBe(4 + 4 * 4)
    expect(mesh.indices.length / 3).toBe(2 + 4 * 2)
    expect(Array.from(mesh.buildingVertexStarts)).toEqual([0, 20])
    expect(Array.from(mesh.buildingBounds)).toEqual([1000, 1000, 1200, 1200])
    expect(mesh.layers).toEqual([{ layerId: 'buildings', layerIndex: 3, start: 0, count: 30, opacity: 1, nextZoomOpacity: 0.5 }])
    const all = triangles(mesh)

    // Roof triangles face up (+up in the tile centre's east-north-up frame).
    for (const triangle of all.slice(0, 2)) expect(faceNormal(mesh, triangle)[2]).toBeGreaterThan(0)

    // Each wall triangle faces the way its stored normal points: away from the building's middle.
    const middle = [0, 1, 2, 3]
      .map(index => vertex(mesh, index))
      .reduce<[number, number]>((sum, point) => [sum[0] + point[0] / 4, sum[1] + point[1] / 4], [0, 0])

    for (const triangle of all.slice(2)) {
      const normal = faceNormal(mesh, triangle)
      const stored: [number, number] = [mesh.normals[triangle[0] * 3]!, mesh.normals[triangle[0] * 3 + 1]!]

      expect(normal[0] * stored[0] + normal[1] * stored[1]).toBeGreaterThan(0)
      const [x, y] = vertex(mesh, triangle[0])

      expect((x - middle[0]!) * stored[0] + (y - middle[1]!) * stored[1]).toBeGreaterThan(0)
      expect(Math.abs(normal[2])).toBeLessThan(1e-3 * Math.hypot(normal[0], normal[1]))
    }
  })
})

describe('ExtrusionBuilder, metres and clipping', () => {
  it('places vertices in metres: the footprint size on the ground, the roof at its height, heights moving to the next zoom', () => {
    // A tile at the equator, zoom 14: 2445.98 m across.
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    builder.addBuilding([[square(0, 0, TILE_EXTENT / 4)]], STYLE)
    const mesh = builder.build()!
    const roof = [0, 1, 2, 3].map(index => vertex(mesh, index))
    const tileMeters = (2 * Math.PI * 6_378_137) / 2 ** 14

    expect(roof[1]![0] - roof[0]![0]).toBeCloseTo(tileMeters / 4, 0)
    // The roof stands 30 m up, less the Earth's curvature half a tile from the centre (about 0.3 m).
    for (const [, , up] of roof) expect(up).toBeGreaterThan(29)

    for (const [, , up] of roof) expect(up).toBeLessThan(30)

    // Flat map: Web Mercator metres from the centre, heights times the scale factor (1 at the equator).
    expect(mesh.flatPositions[0]).toBeCloseTo(-tileMeters / 2, 1)
    expect(mesh.flatPositions[2]).toBeCloseTo(30, 3)
    // Roof vertices move by the height's change to the next zoom; wall feet by the base's.
    expect(mesh.heightDeltas[0]).toBe(20)
    const feet = [...new Array(mesh.positions.length / 3).keys()].filter(index => index >= 4 && mesh.normals[index * 3 + 2] === 0 && (index - 4) % 4 < 2)

    for (const index of feet) expect(mesh.heightDeltas[index]).toBe(0)
  })

  it('clips buildings to the tile, without walls along the cut', () => {
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    // Half outside the tile's west edge.
    builder.addBuilding([[square(-100, 1000, 200)]], STYLE)
    const mesh = builder.build()!
    // Nothing west of the tile's edge (Web Mercator x from the tile centre: half a tile).
    const halfTileMeters = (Math.PI * 6_378_137) / 2 ** 14

    for (let index = 0; index < mesh.flatPositions.length / 3; index++) expect(mesh.flatPositions[index * 3]).toBeGreaterThanOrEqual(-halfTileMeters - 1e-3)

    // Roof (4 points) and three walls: none along the west edge.
    expect(mesh.positions.length / 3).toBe(4 + 3 * 4)
    expect(Array.from(mesh.buildingBounds)).toEqual([0, 1000, 100, 1200])
    // Wholly outside: nothing.
    const outside = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    outside.beginLayer('buildings', 0, 1, 1)
    expect(outside.addBuilding([[square(-500, 1000, 200)]], STYLE)).toBe(false)
    expect(outside.build()).toBeNull()
  })
})

describe('ExtrusionBuilder, courtyards', () => {
  it('gives a courtyard walls facing into it and a roof with a hole', () => {
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    const hole = square(1050, 1050, 100).reverse()

    builder.addBuilding([[square(1000, 1000, 200), hole]], STYLE)
    const mesh = builder.build()!

    // Roof: 8 points, 8 triangles around the hole; 8 walls.
    expect(mesh.indices.length / 3).toBe(8 + 8 * 2)
    // Walls face away from the solid: the outer ones away from the middle, the hole's towards it.
    const middle = [0, 1, 2, 3]
      .map(index => vertex(mesh, index))
      .reduce<[number, number]>((sum, point) => [sum[0] + point[0] / 4, sum[1] + point[1] / 4], [0, 0])
    const facing = []

    for (let index = 8; index < mesh.positions.length / 3; index += 4) {
      const [x, y] = vertex(mesh, index)
      const [x2, y2] = vertex(mesh, index + 1)
      const along = mesh.normals[index * 3]! * ((x + x2) / 2 - middle[0]!) + mesh.normals[index * 3 + 1]! * ((y + y2) / 2 - middle[1]!)

      facing.push(Math.sign(along))
    }

    expect(facing).toEqual([1, 1, 1, 1, -1, -1, -1, -1])
  })
})

describe('ExtrusionBuilder, fractional points and empty holes', () => {
  it('places every point of a building where it is, also fractional points cut by clipping', () => {
    // (1/16, 0) and (0, 4096) once shared a cache key (x × 65536 + y), so the second took the first's place.
    const first = [
      { x: 0.0625, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0.0625, y: 10 },
    ]
    const second = [
      { x: 0, y: 4086 },
      { x: 10, y: 4086 },
      { x: 10, y: 4096 },
      { x: 0, y: 4096 },
    ]
    const both = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    both.beginLayer('buildings', 0, 1, 1)
    both.addBuilding([[first], [second]], STYLE)
    const alone = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    alone.beginLayer('buildings', 0, 1, 1)
    alone.addBuilding([[second]], STYLE)
    const bothMesh = both.build()!
    const aloneMesh = alone.build()!

    // The second polygon's vertices come last, the same as when it is built alone.
    expect(Array.from(bothMesh.positions.slice(-aloneMesh.positions.length))).toEqual(Array.from(aloneMesh.positions))
    expect(Array.from(bothMesh.flatPositions.slice(-aloneMesh.flatPositions.length))).toEqual(Array.from(aloneMesh.flatPositions))
  })

  it('drops the holes of an outer ring with no area instead of building a hole as the outer ring', () => {
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    const degenerate = [
      { x: 1000, y: 1000 },
      { x: 1200, y: 1000 },
      { x: 1000, y: 1000 },
    ]

    expect(builder.addBuilding([[degenerate, square(1050, 1050, 100).reverse()]], STYLE)).toBe(false)
    expect(builder.build()).toBeNull()
  })
})

describe('ExtrusionBuilder, wall feet gradients', () => {
  it('darkens wall feet with the vertical gradient on tall buildings only (MapLibre)', () => {
    expect(wallShade(0, 0, 200)).toBeCloseTo(0.84)
    expect(wallShade(1, 0, 200)).toBe(1)
    expect(wallShade(1, 0, 10)).toBeCloseTo(0.84)
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    builder.addBuilding([[square(1000, 1000, 200)]], { ...STYLE, heightMeters: 200, verticalGradient: true })
    const mesh = builder.build()!

    // A wall's foot (vertex 4) and top (vertex 6).
    expect(mesh.colors[4 * 4]).toBe(Math.round(200 * 0.84))
    expect(mesh.colors[6 * 4]).toBe(200)
    // Roofs keep their colour.
    expect(mesh.colors[0]).toBe(200)
  })
})

describe('ExtrusionBuilder, sized mesh arrays', () => {
  it('hands out exactly sized arrays of the mesh types, 16-bit indices up to 65535 vertices and 32-bit past them', () => {
    const builder = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    builder.beginLayer('buildings', 0, 1, 1)
    builder.addBuilding([[square(1000, 1000, 200)]], { ...STYLE, color: [200, 100, 50, 128] })
    builder.addBuilding([[square(2000, 2000, 100)]], STYLE)
    const mesh = builder.build()!

    expect(mesh.positions).toBeInstanceOf(Float32Array)
    expect(mesh.flatPositions).toBeInstanceOf(Float32Array)
    expect(mesh.normals).toBeInstanceOf(Int8Array)
    expect(mesh.colors).toBeInstanceOf(Uint8Array)
    expect(mesh.heightDeltas).toBeInstanceOf(Float32Array)
    expect(mesh.indices).toBeInstanceOf(Uint16Array)
    expect(mesh.buildingVertexStarts).toBeInstanceOf(Uint32Array)
    expect(mesh.buildingBounds).toBeInstanceOf(Float32Array)
    // Each array owns a buffer of its own length: the buffers are transferred to the main thread.
    for (const array of [
      mesh.positions,
      mesh.flatPositions,
      mesh.normals,
      mesh.colors,
      mesh.heightDeltas,
      mesh.indices,
      mesh.buildingVertexStarts,
      mesh.buildingBounds,
    ]) {
      expect(array.buffer.byteLength).toBe(array.byteLength)
    }

    expect(mesh.positions).toHaveLength(40 * 3)
    expect(mesh.flatPositions).toHaveLength(40 * 3)
    expect(mesh.normals).toHaveLength(40 * 3)
    expect(mesh.colors).toHaveLength(40 * 4)
    expect(mesh.heightDeltas).toHaveLength(40)
    expect(mesh.indices).toHaveLength(60)
    expect(Array.from(mesh.buildingVertexStarts)).toEqual([0, 20, 40])
    expect(Array.from(mesh.buildingBounds)).toEqual([1000, 1000, 1200, 1200, 2000, 2000, 2100, 2100])
    // The first roof vertex: facing up, the building's colour, moving 20 m up one zoom deeper.
    expect(Array.from(mesh.normals.subarray(0, 3))).toEqual([0, 0, 127])
    expect(Array.from(mesh.colors.subarray(0, 4))).toEqual([200, 100, 50, 128])
    expect(mesh.heightDeltas[0]).toBe(20)
    expect(Math.max(...mesh.indices)).toBe(39)

    // A round building of 20,000 points: 20,000 roof vertices and 80,000 wall vertices.
    const ring = Array.from({ length: 20_000 }, (_value, index) => ({
      x: 2048 + 1000 * Math.cos((-index / 20_000) * 2 * Math.PI),
      y: 2048 + 1000 * Math.sin((-index / 20_000) * 2 * Math.PI),
    }))
    const large = new ExtrusionBuilder({ x: 8192, y: 8192, z: 14 })

    large.beginLayer('buildings', 0, 1, 1)
    large.addBuilding([[ring]], STYLE)
    const largeMesh = large.build()!

    expect(largeMesh.positions).toHaveLength(100_000 * 3)
    expect(largeMesh.indices).toBeInstanceOf(Uint32Array)
    expect(largeMesh.indices.buffer.byteLength).toBe(largeMesh.indices.byteLength)
    expect(Array.from(largeMesh.indices).reduce((maximum, index) => Math.max(maximum, index), 0)).toBe(99_999)
    expect(Array.from(largeMesh.buildingVertexStarts)).toEqual([0, 100_000])
  })
})

describe('clipRingToSquare', () => {
  it('keeps rings inside, cuts rings across a side and drops rings outside', () => {
    const inside = [
      { x: 10, y: 10 },
      { x: 20, y: 10 },
      { x: 20, y: 20 },
    ]

    expect(clipRingToSquare(inside, 0, 100)).toEqual(inside)
    const across = clipRingToSquare(
      [
        { x: -10, y: 10 },
        { x: 10, y: 10 },
        { x: 10, y: 20 },
        { x: -10, y: 20 },
      ],
      0,
      100,
    )

    expect(across.every(point => point.x >= 0)).toBe(true)
    expect(across).toHaveLength(4)
    expect(
      clipRingToSquare(
        [
          { x: -30, y: 10 },
          { x: -20, y: 10 },
          { x: -20, y: 20 },
        ],
        0,
        100,
      ),
    ).toEqual([])
  })
})

describe('building elevations', () => {
  it('stands each building on the lowest ground under its footprint', () => {
    // 2 × 2 cells: heights rise to the east (0, 10, 20 m), equal from north to south.
    const grid = new Float64Array([0, 10, 20, 0, 10, 20, 0, 10, 20])
    const bounds = new Float32Array([TILE_EXTENT * 0.5, 0, TILE_EXTENT * 0.75, 100, TILE_EXTENT * 0.9, 0, TILE_EXTENT, TILE_EXTENT])

    expect(Array.from(buildingElevations(grid, 2, bounds))).toEqual([10, 18])
  })

  it('takes the nearest known ground where the terrain is not read yet, and nothing when none is', () => {
    const grid = new Float64Array([Number.NaN, 5, Number.NaN, Number.NaN])

    expect(Array.from(fillUnknownGridPoints(grid, 1)!)).toEqual([5, 5, 5, 5])
    // The grid itself keeps its unknown points, read again later.
    expect(Number.isNaN(grid[0])).toBe(true)
    expect(fillUnknownGridPoints(new Float64Array([Number.NaN, Number.NaN, Number.NaN, Number.NaN]), 1)).toBeNull()
  })
})

describe('extrusion tiles', () => {
  it('builds walls and roofs with heights at the tile zoom and one deeper, and leaves them out of draped tiles', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/14/1/2.pbf': buildingTile() })
    const processor = await MapStyleProcessor.create(
      { style: buildingStyle(), baseUrl: 'https://maps.test/style.json', requestHeaders: {}, localFontFamily: 'x', extrusions: true },
      { fetch },
    )

    expect(processor.summary.extrusionLayers).toEqual([{ id: 'buildings', source: 'base', minimumZoom: 13, maximumZoom: 25 }])
    const bucket = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 14, zoom: 14, extrusions: true })
    const mesh = bucket.extrusions!

    expect(mesh.buildingVertexStarts).toHaveLength(3)
    // At zoom 14 the height is 0, at 15 the full height: roofs on the ground, moving up by the camera's zoom.
    expect(Math.max(...Array.from(mesh.heightDeltas))).toBe(90)
    expect(mesh.layers[0]).toMatchObject({ layerId: 'buildings', opacity: 0.8, nextZoomOpacity: 0.8 })
    // Data-driven colour: one green house, one red tower.
    let reds = 0

    for (let index = 0; index < mesh.colors.length; index += 4) if (mesh.colors[index]! > mesh.colors[index + 1]!) reds++

    expect(reds).toBe(mesh.buildingVertexStarts[2]! - mesh.buildingVertexStarts[1]!)
    expect(bucket.byteLength).toBeGreaterThan(0)
    // The draped tile has no shapes for them.
    const draped = await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 14, zoom: 14 })

    expect(draped.shapes).toBeNull()
    // Drawn flat without 3D extrusions.
    const flat = await MapStyleProcessor.create(
      { style: buildingStyle(), baseUrl: 'https://maps.test/style.json', requestHeaders: {}, localFontFamily: 'x' },
      { fetch },
    )

    expect((await flat.processTile({ sourceId: 'base', x: 1, y: 2, z: 14, zoom: 14 })).shapes).not.toBeNull()
  })

  it('skips layers below their minimum zoom and keys tiles apart from draped and label tiles', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/12/1/2.pbf': buildingTile() })
    const processor = await MapStyleProcessor.create(
      { style: buildingStyle(), baseUrl: 'https://maps.test/style.json', requestHeaders: {}, localFontFamily: 'x', extrusions: true },
      { fetch },
    )

    expect((await processor.processTile({ sourceId: 'base', x: 1, y: 2, z: 12, zoom: 12, extrusions: true })).extrusions ?? null).toBeNull()
    const request = { sourceId: 'base', x: 1, y: 2, z: 14, zoom: 15 }

    expect(bucketKey({ ...request, extrusions: true })).toBe(extrusionTileKey(request))
    expect(new Set([bucketKey(request), bucketKey({ ...request, symbols: true }), bucketKey({ ...request, extrusions: true })]).size).toBe(3)
  })
})

describe('far extrusion tiles', () => {
  it('reads far buildings at the zoom that has single buildings, four tiles for one', () => {
    const source = { id: 'base', type: 'vector', minimumZoom: 0, maximumZoom: 14 } as MapStyleSourceSummary
    const layers = [{ id: 'buildings', source: 'base', minimumZoom: 13, maximumZoom: 25 }]
    const requests = (tile: PyramidTile, maximumZoom = 14) => {
      return [...collectDataTiles([tile], { ...source, maximumZoom }, layers).values()].map(({ x, y, z, zoom }) => [z, x, y, zoom])
    }

    expect(requests({ x: 3, y: 5, z: 13 })).toEqual([
      [14, 6, 10, 13],
      [14, 7, 10, 13],
      [14, 6, 11, 13],
      [14, 7, 11, 13],
    ])
    // A source without that zoom gives what it has, and deeper tiles share theirs.
    expect(requests({ x: 3, y: 5, z: 13 }, 13)).toEqual([[13, 3, 5, 13]])
    expect(requests({ x: 3, y: 5, z: 13 }, 12)).toEqual([[12, 1, 2, 13]])
    expect(requests({ x: 13, y: 21, z: 15 })).toEqual([[14, 6, 10, 15]])
    expect(requests({ x: 3, y: 5, z: 12 })).toEqual([])
    // Left whole though near the camera: styled at the data's zoom, so its low buildings keep their walls.
    expect(requests({ x: 3, y: 5, z: 13, unsplit: true })[0]).toEqual([14, 6, 10, 14])
    expect(requests({ x: 3, y: 5, z: 13, unsplit: true }, 13)).toEqual([[13, 3, 5, 13]])
    expect(requests({ x: 13, y: 21, z: 15, unsplit: true })).toEqual([[14, 6, 10, 15]])
  })

  it('leaves out the low walls of a tile drawn a zoom above its data, and keeps towers whole', async () => {
    const { fetch } = createFakeFetch({ 'https://maps.test/tiles/14/8000/6000.pbf': buildingTile() })
    const style = buildingStyle()
    const [layer] = style.layers

    // 10 and 30 m: two pixels at zoom 13 are 14 m there.
    Object.assign(layer!.paint, { 'fill-extrusion-height': ['/', ['get', 'height'], 3] })
    const processor = await MapStyleProcessor.create(
      { style, baseUrl: 'https://maps.test/style.json', requestHeaders: {}, localFontFamily: 'x', extrusions: true },
      { fetch },
    )
    const vertexCounts = async (zoom: number) => {
      const starts = (await processor.processTile({ sourceId: 'base', x: 8000, y: 6000, z: 14, zoom, extrusions: true })).extrusions!.buildingVertexStarts

      return [starts[1]! - starts[0]!, starts[2]! - starts[1]!]
    }

    // Four roof corners, and four per wall.
    expect(await vertexCounts(14)).toEqual([20, 20])
    expect(await vertexCounts(13)).toEqual([4, 20])
  })
})
