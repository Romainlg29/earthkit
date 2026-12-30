import type { FeatureCollection, Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { ShapeTable } from '../src/vector/ShapeTable.js'
import { GeoJsonTileSource, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'

const context = { fetch: () => Promise.reject(new Error('no network')), baseUrl: 'https://maps.test/' } as never

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification> = {}): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, ...options }, context)

const read = async (source: GeoJsonTileSource, z: number, x: number, y: number) => {
  const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

  return Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
    const feature = layer!.feature(index)

    return {
      id: feature.id,
      type: feature.type,
      properties: feature.properties,
      rings: feature.loadGeometry().map(ring => ring.map(({ x: column, y: row }) => [column, row])),
    }
  })
}

let seed = 0
const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648

/** A random walk, so lines leave tiles and come back; the longitude may pass the antimeridian. */
const walk = (count: number, step: number, longitude = random() * 360 - 180, latitude = random() * 140 - 70): Position[] =>
  Array.from({ length: count }, () => {
    longitude += (random() - 0.5) * step
    latitude = Math.max(-85, Math.min(85, latitude + (random() - 0.5) * step))

    return [Math.round(longitude * 1e6) / 1e6, Math.round(latitude * 1e6) / 1e6]
  })

const star = (longitude: number, latitude: number, radius: number, clockwise: boolean): Position[] => {
  const ring = Array.from({ length: 24 }, (_unused, i) => {
    const angle = ((clockwise ? -i : i) / 24) * 2 * Math.PI
    const reach = radius * (i % 2 === 0 ? 1 : 0.5)

    return [Math.round((longitude + reach * Math.cos(angle)) * 1e6) / 1e6, Math.round((latitude + reach * Math.sin(angle)) * 1e6) / 1e6]
  })

  return [...ring, ring[0]!]
}

const polygon = (): Position[][] => {
  const longitude = random() * 380 - 190
  const latitude = random() * 120 - 60
  const radius = 10 ** (random() * 3 - 1.5)

  return [star(longitude, latitude, radius, random() < 0.5), star(longitude, latitude, radius * 0.3, random() < 0.5)]
}

/** A strip far thinner than a tile unit at most zooms: its outline must still be drawn. */
const strip = (): Position[][] => {
  const [longitude, latitude] = walk(1, 1)[0]!
  const length = 10 ** (random() * 2 - 1)
  const width = length * 10 ** (-random() * 4 - 1)
  const north = latitude! + width
  const east = longitude! + length

  return [
    [
      [longitude!, latitude!],
      [east, latitude!],
      [east, north],
      [longitude!, north],
      [longitude!, latitude!],
    ],
  ]
}

const geometry = (kind: number): Geometry | null => {
  if (kind % 16 === 14) return { type: 'Polygon', coordinates: strip() }

  switch (kind % 8) {
    case 0:
      return { type: 'Point', coordinates: walk(1, 1)[0]! }
    case 1:
      return { type: 'MultiPoint', coordinates: walk(5, 40) }
    case 2:
      return { type: 'LineString', coordinates: walk(60, 8) }
    case 3:
      return { type: 'MultiLineString', coordinates: [walk(20, 30), [], walk(10, 0.001)] }
    case 4:
      return { type: 'Polygon', coordinates: polygon() }
    case 5:
      return { type: 'MultiPolygon', coordinates: [polygon(), polygon()] }
    case 6:
      return null
    default:
      return { type: 'LineString', coordinates: walk(40, 3, 179, 0) }
  }
}

const collectionOf = (start: number): FeatureCollection => {
  seed = start

  return {
    type: 'FeatureCollection',
    features: Array.from({ length: 160 }, (_unused, i) => ({
      type: 'Feature',
      id: i + 1,
      properties: { kind: i % 8, name: `n${i % 5}` },
      geometry: geometry(i) as Geometry,
    })),
  }
}

const tileOf = ([longitude, latitude]: Position, z: number): [number, number, number] => {
  const sine = Math.sin((latitude! * Math.PI) / 180)
  const x = Math.floor(((longitude! + 180) / 360) * 2 ** z)
  const y = Math.floor((0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * 2 ** z)

  return [z, ((x % 2 ** z) + 2 ** z) % 2 ** z, y]
}

/** Every tile up to zoom 3, then those around some vertices at deeper zooms. */
const addresses = ({ features }: FeatureCollection): Array<[number, number, number]> => {
  const tiles: Array<[number, number, number]> = []

  for (let z = 0; z <= 3; z++) {
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) tiles.push([z, x, y])
  }

  for (let i = 2; i < features.length; i += 8) {
    const vertex = (features[i]!.geometry as { coordinates: Position[] }).coordinates[7]!

    for (const z of [6, 9, 14]) tiles.push(tileOf(vertex, z))
  }

  return tiles
}

type Tile = Awaited<ReturnType<typeof read>>

/** The tile's edges with its buffer, in tile units: what a clip leaves lies on them. */
type Edges = readonly [number, number]

/** Whether the three points lie along one buffer edge, the only place the two clips may differ. */
const isAlongEdge = (before: number[], point: number[], after: number[], edges: Edges): boolean =>
  [0, 1].some(axis => edges.includes(point[axis]!) && before[axis] === point[axis] && after[axis] === point[axis])

/**
 * A polygon ring without its closing point, nor the points along a buffer edge: geojson-vt clips zoom by zoom, so it
 * keeps other points there. A ring with no area on an edge is left empty.
 */
const corners = (ring: number[][], edges: Edges): number[][] => {
  const points = ring.slice(0, -1)

  for (let i = 0; i < points.length && points.length > 2; i++) {
    const before = points[(i + points.length - 1) % points.length]!

    if (isAlongEdge(before, points[i]!, points[(i + 1) % points.length]!, edges)) {
      points.splice(i, 1)
      i = -1
    }
  }

  const isFlat = [0, 1].some(axis => edges.includes(points[0]![axis]!) && points.every(point => point[axis] === points[0]![axis]))

  return isFlat ? [] : points
}

const normalise = (tile: Tile, edges: Edges): Tile =>
  tile
    .map(feature => (feature.type === 3 ? { ...feature, rings: feature.rings.map(ring => corners(ring, edges)).filter(ring => ring.length > 0) } : feature))
    .filter(feature => feature.rings.length > 0)

/** The geometry's lines (a point is a line of one), in fractions of the world. */
const projectedLines = (shape: Geometry): number[][][] => {
  const depth = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 }
  const flatten = (coordinates: unknown, levels: number): Position[][] =>
    levels <= 1 ? [coordinates as Position[]] : (coordinates as unknown[]).flatMap(child => flatten(child, levels - 1))
  const { type, coordinates } = shape as Exclude<Geometry, { type: 'GeometryCollection' }>
  const lines = type === 'Point' ? [[coordinates]] : type === 'MultiPoint' ? coordinates.map(position => [position]) : flatten(coordinates, depth[type])

  return lines.map(line =>
    line.map(([longitude, latitude]) => {
      const sine = Math.sin((latitude! * Math.PI) / 180)

      const y = 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)

      // The projection stops at the world's edges
      return [longitude! / 360 + 0.5, Math.max(0, Math.min(1, y))]
    }),
  )
}

const known = new WeakMap<Geometry, number[][][]>()

/** Projected once: every tile asks for them again. */
const linesOf = (shape: Geometry): number[][][] => {
  const lines = known.get(shape) ?? projectedLines(shape)

  known.set(shape, lines)

  return lines
}

const segmentDistance = ([x, y]: number[], [fromX, fromY]: number[], [toX, toY]: number[]): number => {
  const spanX = toX! - fromX!
  const spanY = toY! - fromY!
  const squared = spanX * spanX + spanY * spanY
  const along = squared === 0 ? 0 : ((x! - fromX!) * spanX + (y! - fromY!) * spanY) / squared
  const clamped = Math.max(0, Math.min(1, along))

  return Math.hypot(x! - fromX! - clamped * spanX, y! - fromY! - clamped * spanY)
}

/** Whether a tile point is within `limit` units of the exact projected outline, the world's copies counted. */
const isOnOutline = (point: number[], lines: number[][][], [z, x, y]: [number, number, number], limit: number): boolean => {
  const units = 4096 * 2 ** z
  const reach = limit / units

  return [-1, 0, 1].some(copy => {
    const world = [(point[0]! + x * 4096) / units - copy, (point[1]! + y * 4096) / units]

    return lines.some(line => line.some((to, i) => segmentDistance(world, line[Math.max(0, i - 1)]!, to) < reach))
  })
}

/** One cut tile's place, the edges of its buffer, and whether its ids are generated ones. */
interface Place {
  address: [number, number, number]
  edges: Edges
  isGenerated: boolean
}

/** Every point lies on the exact outline, or is a corner of the buffered tile. */
const expectOnOutline = (tile: Tile, { features }: FeatureCollection, { address, edges, isGenerated }: Place): void => {
  const shapes = new Map(features.map((feature, index) => [isGenerated ? index : feature.id, feature.geometry]))

  for (const feature of tile) {
    const shape = shapes.get(feature.id as number)

    if (shape === undefined || shape === null) continue

    const lines = linesOf(shape)

    for (const point of feature.rings.flat()) {
      if (edges.includes(point[0]!) && edges.includes(point[1]!)) continue

      // `expect` costs far more than the distance, so it only runs to report a point that is off
      if (!isOnOutline(point, lines, address, 1.5)) {
        expect.fail(`${address.join('/')}, feature ${feature.id}: ${point.join()} is off the outline`)
      }
    }
  }
}

/** Same features in the same order with the same rings; geojson-vt's own rounding may move a point a few units. */
const expectSameShape = (cut: Tile, oracle: Tile, edges: Edges, where: string): void => {
  const shape = (tile: Tile): unknown =>
    normalise(tile, edges).map(feature => [feature.id, feature.type, feature.properties, feature.rings.map(ring => ring.length)])

  expect(shape(cut), where).toStrictEqual(shape(oracle))
}

const variants = [
  ['defaults', {}],
  ['generated ids', { generateId: true }],
  ['no buffer and no simplification', { buffer: 0, tolerance: 0 }],
  ['a deepest zoom past 32 bits', { maxzoom: 24 }],
  ['a low deepest zoom', { maxzoom: 9 }],
  ['a filter and a promoted id', { filter: ['!=', ['get', 'name'], 'n1'], promoteId: 'name' }],
] as const

/** Compares every address of one collection; returns how many features geojson-vt answered. */
const compare = async (data: FeatureCollection, specification: Partial<GeoJsonSourceSpecification>) => {
  const objects = await create(data, specification)
  const table = await create(ShapeTable.fromGeoJson(data, { precision: 'full' }), specification)
  const buffer = (specification.buffer ?? 128) * 8
  const edges = [-buffer || 0, 4096 + buffer] as const
  let seen = 0

  for (const address of addresses(data)) {
    const [z, x, y] = address

    if (z > objects.maximumZoom) continue

    const expected = await read(objects, z, x, y)
    const cut = await read(table, z, x, y)

    seen += expected.length
    expectSameShape(cut, expected, edges, address.join('/'))

    expectOnOutline(cut, data, { address, edges, isGenerated: specification.generateId === true })
  }

  return seen
}

describe('table tiles against geojson-vt and the exact geometry', () => {
  it.each(variants)('cuts the same tiles with %s', async (_name, options) => {
    for (const start of [11, 2931, 3908]) {
      expect(await compare(collectionOf(start), options as Partial<GeoJsonSourceSpecification>)).toBeGreaterThan(500)
    }
  })
})
