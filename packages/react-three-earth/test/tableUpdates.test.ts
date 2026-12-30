import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { GeoJsonSource } from '../src/vector/GeoJsonSource.js'
import { restoreTransferredFeatures, splitLargeCollections, FEATURES_PER_PIECE } from '../src/vector/featureTransfer.js'
import { MapStyle } from '../src/vector/MapStyle.js'
import { EditedTable } from '../src/vector/shapes/editedTable.js'
import { foldTable } from '../src/vector/shapes/foldTable.js'
import { editedTableOf, toPostedData } from '../src/vector/shapes/sourceData.js'
import { shapeTableData } from '../src/vector/shapes/types.js'
import { ShapeTable } from '../src/vector/ShapeTable.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { microtask } from './helpers/styleFixtures.js'
import { applyGeoJsonDiff, type GeoJsonFeatureId, type GeoJsonSourceDiff } from '../src/vector/worker/geoJsonData.js'
import { GeoJsonTileSource, type GeoJsonDataChange, type GeoJsonSourceSpecification } from '../src/vector/worker/geoJsonSource.js'

const context = { fetch: () => Promise.reject(new Error('no network')), baseUrl: 'https://maps.test/' } as never

const create = (data: unknown, options: Partial<GeoJsonSourceSpecification> = {}): Promise<GeoJsonTileSource> =>
  GeoJsonTileSource.create('s', { type: 'geojson', data: data as never, ...options }, context)

let seed = 0
const random = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const pick = <Value>(values: readonly Value[]): Value => values[Math.floor(random() * values.length)]!

const position = (): Position => [Math.round((random() * 340 - 170) * 1e5) / 1e5, Math.round((random() * 140 - 70) * 1e5) / 1e5]

const geometry = (): Geometry => {
  const [longitude, latitude] = position() as [number, number]

  return pick<() => Geometry>([
    () => ({ type: 'Point', coordinates: [longitude, latitude] }),
    () => ({
      type: 'MultiPoint',
      coordinates: [
        [longitude, latitude],
        [longitude + 1, latitude],
      ],
    }),
    () => ({ type: 'LineString', coordinates: [[longitude, latitude], position(), position()] }),
    () => ({
      type: 'Polygon',
      coordinates: [
        [
          [longitude, latitude],
          [longitude + 7, latitude],
          [longitude + 7, latitude + 5],
          [longitude, latitude],
        ],
      ],
    }),
  ])()
}

const properties = (): Record<string, unknown> => ({
  kind: pick(['a', 'b', 'c']),
  size: Math.floor(random() * 50),
  ...(random() < 0.3 ? { note: pick([null, 'x', true, [1, 2], { deep: 1 }, 1.5]) } : {}),
})

/** Numbers and strings, `7` and `"7"` being two ids. */
const idOf = (number: number): GeoJsonFeatureId => (number % 3 === 0 ? `${number - 1}` : number)

const feature = (id: GeoJsonFeatureId, promoteId?: string): Feature =>
  promoteId === undefined
    ? { type: 'Feature', id, properties: properties(), geometry: geometry() }
    : { type: 'Feature', properties: { ...properties(), [promoteId]: id }, geometry: geometry() }

const read = async (source: GeoJsonTileSource, z: number, x: number, y: number) => {
  const layer = (await source.loadTile(x, y, z))?.layers['_geojsonTileLayer']

  return Array.from({ length: layer?.length ?? 0 }, (_unused, index) => {
    const found = layer!.feature(index)

    return { id: found.id, type: found.type, properties: found.properties, rings: found.loadGeometry() }
  })
}

const tiles = async (source: GeoJsonTileSource): Promise<unknown[]> => {
  const all: unknown[] = []

  for (let z = 0; z <= 2; z++) {
    for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) all.push(await read(source, z, x, y))
  }

  return all
}

/** The table measures lines with its own sums, so their metrics agree only to rounding (tableLines.test.ts). */
const expectSameTiles = (cut: unknown[], expected: unknown[], message: string): void => {
  const ours: number[] = []
  const theirs: number[] = []
  const without = (value: unknown, found: number[]): unknown =>
    JSON.parse(JSON.stringify(value, (key, one: unknown) => (key.startsWith('mapbox_clip') ? void found.push(one as number) : one)))

  expect(without(cut, ours), message).toStrictEqual(without(expected, theirs))
  expect(ours.length, message).toBe(theirs.length)
  expect(
    ours.every((value, index) => Math.abs(value - theirs[index]!) <= 1e-6 * Math.max(1, Math.abs(value))),
    message,
  ).toBe(true)
}

const sorted = ({ rectangles, marginTiles }: GeoJsonDataChange): unknown => ({
  rectangles: rectangles?.map(rectangle => JSON.stringify(rectangle)).toSorted() ?? null,
  marginTiles,
})

const START = 400

const randomDiff = (live: GeoJsonFeatureId[], next: () => number, promoteId: string | undefined, step: number): GeoJsonSourceDiff => {
  if (step === 23) return { removeAll: true, add: Array.from({ length: 30 }, () => feature(idOf(next()), promoteId)) }

  // A large batch now and then, past the share at which everything is folded
  const idAt = (one: Feature): unknown => (promoteId === undefined ? one.id : one.properties![promoteId])
  const many = step % 9 === 4 ? 180 : 1 + Math.floor(random() * 4)
  const some = (): GeoJsonFeatureId[] => (live.length === 0 ? [] : Array.from({ length: many }, () => pick(live)))
  const remove = random() < 0.4 ? some().slice(0, 20) : []
  const add = random() < 0.5 ? [...remove.slice(0, 1), ...some().slice(0, 2), idOf(next()), idOf(next())].map(id => feature(id, promoteId)) : []
  const present = [...new Set([...live.filter(id => !remove.includes(id)), ...add.map(one => idAt(one) as GeoJsonFeatureId)])]
  const update = Array.from({ length: present.length === 0 ? 0 : many }, () => ({
    id: pick(present) as GeoJsonFeatureId,
    ...(random() < 0.5 ? { newGeometry: geometry() } : {}),
    ...(random() < 0.2 ? { removeAllProperties: true, addOrUpdateProperties: [{ key: promoteId ?? 'kind', value: 'b' }] } : {}),
    ...(random() < 0.3 ? { removeProperties: ['size'] } : {}),
    ...(random() < 0.6 ? { addOrUpdateProperties: [{ key: 'kind', value: pick(['a', 'd']) }] } : {}),
  }))

  // Removing every property would take a promoted id with it
  return { remove, add, update: promoteId === undefined ? update : update.map(({ removeAllProperties: _all, addOrUpdateProperties: _set, ...rest }) => rest) }
}

const sequence = async (start: number, options: Partial<GeoJsonSourceSpecification>, steps: number): Promise<number> => {
  seed = start
  const promoteId = options.promoteId as string | undefined
  let count = 0
  const next = (): number => ++count
  const data: FeatureCollection = { type: 'FeatureCollection', features: Array.from({ length: START }, () => feature(idOf(next()), promoteId)) }
  const objects = await create(data, options)
  const table = await create(ShapeTable.fromGeoJson(data, { precision: 'full' }), options)
  let features = data.features
  let folds = 0

  for (let step = 0; step < steps; step++) {
    const live = features.map(one => (promoteId === undefined ? one.id! : one.properties![promoteId]) as GeoJsonFeatureId)
    const diff = randomDiff(live, next, promoteId, step)

    features = applyGeoJsonDiff(features, diff, promoteId, 's').features
    expect(sorted(await table.updateData(diff)), `step ${step}`).toStrictEqual(sorted(await objects.updateData(diff)))
    folds += table.wholeTable === null ? 0 : 1

    if (step % 3 === 0 || step > steps - 4) expectSameTiles(await tiles(table), await tiles(objects), `step ${step}`)

    if (step % 7 === 5) {
      const hidden = [pick(live), pick(live), pick(live)]

      expect(sorted(await table.setHiddenFeatures(hidden))).toStrictEqual(sorted(await objects.setHiddenFeatures(hidden)))
      expectSameTiles(await tiles(table), await tiles(objects), `hidden at step ${step}`)
    }
  }

  return folds
}

const variants = [
  ['defaults', {}],
  ['generated ids and a filter', { generateId: true, filter: ['!=', ['get', 'kind'], 'c'] }],
  ['a promoted id', { promoteId: 'code' }],
  ['line metrics', { lineMetrics: true }],
  ['clusters', { cluster: true, clusterProperties: { total: ['+', ['get', 'size']] } }],
  ['clusters with generated ids', { cluster: true, generateId: true }],
] as const

describe('updateData on a ShapeTable against updateData on GeoJSON', () => {
  it.each(variants)(
    'draws and redraws the same over random changes with %s',
    async (_name, options) => {
      for (const start of [11, 2931]) expect(await sequence(start, options as never, 30)).toBeGreaterThan(0)
    },
    60000,
  )
})

const square = (id: GeoJsonFeatureId | undefined, west: number): Feature => ({
  type: 'Feature',
  ...(id === undefined ? {} : { id }),
  properties: { size: west },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [west, 0],
        [west + 5, 0],
        [west + 5, 5],
        [west, 0],
      ],
    ],
  },
})

const collection = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features })

const asTable = (data: FeatureCollection): ShapeTable => ShapeTable.fromGeoJson(data, { precision: 'full' })

describe('updateData on a ShapeTable', () => {
  it.each([
    ['an unknown id to update', { remove: [1], update: [{ id: 9 }] }, /no feature with id 9/],
    ['an update of an id it removes', { remove: [1], update: [{ id: 1 }] }, /no feature with id 1/],
    ['a feature without an id', { remove: [1], add: [square(undefined, 0)] }, /without an id/],
  ])('keeps the data it has over %s', async (_name, diff, message) => {
    const source = await create(asTable(collection(square(1, 10), square(2, 20))))

    await source.updateData({ update: [{ id: 2, addOrUpdateProperties: [{ key: 'size', value: 3 }] }] })
    const before = await tiles(source)

    await expect(source.updateData(diff as GeoJsonSourceDiff)).rejects.toThrow(message)
    expect(await tiles(source)).toStrictEqual(before)
  })

  it('needs an id on every row, unless all rows go', async () => {
    const source = await create(asTable(collection(square(undefined, 10))))

    await expect(source.updateData({ add: [square(1, 0)] })).rejects.toThrow(/without an id/)
    await source.updateData({ removeAll: true, add: [square(1, 0)] })
    expect(await read(source, 0, 0, 0)).toMatchObject([{ id: 1 }])
  })

  it('treats rows sharing an id as GeoJSON data does', async () => {
    const data = collection(square(1, 10), square(2, 20), square(1, 30))
    const objects = await create(data)
    const table = await create(asTable(data))

    for (const diff of [{ update: [{ id: 2 }] }, { update: [{ id: 1, addOrUpdateProperties: [{ key: 'a', value: 1 }] }] }, { remove: [1] }]) {
      expect(sorted(await table.updateData(diff))).toStrictEqual(sorted(await objects.updateData(diff)))
      expect(await tiles(table)).toStrictEqual(await tiles(objects))
    }
  })

  it('keeps a change a table cannot hold, as GeoJSON from the next fold', async () => {
    const data = collection(square(1, 10))
    const source = await create(asTable(data), { cluster: true })
    const collected: Geometry = { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }] }

    await source.updateData({ add: [{ type: 'Feature', id: 2, properties: {}, geometry: collected }] })
    await source.updateData({ add: [{ type: 'Feature', id: 3, properties: {}, geometry: { type: 'Point', coordinates: [1, 1] } }] })
    expect(await read(source, 0, 0, 0)).toMatchObject([{ id: 3 }])
    expect(source.wholeTable).toBeNull()
  })

  it('reads on the main thread as the same changes to GeoJSON, and reaches a new worker as such', () => {
    const data = collection(square(1, 10), square(2, 20), square(3, 30))
    const source = new GeoJsonSource({ id: 's', data: asTable(data) })
    const diffs: GeoJsonSourceDiff[] = [{ remove: [1] }, { add: [square(1, 40), square(4, 50)] }, { update: [{ id: 2, newGeometry: square(2, -20).geometry }] }]
    let features = data.features

    for (const diff of diffs) {
      source.updateData(diff)
      features = applyGeoJsonDiff(features, diff, undefined, 's').features
    }

    expect(source.data).toStrictEqual(collection(...features))
    expect(source.data).toBe(source.data)
    expect(source.toSpecification().data).toBe(source.data)
  })

  it('posts its changes to another thread', async () => {
    const source = new GeoJsonSource({ id: 's', data: asTable(collection(square(1, 10), square(2, 20))) })

    source.updateData({ remove: [1], add: [square(5, 0)] })

    const worker = await create(structuredClone(toPostedData(editedOf(source))))
    const expected = await create(source.data)

    expect(await tiles(worker)).toStrictEqual(await tiles(expected))
    expect(worker.wholeTable).not.toBeNull()
  })
})

const documentStyle = (data: unknown): never =>
  ({
    version: 8,
    sources: { shapes: { type: 'geojson', data } },
    layers: [{ id: 'areas', type: 'fill', source: 'shapes', paint: { 'fill-color': '#f00' } }],
  }) as never

describe('updateData on a ShapeTable in a style', () => {
  it('draws in the style worker as the changes to GeoJSON, before and after a fold', async () => {
    const data = collection(...Array.from({ length: 300 }, (_unused, i) => square(i, (i % 30) * 6 - 90)))
    const options = { baseUrl: 'https://maps.test/', requestHeaders: {}, localFontFamily: 'sans-serif' }
    const hooks = { fetch: () => Promise.reject(new Error('no network')) }
    const objects = await MapStyleProcessor.create({ ...options, style: documentStyle(data) }, hooks)
    const table = await MapStyleProcessor.create({ ...options, style: documentStyle(toPostedData(asTable(data))) }, hooks)
    const many = Array.from({ length: 280 }, (_unused, i) => ({ id: i, newGeometry: square(i, -150).geometry }))
    const address = { sourceId: 'shapes', x: 0, y: 0, z: 0, zoom: 0 }

    for (const diff of [{ remove: [3] }, { update: [{ id: 5, newGeometry: square(5, 120).geometry }] }, { update: many.slice(4) }, { add: [square(3, 0)] }]) {
      const command = [{ command: 'updateGeoJSONSourceData', args: ['shapes', diff] }] as never

      expect((await table.applyCommands(command)).errors).toStrictEqual([])
      expect((await objects.applyCommands(command)).errors).toStrictEqual([])
      expect((await table.processTile(address)).shapes!.indices).toStrictEqual((await objects.processTile(address)).shapes!.indices)
      expect((await table.processTile(address)).shapes!.positions).toStrictEqual((await objects.processTile(address)).shapes!.positions)
    }
  })

  it('reads in getStyle() as the changed GeoJSON, which setStyle then leaves as it is', async () => {
    const style = new MapStyle({ style: documentStyle(asTable(collection(square(1, 10), square(2, 20)))), baseUrl: 'https://maps.test/' })

    await style.load()
    style.updateGeoJsonSourceData('shapes', { remove: [1] })
    const read = style.getStyle()!

    expect((read.sources['shapes'] as unknown as { data: unknown }).data).toStrictEqual(collection(square(2, 20)))
    const changes: string[] = []

    await microtask()
    style.subscribe(batch => changes.push(...batch.flatMap(({ change }) => (change.type === 'command' ? [change.command.command] : []))))
    await style.setStyle(read as never)
    await microtask()
    expect(changes).toStrictEqual([])
  })
})

const editedOf = (source: GeoJsonSource): unknown => (source as unknown as { options: { data: unknown } }).options.data

const pointAt = (i: number): Geometry => ({ type: 'Point', coordinates: [(i % 300) - 150, Math.floor(i / 300) - 20] })

describe('copies of an edited table', () => {
  const repeated = collection(square(1, 10), square(2, 20), square(1, 30))

  it('keep a removed id gone when rows share it, in getStyle(), source.data and a posted copy', async () => {
    const source = new GeoJsonSource({ id: 'shapes', data: asTable(repeated) })

    source.updateData({ remove: [1] })

    const posted = editedTableOf(structuredClone(toPostedData(editedOf(source))))!

    expect(posted.toGeoJson()).toStrictEqual(collection(square(2, 20)))
    expect(source.data).toStrictEqual(collection(square(2, 20)))

    const style = new MapStyle({ style: documentStyle(asTable(repeated)), baseUrl: 'https://maps.test/' })

    await style.load()
    style.updateGeoJsonSourceData('shapes', { remove: [1] })
    expect((style.getStyle()!.sources['shapes'] as unknown as { data: unknown }).data).toStrictEqual(collection(square(2, 20)))
  })

  it('ignores removing no id, as GeoJSON does', async () => {
    const source = await create(asTable(collection(square(1, 10))))

    await source.updateData({ remove: [undefined as never] })
    expect(await read(source, 0, 0, 0)).toMatchObject([{ id: 1 }])
  })

  it('send many changed features to a worker in pieces', () => {
    const count = FEATURES_PER_PIECE + 10
    const points = Array.from({ length: count }, (_unused, i): Feature => ({ type: 'Feature', id: i, properties: {}, geometry: pointAt(i) }))
    const edited = new EditedTable(asTable(collection(...points.slice(0, 10))), undefined)

    edited.apply({ add: points.slice(5) }, 'shapes')

    const { value, transfers } = splitLargeCollections(
      { data: edited as unknown },
      ({ data }, map) => ({ data: map(data) as unknown }),
      () => 7,
    )
    const received = new Map(transfers.map(({ transfer, features }) => [transfer, [features.slice(0, 100), features.slice(100)]]))

    expect(transfers.map(({ features }) => features.length)).toStrictEqual([count - 5])

    const restored = editedTableOf(restoreTransferredFeatures(structuredClone(value.data), received))!

    expect(restored.toGeoJson()).toStrictEqual(edited.toGeoJson())
  })

  it('leave the style worker one table after a fold, mid-batch and at a load', async () => {
    const data = collection(...Array.from({ length: 300 }, (_unused, i) => square(i, (i % 30) * 6 - 90)))
    const many = Array.from({ length: 280 }, (_unused, i) => ({ id: i, newGeometry: square(i, -150).geometry }))
    const style = documentStyle(toPostedData(asTable(data))) as { sources: { shapes: { data: unknown } } }
    const processor = await MapStyleProcessor.create(
      { style: style as never, baseUrl: 'https://maps.test/', requestHeaders: {}, localFontFamily: 'sans-serif' },
      { fetch: () => Promise.reject(new Error('no network')) },
    )
    const held = (): unknown => (processor as unknown as { style: { document: { sources: { shapes: { data: unknown } } } } }).style.document.sources.shapes.data
    const update = (diff: GeoJsonSourceDiff) => ({ command: 'updateGeoJSONSourceData', args: ['shapes', diff] })

    await processor.applyCommands([update({ update: many }), update({ remove: [299] })] as never)

    const edits = held() as EditedTable

    expect(edits.toPosted()).toMatchObject({ removed: [299], features: [] })

    const loaded = new EditedTable(asTable(data), undefined)

    loaded.apply({ remove: [0] }, 'shapes')
    await processor.applyCommands([{ command: 'setGeoJSONSourceData', args: ['shapes', loaded] }] as never)
    await processor.applyCommands([{ command: 'setSource', args: ['shapes', { type: 'geojson', data: loaded }] }] as never)
    expect(held()).toBeInstanceOf(ShapeTable)
  })
})

describe('folding a large text column', () => {
  const named = (id: number, name: string): Feature => ({ type: 'Feature', id, properties: { name }, geometry: pointAt(id) })
  const namesOf = (table: ShapeTable): number => {
    const column = shapeTableData(table.toTransferable()).properties.find(({ name }) => name === 'name')!

    return (column as { entryEnds: Uint32Array }).entryEnds.length
  }

  it('keeps each value still used once, over folds', () => {
    const rows = Array.from({ length: 4200 }, (_unused, i) => named(i, `plot ${i} é`))
    let table = asTable(collection(...rows))
    let features = rows

    for (const fold of [1, 2]) {
      const diff: GeoJsonSourceDiff = {
        remove: [fold],
        update: [{ id: 10 + fold, addOrUpdateProperties: [{ key: 'name', value: 'plot 4000 é' }] }],
        add: [named(5000 + fold, `new ${fold}`), named(6000 + fold, 'plot 0 é')],
      }
      const edited = new EditedTable(table, undefined)

      edited.apply(diff, 'shapes')
      features = applyGeoJsonDiff(features, diff, undefined, 'shapes').features
      table = foldTable(edited)
      expect(table.toGeoJson()).toStrictEqual(collection(...features))
      expect(namesOf(table)).toBe(new Set(features.map(feature => feature.properties!['name'] as string)).size)
    }
  })
})
