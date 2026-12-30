import type { Position } from 'geojson'
import { classifyRings } from '@maplibre/maplibre-gl-style-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ShapeTable } from '../src/vector/index.js'
import { ringPoints, type FlatRings } from '../src/vector/worker/flatRings.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { ShapeBuilder, type LineStyle, type Point } from '../src/vector/worker/ShapeBuilder.js'
import { ShapeLayers } from '../src/vector/worker/shapeLayers.js'

afterEach(() => vi.restoreAllMocks())

/** The rings after an unrelated first one, as a feature in the middle of a tile has them. */
const flatten = (rings: readonly (readonly [number, number][])[]): FlatRings => {
  const all = [[[9, 9] as const, [8, 8] as const], ...rings]
  const ringEnds: number[] = []
  let end = 0

  for (const ring of all) ringEnds.push((end += ring.length * 2))

  return { coordinates: Int16Array.from(all.flat(2)), ringEnds: Uint32Array.from(ringEnds), first: 1, end: all.length }
}

const pointsOf = (flat: FlatRings): Point[][] => Array.from({ length: flat.end - flat.first }, (_unused, index) => ringPoints(flat, flat.first + index))

const build = (add: (builder: ShapeBuilder) => void) => {
  const builder = new ShapeBuilder()

  builder.setGroup(0)
  builder.setColor([1, 2, 3, 4])
  add(builder)

  return builder.build()
}

const box = (min: number, max: number, isReversed = false): [number, number][] => {
  const ring: [number, number][] = [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
    [min, min],
  ]

  return isReversed ? ring.reverse() : ring
}

const POLYGONS: Record<string, [number, number][][]> = {
  'one ring': [box(0, 100)],
  'one ring wound the other way': [box(0, 100, true)],
  'a hole': [box(0, 100), box(20, 40, true)],
  'two holes, the outer ring wound the other way': [box(0, 100, true), box(20, 40), box(60, 80)],
  'two polygons, each with a hole': [box(0, 100), box(20, 40, true), box(200, 300), box(220, 240, true)],
  'a ring without area first': [
    [
      [0, 0],
      [50, 0],
      [0, 0],
    ],
    box(0, 100),
    box(20, 40, true),
  ],
  'a ring without area between': [
    box(0, 100),
    [
      [5, 5],
      [9, 5],
      [5, 5],
    ],
    box(20, 40, true),
  ],
  'one ring without area': [
    [
      [0, 0],
      [50, 0],
      [0, 0],
    ],
  ],
  'one ring of two points': [
    [
      [0, 0],
      [50, 0],
    ],
  ],
  'no ring': [],
}

describe('ShapeBuilder, flat rings', () => {
  it.each(Object.entries(POLYGONS))('fills %s as it fills its points', (_name, rings) => {
    const flat = flatten(rings)
    // Another shape in the mesh, so that vertices without triangles are compared too
    const expected = build(builder => {
      builder.addCircle({ x: 0, y: 0 }, 5)
      builder.addPolygons(classifyRings(pointsOf(flat) as never, 500) as never)
    })

    expect(
      build(builder => {
        builder.addCircle({ x: 0, y: 0 }, 5)
        builder.addFlatPolygons(flat)
      }),
    ).toEqual(expected)
  })

  it.each<[string, LineStyle]>([
    ['solid', { width: 4, join: 'miter' }],
    ['bevelled', { width: 4, join: 'bevel' }],
    ['round', { width: 4, join: 'round', cap: 'round' }],
    ['blurred', { width: 4, blurWidth: 2 }],
    ['of no width', { width: 0 }],
  ])('strokes %s lines as it strokes their points', (_name, style) => {
    for (const rings of Object.values(POLYGONS)) {
      const flat = flatten(rings)
      const expected = build(builder => pointsOf(flat).forEach(points => builder.addLine(points, style)))

      expect(build(builder => builder.addFlatLines(flat, style))).toEqual(expected)
    }
  })

  it('fills and strokes after a blurred shape, whose edges every vertex then needs', () => {
    const flat = flatten(POLYGONS['a hole']!)
    const blurred = (builder: ShapeBuilder) => builder.addLine(pointsOf(flat)[0]!, { width: 4, blurWidth: 2 })
    const expected = build(builder => {
      blurred(builder)
      builder.addPolygons(classifyRings(pointsOf(flat) as never, 500) as never)
      for (const points of pointsOf(flat)) builder.addLine(points, { width: 2 })
    })

    expect(expected?.edges).not.toBeNull()
    expect(
      build(builder => {
        blurred(builder)
        builder.addFlatPolygons(flat)
        builder.addFlatLines(flat, { width: 2 })
      }),
    ).toEqual(expected)
  })
})

/** A square with this many square holes, in degrees. */
const sieve = (holes: number): Position[][] => {
  const ring = (west: number, south: number, size: number): Position[] => [
    [west, south],
    [west + size, south],
    [west + size, south + size],
    [west, south + size],
    [west, south],
  ]
  const columns = Math.ceil(Math.sqrt(holes))
  const step = 80 / Math.max(columns, 1)

  return [
    ring(0, 0, 80),
    ...Array.from({ length: holes }, (_unused, i) => ring((i % columns) * step + 0.5, Math.floor(i / columns) * step + 0.5, step / 3 + (i % 7) / 20).reverse()),
  ]
}

const drawFill = async (holes: number, paint: Record<string, unknown>, layout: Record<string, unknown> = {}) => {
  const data = ShapeTable.fromGeoJson({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', id: 1, properties: { kind: 'a', rank: 2 }, geometry: { type: 'Polygon', coordinates: sieve(holes) } },
      {
        type: 'Feature',
        id: 2,
        properties: { kind: 'b', rank: 1 },
        geometry: { type: 'Polygon', coordinates: sieve(1).map(ring => ring.map(([x, y]) => [x! - 90, y!])) },
      },
      { type: 'Feature', id: 3, properties: { kind: 'a' }, geometry: { type: 'LineString', coordinates: sieve(0)[0]! } },
    ],
  })
  const style = { version: 8, sources: { shapes: { type: 'geojson', data } }, layers: [{ id: 'shapes', type: 'fill', source: 'shapes', paint, layout }] }
  const processor = await MapStyleProcessor.create({ style, baseUrl: 'https://maps.test/', requestHeaders: {}, localFontFamily: 'x' } as never, {
    fetch: () => Promise.reject(new Error('no network')),
  })

  return (await processor.processTile({ sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 })).shapes
}

const COLORS = { 'fill-color': ['match', ['get', 'kind'], 'a', '#ff0000', '#00ff00'], 'fill-outline-color': '#0000ff' }
const HOVER = { 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ff0000', '#00ff00'], 'fill-outline-color': '#0000ff' }

describe('fill layers of table tiles', () => {
  it.each<[string, number, Record<string, unknown>, Record<string, unknown>?]>([
    ['with an outline', 9, COLORS],
    ['with a colour per feature state', 9, HOVER],
    ['at an opacity', 9, { ...COLORS, 'fill-opacity': 0.5 }],
    ['without antialiasing', 9, { ...COLORS, 'fill-antialias': false }],
    ['with more rings than a polygon keeps', 600, COLORS],
    ['moved by fill-translate', 9, { ...COLORS, 'fill-translate': [3, 5] }],
    ['with a sort key', 9, COLORS, { 'fill-sort-key': ['get', 'rank'] }],
  ])('draws a fill %s the same from flat rings and from points', async (_name, holes, paint, layout) => {
    const flat = await drawFill(holes, paint, layout)

    vi.spyOn(ShapeLayers.prototype, 'drawsFlatFill').mockReturnValue(false)
    expect(flat).not.toBeNull()
    expect(flat).toEqual(await drawFill(holes, paint, layout))
  })

  it('draws no outline without antialiasing', async () => {
    const outlined = await drawFill(2, COLORS)
    const plain = await drawFill(2, { ...COLORS, 'fill-antialias': false })

    expect(plain!.positions.length).toBeLessThan(outlined!.positions.length)
  })

  it('leaves a patterned fill to its image, drawing nothing while it is missing', async () => {
    expect(await drawFill(2, { ...COLORS, 'fill-pattern': 'missing', 'fill-antialias': false })).toBeNull()
  })

  it('makes no points for a plain fill', async () => {
    const add = vi.spyOn(ShapeLayers.prototype, 'add')

    await drawFill(2, COLORS)
    expect(add).not.toHaveBeenCalled()
    await drawFill(2, { ...COLORS, 'fill-translate': [3, 5] })
    expect(add).toHaveBeenCalled()
  })
})
