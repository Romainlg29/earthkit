import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { describe, expect, it } from 'vitest'

import { shapeTableData, type ShapeColumn } from '../src/vector/shapes/types.js'
import { ShapeTable } from '../src/vector/index.js'

const feature = (geometry: Geometry | null, properties: Feature['properties'] = {}, id?: string | number): Feature => ({
  type: 'Feature',
  geometry: geometry as Geometry,
  properties,
  ...(id === undefined ? {} : { id }),
})

const collection = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features })

const point = (longitude: number, latitude: number): Geometry => ({ type: 'Point', coordinates: [longitude, latitude] })

const square = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
]
const hole = [
  [0.2, 0.1],
  [0.8, 0.1],
  [0.8, 0.7],
  [0.2, 0.1],
]

const everyType: Geometry[] = [
  point(2.35, 48.85),
  { type: 'MultiPoint', coordinates: square },
  { type: 'LineString', coordinates: square },
  { type: 'MultiLineString', coordinates: [square, hole] },
  { type: 'Polygon', coordinates: [square, hole] },
  { type: 'MultiPolygon', coordinates: [[square, hole], [hole]] },
]

const emptyShapes: Geometry[] = [
  { type: 'Point', coordinates: [] },
  { type: 'MultiPoint', coordinates: [] },
  { type: 'LineString', coordinates: [] },
  { type: 'MultiLineString', coordinates: [] },
  { type: 'MultiLineString', coordinates: [[]] },
  { type: 'Polygon', coordinates: [] },
  { type: 'Polygon', coordinates: [[]] },
  { type: 'MultiPolygon', coordinates: [] },
  { type: 'MultiPolygon', coordinates: [[]] },
  { type: 'MultiPolygon', coordinates: [[[]], [square]] },
]

const arraysOf = (table: ShapeTable) => shapeTableData(table.toTransferable())

/** Through `postMessage`'s clone with the buffers moved, as a worker receives it. */
const transfer = (table: ShapeTable): ShapeTable => ShapeTable.fromTransferable(structuredClone(table.toTransferable(), { transfer: table.transferables() }))

describe('ShapeTable geometry', () => {
  const mixed = collection(...everyType.map(geometry => feature(geometry)), feature(null), ...emptyShapes.map(geometry => feature(geometry)))

  it.each(['full', 'centimeter'] as const)('gives back every geometry type, holes, empties and null at %s precision', precision => {
    expect(ShapeTable.fromGeoJson(mixed, { precision }).toGeoJson()).toStrictEqual(mixed)
  })

  it('gives back a single feature or a bare geometry as what it was', () => {
    const single = feature(point(1, 2), { name: 'a' }, 7)

    expect(ShapeTable.fromGeoJson(single).toGeoJson()).toStrictEqual(single)
    expect(ShapeTable.fromGeoJson(point(1, 2)).toGeoJson()).toStrictEqual(point(1, 2))
    expect(ShapeTable.fromGeoJson(collection()).toGeoJson()).toStrictEqual(collection())
  })

  it('keeps heights, and positions without one', () => {
    const line = feature({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1, 120.5],
        [2, 2, 0],
        [3, 3],
      ],
    })

    expect(ShapeTable.fromGeoJson(line).toGeoJson()).toStrictEqual(line)
    expect(arraysOf(ShapeTable.fromGeoJson(point(0, 0))).heights).toBeNull()
    expect(arraysOf(ShapeTable.fromGeoJson(line)).heights).toBeInstanceOf(Float32Array)
    expect(arraysOf(ShapeTable.fromGeoJson(line, { precision: 'full' })).heights).toBeInstanceOf(Float64Array)
  })

  it('reads centimeter heights to the millimetre', () => {
    const line = feature({
      type: 'LineString',
      coordinates: [
        [0, 0, 12.3],
        [1, 1, -431.768],
        [2, 2, 16_000.001],
      ],
    })

    expect(ShapeTable.fromGeoJson(line).toGeoJson()).toStrictEqual(line)
  })

  it("rejects a height past 32 bits, which 'full' holds", () => {
    const far = feature({ type: 'Point', coordinates: [0, 0, 1e39] })

    expect(() => ShapeTable.fromGeoJson(far)).toThrow(/height too large.*precision: 'full'/)
    expect(ShapeTable.fromGeoJson(far, { precision: 'full' }).toGeoJson()).toStrictEqual(far)
  })
})

describe('ShapeTable coordinates', () => {
  it('rounds centimeter coordinates to the nearest 1e-7 degree and gives clean decimals back', () => {
    const table = ShapeTable.fromGeoJson(point(2.123456749, -48.85000006))

    expect(table.toGeoJson()).toStrictEqual(point(2.1234567, -48.8500001))
    expect(arraysOf(table).coordinates).toStrictEqual(new Int32Array([21234567, -488500001]))
    expect(ShapeTable.fromGeoJson(point(0.3, 179.9999999)).toGeoJson()).toStrictEqual(point(0.3, 179.9999999))
  })

  it('keeps full precision coordinates exactly', () => {
    const exact = point(2.123456789012345, 1000.5)

    expect(ShapeTable.fromGeoJson(exact, { precision: 'full' }).toGeoJson()).toStrictEqual(exact)
  })

  it('reports its bounds and length', () => {
    const table = ShapeTable.fromGeoJson(collection(feature(point(-3, 5)), feature(null), feature(point(10, -2))))

    expect(table.length).toBe(3)
    expect(table.bounds).toStrictEqual([-3, -2, 10, 5])
    expect(ShapeTable.fromGeoJson(collection(feature(null))).bounds).toBeNull()
  })

  it('rejects a longitude past the 32-bit range instead of wrapping it', () => {
    const data = collection(feature(point(0, 0)), feature(point(215, 0), {}, 'far'))

    expect(() => ShapeTable.fromGeoJson(data)).toThrow(/feature 1 \(id "far"\).*precision: 'full'/)
    expect(() => ShapeTable.fromGeoJson(point(-214.8, 0))).toThrow(/214\.7/)
    expect(ShapeTable.fromGeoJson(point(214.7, 0)).toGeoJson()).toStrictEqual(point(214.7, 0))
  })

  it.each([
    ['NaN', [Number.NaN, 0]],
    ['a string', ['1', 0]],
    ['null', [0, null]],
    ['one number', [1]],
    ['four numbers', [1, 2, 3, 4]],
    ['a NaN height', [1, 2, Number.NaN]],
  ])('names the feature of a position with %s', (_name, position) => {
    const line = { type: 'LineString', coordinates: [[0, 0], position] } as Geometry

    expect(() => ShapeTable.fromGeoJson(collection(feature(point(0, 0)), feature(line)))).toThrow(/feature 1 has a/)
  })

  it('rejects a GeometryCollection, coordinates of the wrong depth, and data that is not GeoJSON', () => {
    const geometryCollection: Geometry = { type: 'GeometryCollection', geometries: [point(0, 0)] }

    expect(() => ShapeTable.fromGeoJson(geometryCollection)).toThrow(/split it into one feature per geometry/)
    expect(() => ShapeTable.fromGeoJson({ type: 'Polygon', coordinates: [1] } as unknown as Geometry)).toThrow(/feature 0/)
    expect(() => ShapeTable.fromGeoJson('{}' as unknown as Geometry)).toThrow(/not GeoJSON/)
  })
})

describe('ShapeTable properties and ids', () => {
  const properties = [
    { name: 'a', size: 1, flag: true, mixed: 1, tags: ['x', { deep: null }] },
    { name: null, size: null, mixed: '1' },
    { flag: false, mixed: true, tags: {} },
    { name: '', size: -0, mixed: 'true' },
    { name: 'a', size: Number.MAX_VALUE, mixed: '[1]', tags: [1] },
    { name: '\uFEFFé🌍', mixed: [1] },
    { name: '\uD800', mixed: -0 },
    { name: '\uD801', mixed: 0 },
    {},
  ]
  const data = collection(...properties.map(values => feature(point(0, 0), values)), feature(point(0, 0), null))

  it('gives back every value, keeping missing apart from null and look-alikes apart from each other', () => {
    const table = ShapeTable.fromGeoJson(data, { precision: 'full' })

    expect(table.toGeoJson()).toStrictEqual(data)
    expect(table.getProperty(1, 'name')).toBeNull()
    expect(table.getProperty(2, 'name')).toBeUndefined()
    expect(table.getProperty(1, 'size')).toBeNull()
    expect(table.getProperty(2, 'size')).toBeUndefined()
    expect(table.getProperty(0, 'unknown')).toBeUndefined()
    expect(table.getProperties(9)).toBeNull()
  })

  it('does not read what a feature lacks from the object prototype', () => {
    const table = ShapeTable.fromGeoJson(collection(feature(null, { constructor: 'x' }), feature(null, JSON.parse('{"__proto__": 1}') as object)))

    expect(table.getProperty(1, 'constructor')).toBeUndefined()
    expect(Object.keys(table.getProperties(1)!)).toStrictEqual(['__proto__'])
  })

  it('hands out its own copy of a nested value', () => {
    const table = ShapeTable.fromGeoJson(data)

    ;(table.getProperty(0, 'tags') as unknown[]).push('changed')

    expect(table.getProperty(0, 'tags')).toStrictEqual(['x', { deep: null }])
  })
})

describe('ShapeTable ids and bad values', () => {
  const data = collection(feature(point(0, 0), { name: 'a' }))

  it.each([
    ['numbers', [1, 2]],
    ['strings', ['a', 'b']],
    ['both, and features without one', [1, '1', undefined]],
  ])('keeps ids that are %s', (_name, ids) => {
    const features = collection(...ids.map(id => feature(point(0, 0), {}, id)))

    expect(ShapeTable.fromGeoJson(features).toGeoJson()).toStrictEqual(features)
  })

  it('has no id column when no feature has an id, and keeps absent properties absent', () => {
    const bare = { type: 'Feature', geometry: point(0, 0) } as Feature

    expect(arraysOf(ShapeTable.fromGeoJson(bare)).ids).toBeNull()
    expect(ShapeTable.fromGeoJson(bare).toGeoJson()).toStrictEqual(bare)
  })

  it('names the feature of a value JSON cannot hold', () => {
    const cycle: Record<string, unknown> = {}

    cycle.self = cycle

    for (const value of [1n, { deep: 1n }, cycle, { toJSON: (): undefined => undefined }, () => 0, Symbol('s')]) {
      expect(() => ShapeTable.fromGeoJson(collection(feature(null), feature(null, { bad: value })))).toThrow(/feature 1 has a value in property "bad"/)
      expect(() => ShapeTable.fromGeoJson(collection({ ...feature(null), id: value as unknown as string }))).toThrow(/feature 0 has an id/)
    }
  })

  it('names a feature that is not an object, and rejects an unknown precision', () => {
    const data = collection(feature(null), null as unknown as Feature)

    expect(() => ShapeTable.fromGeoJson(data)).toThrow(/feature 1 is not a Feature object/)
    expect(() => ShapeTable.fromGeoJson(point(0, 0), { precision: 'meter' as 'full' })).toThrow(/use 'centimeter' or 'full'/)
  })

  it('rejects an index it does not have', () => {
    const table = ShapeTable.fromGeoJson(data)

    for (const index of [-1, data.features.length, 0.5]) expect(() => table.getFeature(index)).toThrow(RangeError)
  })
})

/** Every feature with a few of many names, and values that need each column width. */
const sparseData = (count: number, names: number): FeatureCollection =>
  collection(
    ...Array.from({ length: count }, (_unused, i) =>
      feature(point(0, 0), { [`tag${i % names}`]: i, [`text${(i * 7) % names}`]: i % 3 === 0 ? null : `v${i}` }),
    ),
  )

const columnOf = (table: ShapeTable, name: string): ShapeColumn => arraysOf(table).properties.find(column => column.name === name)!

describe('ShapeTable memory', () => {
  it('stays bounded for many rare names, and gives them all back', () => {
    const data = sparseData(5000, 500)
    const table = ShapeTable.fromGeoJson(data, { precision: 'full' })

    expect(table.byteLength).toBeLessThan(400_000)
    // The geometry's few, and one for all 1,000 columns
    expect(table.transferables().length).toBeLessThan(8)
    expect(table.toGeoJson()).toStrictEqual(data)
    expect(table.getProperty(1, 'tag1')).toBe(1)
    expect(table.getProperty(1, 'tag2')).toBeUndefined()
    expect(columnOf(table, 'tag1').rows).toHaveLength(10)
  })

  it('reads a few rare names by search, in column order', () => {
    const data = sparseData(60, 3)
    const table = ShapeTable.fromGeoJson(data)

    expect(columnOf(table, 'tag1').rows).not.toBeNull()
    expect(table.toGeoJson()).toStrictEqual(data)
  })

  it.each([
    ['bytes', [-128, 0, 127], Int8Array],
    ['a number above a byte', [128], Int16Array],
    ['a number below a byte', [-129], Int16Array],
    ['16-bit numbers', [-32768, 32767], Int16Array],
    ['a number above 16 bits', [32768], Int32Array],
    ['a number below 16 bits', [-32769], Int32Array],
    ['whole numbers', [1, -2147483648, 2147483647], Int32Array],
    ['a fraction', [1, 1.5], Float64Array],
    ['a negative zero', [1, -0], Float64Array],
    ['a number past 32 bits', [1, 2147483648], Float64Array],
  ])('stores %s without loss', (_name, values, type) => {
    const data = collection(...values.map(value => feature(null, { value })))
    const table = ShapeTable.fromGeoJson(data)
    const column = columnOf(table, 'value')

    expect(column.kind === 'number' && column.values).toBeInstanceOf(type)
    expect(column.kind === 'number' && column.presence).toBeNull()
    expect(table.toGeoJson()).toStrictEqual(data)
  })
})

describe('ShapeTable column widths', () => {
  it('codes a column of nulls alone', () => {
    const data = collection(feature(null, { value: null }), feature(null, {}), feature(null, { value: null }))
    const table = ShapeTable.fromGeoJson(data)
    const column = columnOf(table, 'value')

    expect(column.kind === 'dictionary' && column.codes).toBeInstanceOf(Uint8Array)
    expect(table.toGeoJson()).toStrictEqual(data)
  })

  it.each([
    [254, Uint8Array],
    [255, Uint16Array],
    [65_534, Uint16Array],
    [65_535, Uint32Array],
  ])('codes a dictionary of %d values', (count, type) => {
    const data = collection(...Array.from({ length: count }, (_unused, i) => feature(null, { name: `n${i}` })))
    const table = ShapeTable.fromGeoJson(data)
    const column = columnOf(table, 'name')

    expect(column.kind === 'dictionary' && column.codes).toBeInstanceOf(type)
    expect(table.getProperty(count - 1, 'name')).toBe(`n${count - 1}`)
    expect(table.getProperty(0, 'name')).toBe('n0')
  })

  it('keeps no offsets that only count', () => {
    const points = arraysOf(ShapeTable.fromGeoJson(collection(feature(point(0, 0)), feature(point(1, 1)))))
    const polygons = arraysOf(ShapeTable.fromGeoJson(collection(feature({ type: 'Polygon', coordinates: [square] }))))

    expect([points.featureOffsets, points.partOffsets, points.ringOffsets]).toStrictEqual([null, null, null])
    expect([polygons.featureOffsets, polygons.partOffsets]).toStrictEqual([null, null])
    expect(polygons.ringOffsets).toStrictEqual(new Uint32Array([0, 4]))
  })
})

describe('ShapeTable transfer', () => {
  const data = collection(
    feature(
      {
        type: 'LineString',
        coordinates: [
          [0, 0, 1],
          [1, 1],
        ],
      },
      { name: 'a', size: 2 },
      'x',
    ),
    feature(null, null, 'y'),
  )

  it('reads the same after its buffers move, and counts their bytes', () => {
    const table = ShapeTable.fromGeoJson(data)
    const bytes = table.byteLength
    const buffers = table.transferables()
    const moved = transfer(table)

    expect(new Set(buffers).size).toBe(buffers.length)
    expect(moved.toGeoJson()).toStrictEqual(data)
    expect(moved.byteLength).toBe(bytes)
    expect(bytes).toBeGreaterThan(20)
  })

  it.each([
    ['length', (table: ShapeTable) => table.length],
    ['precision', (table: ShapeTable) => table.precision],
    ['byteLength', (table: ShapeTable) => table.byteLength],
    ['bounds', (table: ShapeTable) => table.bounds],
    ['getFeature', (table: ShapeTable) => table.getFeature(0)],
    ['getProperties', (table: ShapeTable) => table.getProperties(0)],
    ['getProperty', (table: ShapeTable) => table.getProperty(0, 'name')],
    ['toGeoJson', (table: ShapeTable) => table.toGeoJson()],
    ['toTransferable', (table: ShapeTable) => table.toTransferable()],
    ['transferables', (table: ShapeTable) => table.transferables()],
  ])('throws from %s once its buffers moved away, even when it is empty', (_name, read) => {
    for (const input of [data, collection()]) {
      const table = ShapeTable.fromGeoJson(input)

      transfer(table)

      expect(() => read(table)).toThrow(/fromTransferable/)
    }
  })

  it('rejects what is not a table of its version', () => {
    const other = { ...arraysOf(ShapeTable.fromGeoJson(data)), version: 0 }

    expect(() => ShapeTable.fromTransferable(shapeTableData(other))).toThrow(/version 1/)
  })
})
