import { afterEach, describe, expect, it, vi } from 'vitest'

import { strokeReach } from '../src/vector/worker/lineGeometry.js'
import { ShapeLayers } from '../src/vector/worker/shapeLayers.js'
import type { TileBucket } from '../src/vector/worker/types.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { createProcessor } from './helpers/geojsonFixtures.js'
import { TILES } from './helpers/styleFixtures.js'

type Path = Array<[number, number]>

/** How far outside an edge the lines are placed, in tile units: from touching it to far past any stroke. */
const DISTANCES = [1, 8, 20, 60, 90, 150, 250, 330, 500, 700, 1500]

/** A line along each edge and a sharp turn pointing at it, at every distance outside the tile. */
const linesAround = (): Path[] =>
  DISTANCES.flatMap(distance => {
    const before = -distance
    const after = 4096 + distance

    return [
      [
        [500, before],
        [3500, before],
      ],
      [
        [3500, after],
        [500, after],
      ],
      [
        [before, 3500],
        [before, 500],
      ],
      [
        [after, 500],
        [after, 3500],
      ],
      // Turns whose mitre points into the tile
      [
        [before - 300, 1000],
        [before, 1100],
        [before - 300, 1200],
      ],
      [
        [after + 300, 2000],
        [after, 2100],
        [after + 300, 2200],
      ],
    ] as Path[]
  })

const squaresAround = (): Path[][] =>
  DISTANCES.flatMap(distance => {
    const boxes: Array<[number, number]> = [
      [-distance - 200, 1000],
      [4096 + distance, 2000],
      [1000, -distance - 200],
      [2000, 4096 + distance],
    ]

    return boxes.map(([x, y]) => [
      [
        [x, y],
        [x + 200, y],
        [x + 200, y + 200],
        [x, y + 200],
        [x, y],
      ] as Path,
    ])
  })

const archive = () =>
  encodeVectorTile([
    { name: 'lines', features: linesAround().map((line, id) => ({ type: 'LineString' as const, id, geometry: [line], properties: { width: (id % 5) * 10 } })) },
    { name: 'areas', features: squaresAround().map((rings, id) => ({ type: 'Polygon' as const, id, geometry: rings, properties: {} })) },
  ])

const lineLayer = (paint: object, layout: object = {}) => ({ id: 'line', type: 'line', source: 'base', 'source-layer': 'lines', paint, layout })
const fillLayer = (paint: object) => ({ id: 'fill', type: 'fill', source: 'base', 'source-layer': 'areas', paint })

const build = async (layer: object, zoom = 0): Promise<TileBucket> => {
  const processor = await createProcessor({ base: { type: 'vector', tiles: [TILES] } }, [layer], { 'https://maps.test/0/0/0.pbf': archive() })

  return processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 0, zoom })
}

/** The triangles that can put a pixel on the tile: those whose box meets it, as text to compare. */
const trianglesOnTile = ({ shapes }: TileBucket): string[] => {
  const triangles: string[] = []

  for (let start = 0; start < (shapes?.indices.length ?? 0); start += 3) {
    const corners = [0, 1, 2].map(corner => shapes!.indices[start + corner]! * 2)
    const xs = corners.map(vertex => shapes!.positions[vertex]!)
    const ys = corners.map(vertex => shapes!.positions[vertex + 1]!)

    if (Math.max(...xs) < 0 || Math.max(...ys) < 0 || Math.min(...xs) > 4096 || Math.min(...ys) > 4096) continue

    triangles.push(xs.map((x, index) => `${x.toFixed(2)},${ys[index]!.toFixed(2)}`).join(' '))
  }

  return triangles
}

const vertexCount = (bucket: TileBucket): number => (bucket.shapes?.positions.length ?? 0) / 2

/** The tile built with and without the culling. */
const compare = async (layer: object, zoom = 0) => {
  const culled = await build(layer, zoom)
  const spy = vi.spyOn(ShapeLayers.prototype, 'isOutsideTile').mockReturnValue(false)
  const complete = await build(layer, zoom)

  spy.mockRestore()

  return { culled, complete }
}

afterEach(() => void vi.restoreAllMocks())

// At zoom 0 a map pixel is 8 tile units
describe('culling shapes outside their tile', () => {
  it.each<[string, object]>([
    ['thin lines', lineLayer({ 'line-width': 1 })],
    ['wide lines', lineLayer({ 'line-width': 40 })],
    ['widths from the data', lineLayer({ 'line-width': ['get', 'width'] })],
    ['widths interpolated by zoom', lineLayer({ 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 2, 4, 80] })],
    ['lines offset to either side', lineLayer({ 'line-width': 12, 'line-offset': 40 })],
    ['negative offsets', lineLayer({ 'line-width': 12, 'line-offset': -40 })],
    ['gap widths', lineLayer({ 'line-width': 6, 'line-gap-width': 50 })],
    ['blurred lines', lineLayer({ 'line-width': 30, 'line-blur': 10 })],
    ['translated lines', lineLayer({ 'line-width': 4, 'line-translate': [60, -45] })],
    ['long mitres and square caps', lineLayer({ 'line-width': 30 }, { 'line-miter-limit': 6, 'line-cap': 'square' })],
    ['round caps and joins', lineLayer({ 'line-width': 30 }, { 'line-cap': 'round', 'line-join': 'round' })],
    ['dashes', lineLayer({ 'line-width': 30, 'line-dasharray': [2, 1] })],
    ['fills', fillLayer({ 'fill-color': '#ff0000' })],
    ['outlined fills', fillLayer({ 'fill-color': '#ff0000', 'fill-outline-color': '#000000' })],
    ['translated fills', fillLayer({ 'fill-color': '#ff0000', 'fill-translate': [-50, 70] })],
  ])('keeps every triangle that can show: %s', async (_name, layer) => {
    const { culled, complete } = await compare(layer, 1)

    expect(trianglesOnTile(culled)).toEqual(trianglesOnTile(complete))
    expect(vertexCount(culled)).toBeLessThan(vertexCount(complete))
  })

  it('still asks to be built again when a feature state can widen a line it left out', async () => {
    const width = ['case', ['boolean', ['feature-state', 'selected'], false], 200, 1]
    const { culled, complete } = await compare(lineLayer({ 'line-width': width }))

    expect(vertexCount(culled)).toBeLessThan(vertexCount(complete))
    expect(culled.rebuildFeatureKeys).toEqual(complete.rebuildFeatureKeys)
  })

  it('keeps circles outside the tile, as before', async () => {
    const layer = { id: 'circle', type: 'circle', source: 'base', 'source-layer': 'lines', paint: { 'circle-radius': 30 } }
    const { culled, complete } = await compare(layer)

    expect(vertexCount(culled)).toBe(vertexCount(complete))
  })
})

describe('how far outside its tile a fill is kept', () => {
  /** Vertices of a 10 unit square `distance` source units west of the tile, at zoom 0. */
  const verticesAt = async (distance: number, extent: number, layer = fillLayer({ 'fill-color': '#ff0000' })): Promise<number> => {
    const west = -distance - 10
    const square: Path = [
      [west, 100],
      [-distance, 100],
      [-distance, 110],
      [west, 110],
      [west, 100],
    ]
    const tile = encodeVectorTile([{ name: 'areas', extent, features: [{ type: 'Polygon', id: 1, geometry: [square], properties: {} }] }])
    const processor = await createProcessor({ base: { type: 'vector', tiles: [TILES] } }, [layer], { 'https://maps.test/0/0/0.pbf': tile })

    return vertexCount(await processor.processTile({ sourceId: 'base', x: 0, y: 0, z: 0, zoom: 0 }))
  }

  it.each([512, 4096, 8192])('is two map pixels, whatever the source extent (%i)', async extent => {
    const pixel = extent / 512

    expect(await verticesAt(2 * pixel, extent)).toBeGreaterThan(0)
    expect(await verticesAt(3 * pixel, extent)).toBe(0)
  })

  it('is a pixel more with an outline', async () => {
    const outlined = fillLayer({ 'fill-color': '#ff0000', 'fill-outline-color': '#000000' })

    expect(await verticesAt(24, 4096, outlined)).toBeGreaterThan(0)
    expect(await verticesAt(32, 4096, outlined)).toBe(0)
  })

  it('keeps a hairline as wide as it is drawn', async () => {
    const hairline = { ...lineLayer({ 'line-width': 0.1 }), 'source-layer': 'areas' }

    // Two pixels of guard, and one for the mitre of a line drawn a pixel wide
    expect(await verticesAt(24, 4096, hairline)).toBeGreaterThan(0)
    expect(await verticesAt(32, 4096, hairline)).toBe(0)
  })
})

describe('culling GeoJSON features in the buffer of a tile', () => {
  // East of tile (0, 0) at zoom 1, which ends at the prime meridian, but inside its buffer
  const ring = [
    [1, 10],
    [2, 10],
    [2, 11],
    [1, 11],
    [1, 10],
  ]
  const data = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} }

  const shapesWith = async (paint: object) => {
    const processor = await createProcessor({ area: { type: 'geojson', data } }, [{ id: 'fill', type: 'fill', source: 'area', paint }])

    return (await processor.processTile({ sourceId: 'area', x: 0, y: 0, z: 1, zoom: 1 })).shapes
  }

  it('drops a polygon beyond the edge, and keeps it when translated back over the tile', async () => {
    expect(await shapesWith({ 'fill-color': '#ff0000' })).toBeNull()
    expect(await shapesWith({ 'fill-color': '#ff0000', 'fill-translate': [-20, 0] })).not.toBeNull()
  })
})

describe('strokeReach', () => {
  it('covers the offset, the gap, mitres and square caps', () => {
    expect(strokeReach({ width: 10, join: 'round' })).toBeCloseTo(5 * 1.05)
    expect(strokeReach({ width: 10 })).toBe(10)
    expect(strokeReach({ width: 10, offset: -20 })).toBe(50)
    expect(strokeReach({ width: 10, gapWidth: 30, miterLimit: 1 })).toBe(25)
    expect(strokeReach({ width: 10, join: 'bevel', cap: 'square' })).toBeCloseTo(5 * Math.SQRT2)
  })
})
