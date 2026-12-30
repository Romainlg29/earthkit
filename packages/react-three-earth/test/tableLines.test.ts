import type { Feature, FeatureCollection, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { shapeTableData } from '../src/vector/shapes/types.js'
import { ShapeTable } from '../src/vector/ShapeTable.js'
import { GeoJsonTileSource, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'
import { BoxTree } from '../src/vector/worker/table/boxTree.js'
import { TileCutter, type CutTile } from '../src/vector/worker/table/cutTile.js'
import { projectShapes } from '../src/vector/worker/table/projectShapes.js'

const context = { fetch: () => Promise.reject(new Error('no network')), baseUrl: 'https://maps.test/' } as never

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification>): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, ...options }, context)

let seed = 0
const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648

const walk = (count: number, step: number, longitude = random() * 360 - 180, latitude = random() * 140 - 70): Position[] =>
  Array.from({ length: count }, () => {
    longitude += (random() - 0.5) * step
    latitude = Math.max(-85, Math.min(85, latitude + (random() - 0.5) * step))

    return [Math.round(longitude * 1e6) / 1e6, Math.round(latitude * 1e6) / 1e6]
  })

/** A ring that winds in and out many times, so a tile sees several separate runs of it. */
const coast = (count: number, [longitude, latitude]: [number, number], radius: number, noise = 0.05): Position[] => {
  const ring = Array.from({ length: count }, (_unused, i) => {
    const angle = (i / count) * 2 * Math.PI
    const reach = radius * (1 + 0.3 * Math.sin(angle * 37) + random() * noise)

    return [Math.round((longitude + reach * Math.cos(angle)) * 1e6) / 1e6, Math.round((latitude + reach * Math.sin(angle)) * 1e6) / 1e6]
  })

  return [...ring, ring[0]!]
}

const feature = (id: number, geometry: Feature['geometry']): Feature => ({ type: 'Feature', id, properties: { kind: id % 3 }, geometry })

/** Lines that leave tiles and come back in several pieces, some across the antimeridian, among other shapes. */
const lines = (start: number): FeatureCollection => {
  seed = start

  return {
    type: 'FeatureCollection',
    features: [
      ...Array.from({ length: 20 }, (_unused, i) => feature(i, { type: 'LineString', coordinates: walk(60, 12) })),
      feature(20, { type: 'MultiLineString', coordinates: [walk(30, 20), [], walk(10, 0.001)] }),
      feature(21, { type: 'LineString', coordinates: walk(80, 4, 179, 0) }),
      feature(22, { type: 'Point', coordinates: [2, 3] }),
      feature(23, { type: 'Polygon', coordinates: [coast(40, [20, 10], 15)] }),
      feature(24, {
        type: 'LineString',
        coordinates: [
          [5, 5],
          [5, 5],
        ],
      }),
    ],
  }
}

const read = async (source: GeoJsonTileSource, z: number, x: number, y: number) => {
  const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

  const features = Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
    const found = layer!.feature(index)

    return { id: found.id, type: found.type, properties: found.properties, rings: found.loadGeometry() }
  })

  // Without simplification geojson-vt keeps a feature for an empty part of a MultiLineString, which draws nothing
  return features.filter(({ rings }) => rings.some(ring => ring.length > 0))
}

const METRICS = ['mapbox_clip_feature_len', 'mapbox_clip_seg_len', 'mapbox_clip_start', 'mapbox_clip_end']

type Tile = Awaited<ReturnType<typeof read>>

const shapeOf = (tile: Tile): unknown =>
  tile.map(({ id, type, properties, rings }) => [id, type, Object.keys(properties), type === 2 ? rings.length : 0, properties['kind']])

/** The metrics agree within the rounding geojson-vt's zoom by zoom clip adds. */
const expectSameMetrics = (cut: Tile, oracle: Tile, where: string): void => {
  for (const [index, { properties }] of oracle.entries()) {
    for (const name of METRICS) {
      const expected = properties[name] as number | undefined

      if (expected === undefined) continue

      const allowed = name.endsWith('len') ? 2 + expected * 1e-5 : 1e-4

      expect(Math.abs((cut[index]!.properties[name] as number) - expected), `${where} ${name}`).toBeLessThan(allowed)
    }
  }
}

const addresses = (data: FeatureCollection): Array<[number, number, number]> => {
  const tiles: Array<[number, number, number]> = []

  for (let z = 0; z <= 4; z++) {
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) tiles.push([z, x, y])
  }

  const [longitude, latitude] = (data.features[0]!.geometry as { coordinates: Position[] }).coordinates[7]!
  const sine = Math.sin((latitude! * Math.PI) / 180)

  for (const z of [7, 10]) {
    const x = Math.floor(((longitude! + 180) / 360) * 2 ** z)

    tiles.push([z, ((x % 2 ** z) + 2 ** z) % 2 ** z, Math.floor((0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * 2 ** z)])
  }

  return tiles
}

const variants = [
  ['defaults', {}],
  ['generated ids and a filter', { generateId: true, filter: ['!=', ['get', 'kind'], 1] }],
  ['no buffer and no simplification', { buffer: 0, tolerance: 0 }],
  ['a deepest zoom past 32 bits', { maxzoom: 24 }],
] as const

describe('line metrics of a ShapeTable against geojson-vt', () => {
  it.each(variants)('tags the same pieces with %s', async (_name, options) => {
    for (const start of [11, 2931, 3908]) {
      const data = lines(start)
      const specification = { ...options, lineMetrics: true } as never
      const objects = await create(data, specification)
      const table = await create(ShapeTable.fromGeoJson(data, { precision: 'full' }), specification)
      let pieces = 0

      for (const [z, x, y] of addresses(data)) {
        const expected = await read(objects, z, x, y)
        const cut = await read(table, z, x, y)

        expect(shapeOf(cut), `${z}/${x}/${y}`).toStrictEqual(shapeOf(expected))
        expectSameMetrics(cut, expected, `${z}/${x}/${y}`)
        pieces += expected.filter(({ properties }) => (properties['mapbox_clip_start'] as number) > 0).length
      }

      expect(pieces).toBeGreaterThan(100)
    }
  })

  it('gives a layer that names no property the metrics its gradient reads', async () => {
    const table = await create(ShapeTable.fromGeoJson(lines(11), { precision: 'full' }), { lineMetrics: true })
    const layer = (await table.loadTile(0, 0, 0))!.layers['_geojsonTileLayer']!

    expect(Object.keys(layer.feature(0).propertiesFor!(new Set()))).toStrictEqual(METRICS)
  })
})

/** Without the points along a buffer edge, where the two clips may keep different ones. */
const corners = (ring: string[], edges: readonly number[]): string[] => {
  const points = ring.map(point => point.split(',').map(Number))

  for (let i = 0; i < points.length && points.length > 2; i++) {
    const before = points[(i + points.length - 1) % points.length]!
    const after = points[(i + 1) % points.length]!
    const point = points[i]!

    if ([0, 1].some(axis => edges.includes(point[axis]!) && before[axis] === point[axis] && after[axis] === point[axis])) {
      points.splice(i, 1)
      i = Math.max(i - 2, -1)
    }
  }

  return points.map(point => point.join())
}

/**
 * A cut tile's rings. A closed one is compared by its corners, from its smallest point: passing over a run outside the
 * tile may change which point the clip starts it at, and which it keeps along an edge, which draws the same.
 */
const ringsOf = ({ coordinates, ringEnds, featureEnds }: CutTile, edges: readonly number[]): unknown => {
  const rings = Array.from(ringEnds, (end, ring) => {
    const start = ring === 0 ? 0 : ringEnds[ring - 1]!
    const points = Array.from({ length: (end - start) / 2 }, (_unused, i) => `${coordinates[start + i * 2]},${coordinates[start + i * 2 + 1]}`)

    if (points.length < 2 || points[0] !== points.at(-1)) return points

    const open = corners(points.slice(0, -1), edges)

    const smallest = open.toSorted()[0]
    // A point the ring passes twice can start it at either
    const starts = open.flatMap((point, i) => (point === smallest ? [i] : []))

    return starts.map(i => [...open.slice(i), ...open.slice(0, i)].join(' ')).toSorted()[0]
  })

  return { rings, featureEnds: [...featureEnds] }
}

describe('long outlines of a ShapeTable', () => {
  it.each([
    ['polygons', (): Feature[] => [feature(1, { type: 'Polygon', coordinates: [coast(5000, [10, 20], 30), coast(900, [10, 20], 8)] })]],
    ['lines and the antimeridian', (): Feature[] => [feature(1, { type: 'LineString', coordinates: coast(3000, [178, 0], 12) })]],
    // Detail far below a low zoom's tolerance: whole runs in view are passed over for their chords
    ['a smooth polygon', (): Feature[] => [feature(1, { type: 'Polygon', coordinates: [coast(20000, [10, 20], 30, 1e-6)] })]],
    ['a hole outside its polygon', (): Feature[] => [feature(1, { type: 'Polygon', coordinates: [coast(20, [10, 20], 2), coast(300, [40, 20], 4)] })]],
    ['a walk', (): Feature[] => [feature(1, { type: 'LineString', coordinates: walk(4000, 3) })]],
  ])('cuts %s as when every position is read', (_name, features) => {
    seed = 7
    const data = ShapeTable.fromGeoJson({ type: 'FeatureCollection', features: features() })
    const arrays = shapeTableData(data.toTransferable())

    for (const buffer of [0, 1024]) {
      const settings = { extent: 8192, buffer, tolerance: 3, maximumZoom: 14, lineMetrics: false }
      const shapes = projectShapes(arrays, null, settings)
      const whole = new TileCutter(arrays, { ...shapes, runs: new Map() }, new BoxTree(shapes.boxes), settings)
      const skipping = new TileCutter(arrays, shapes, new BoxTree(shapes.boxes), settings)

      const edges = [-buffer || 0, 8192 + buffer]

      expect(shapes.runs.size).toBeGreaterThan(0)

      for (let z = 0; z <= 6; z++) {
        for (let x = 0; x < 2 ** z; x++) {
          for (let y = 0; y < 2 ** z; y++) {
            expect(ringsOf(skipping.cut(z, x, y, null), edges), `${z}/${x}/${y}`).toStrictEqual(ringsOf(whole.cut(z, x, y, null), edges))
          }
        }
      }
    }
  })
})
