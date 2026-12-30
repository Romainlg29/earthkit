import type { FeatureCollection, GeoJSON } from 'geojson'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ShapeTable } from '../src/vector/ShapeTable.js'
import { buildShapeTable, type ShapeTableBuildOptions } from '../src/vector/shapes/buildShapeTable.js'
import type { ShapeTableSource } from '../src/vector/shapes/parseShapeTable.js'
import { IDLE_WORKER_MILLISECONDS, SILENT_WORKER_MILLISECONDS } from '../src/vector/shapes/ShapeTableWorkerHost.js'
import { FakeShapeTableWorker } from './helpers/shapeTableWorkerFake.js'

const collection: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'a', properties: { name: 'Évry 🚲', height: 1.5, tags: [1, 2] }, geometry: { type: 'Point', coordinates: [2.35, 48.85, 30] } },
    {
      type: 'Feature',
      properties: null,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    },
    { type: 'Feature', properties: {}, geometry: null as never },
  ],
}

const inputs: Array<[string, GeoJSON]> = [
  ['a collection', collection],
  ['a feature', collection.features[0]!],
  [
    'a geometry',
    {
      type: 'LineString',
      coordinates: [
        [0.123456789, 1],
        [2, 3],
      ],
    },
  ],
  ['an empty collection', { type: 'FeatureCollection', features: [] }],
]

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)

const factory = (isLoading = true, isHeld = false) => {
  const workers: FakeShapeTableWorker[] = []
  const createWorker = (): Worker => {
    const worker = new FakeShapeTableWorker(isLoading)

    worker.isHeld = isHeld

    workers.push(worker)

    return worker as unknown as Worker
  }

  return { workers, createWorker }
}

const expectSameTable = (table: ShapeTable, data: GeoJSON, precision: 'centimeter' | 'full' = 'centimeter'): void => {
  expect(table).toBeInstanceOf(ShapeTable)
  expect(table.toTransferable()).toStrictEqual(ShapeTable.fromGeoJson(structuredClone(data), { precision }).toTransferable())
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('buildShapeTable', () => {
  it.each(inputs)('builds the table fromGeoJson builds from %s', async (_name, data) => {
    const { createWorker } = factory()
    const text = JSON.stringify(data)

    for (const precision of ['centimeter', 'full'] as const) {
      expectSameTable(await buildShapeTable(bytesOf(text), { createWorker, precision }), JSON.parse(text) as GeoJSON, precision)
    }
  })

  const text = JSON.stringify(collection)
  const sources: Array<[string, () => ShapeTableSource]> = [
    ['a string with a byte order mark', () => `\uFEFF${text}`],
    ['bytes with a byte order mark', () => bytesOf(`\uFEFF${text}`)],
    ['an ArrayBuffer', () => bytesOf(text).buffer as ArrayBuffer],
    ['a Blob', () => new Blob([text])],
    ['a view over part of a buffer', () => bytesOf(`xx${text}xx`).subarray(2, -2)],
  ]

  it.each(sources)('reads %s, in a worker and without one', async (_name, source) => {
    const { createWorker } = factory()

    expectSameTable(await buildShapeTable(source(), { createWorker }), JSON.parse(text) as GeoJSON)
    expectSameTable(await buildShapeTable(source(), { createWorker: null }), JSON.parse(text) as GeoJSON)
  })

  it('leaves the bytes with the caller, unless asked to transfer them', async () => {
    const { createWorker } = factory()
    const kept = bytesOf(text)
    const moved = bytesOf(text)
    const length = kept.byteLength

    await buildShapeTable(kept, { createWorker })
    await buildShapeTable(moved, { createWorker, transfer: true })
    expect([kept.byteLength, moved.byteLength]).toStrictEqual([length, 0])
  })

  it('copies shared memory before it is posted or decoded', async () => {
    const shared = (): Uint8Array => {
      const bytes = new Uint8Array(new SharedArrayBuffer(bytesOf(text).byteLength))

      bytes.set(bytesOf(text))

      return bytes
    }
    const decode = vi.spyOn(TextDecoder.prototype, 'decode')
    const { workers, createWorker } = factory()

    expectSameTable(await buildShapeTable(shared(), { createWorker, transfer: true }), JSON.parse(text) as GeoJSON)
    expectSameTable(await buildShapeTable(shared(), { createWorker: null }), JSON.parse(text) as GeoJSON)
    expect((workers[0]!.requests[0]!.source as Uint8Array).buffer).not.toBeInstanceOf(SharedArrayBuffer)
    expect(decode.mock.calls.map(([bytes]) => (bytes as Uint8Array).buffer instanceof SharedArrayBuffer)).toStrictEqual([false, false])
  })

  it('shares one worker between calls at once, and ends it once idle', async () => {
    vi.useFakeTimers()

    const { workers, createWorker } = factory()
    const builds = Promise.all(inputs.map(([, data]) => buildShapeTable(JSON.stringify(data), { createWorker })))

    await vi.advanceTimersByTimeAsync(10)

    const tables = await builds

    for (const [index, [, data]] of inputs.entries()) expectSameTable(tables[index]!, data)

    expect(workers.map(worker => worker.isTerminated)).toStrictEqual([false])
    await vi.advanceTimersByTimeAsync(IDLE_WORKER_MILLISECONDS)
    expect(workers.map(worker => worker.isTerminated)).toStrictEqual([true])

    const again = buildShapeTable(text, { createWorker })

    await vi.advanceTimersByTimeAsync(10)
    await again
    expect(workers).toHaveLength(2)
  })
})

describe('buildShapeTable, errors and aborts', () => {
  const text = JSON.stringify(collection)

  it.each([
    ['{', /not JSON/],
    ['{"a":1}', /not GeoJSON/],
    ['{"type":"Feature","id":7,"geometry":{"type":"GeometryCollection","geometries":[]}}', /feature 0 \(id 7\) is a GeometryCollection/],
  ])('keeps the error of %s', async (source, message) => {
    const { createWorker } = factory()

    await expect(buildShapeTable(source, { createWorker })).rejects.toThrow(message)
    await expect(buildShapeTable(source, { createWorker: null })).rejects.toThrow(message)
  })

  it.each([
    ['before the worker loads', true],
    ['before the call', false],
  ])('aborts %s', async (_name, isLate) => {
    const { workers, createWorker } = factory()
    const controller = new AbortController()

    if (!isLate) controller.abort()

    const build = buildShapeTable(text, { createWorker, signal: controller.signal })

    controller.abort()
    await expect(build).rejects.toMatchObject({ name: 'AbortError' })
    expect(workers.map(worker => worker.isTerminated)).toStrictEqual(isLate ? [true] : [])
  })

  it('aborts one of two builds while the worker has them, and keeps the other', async () => {
    const { workers, createWorker } = factory(true, true)
    const controller = new AbortController()
    const options: ShapeTableBuildOptions = { createWorker, signal: controller.signal }
    const aborted = buildShapeTable(text, options)
    const kept = buildShapeTable(text, { createWorker })

    await vi.waitFor(() => expect(workers[0]!.requests).toHaveLength(2))
    controller.abort(new Error('left the page'))
    await expect(aborted).rejects.toThrow('left the page')
    workers[0]!.release()
    expectSameTable(await kept, collection)
    expect(workers[0]!.isTerminated).toBe(false)
  })

  it('aborts on the main thread too', async () => {
    const controller = new AbortController()
    const build = buildShapeTable(text, { createWorker: null, signal: controller.signal })

    controller.abort()
    await expect(build).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('buildShapeTable, what it refuses', () => {
  const text = JSON.stringify(collection)

  it.each([
    ['parsed GeoJSON', collection],
    ['undefined', undefined],
    ['a bare SharedArrayBuffer', new SharedArrayBuffer(8)],
  ])('rejects %s, without holding up a build started with it', async (_name, source) => {
    const { createWorker } = factory()
    const bad = buildShapeTable(source as never, { createWorker })
    const good = buildShapeTable(text, { createWorker })

    await expect(bad).rejects.toThrow(/use ShapeTable\.fromGeoJson/)
    expectSameTable(await good, collection)
    await expect(buildShapeTable(source as never, { createWorker: null })).rejects.toThrow(/use ShapeTable\.fromGeoJson/)
  })

  it('says text past the longest string cannot be read', async () => {
    class HugeBlob extends Blob {
      override get size(): number {
        return 600 * 1024 * 1024
      }

      // Chromium's decoders give an empty string past the limit
      override text(): Promise<string> {
        return Promise.resolve('')
      }
    }

    await expect(buildShapeTable(new HugeBlob(), { createWorker: null })).rejects.toThrow(/512 MB.*split the file/)
  })

  it('rejects a table of another version', async () => {
    const { workers, createWorker } = factory(true, true)
    const build = buildShapeTable(text, { createWorker })
    const table = { ...ShapeTable.fromGeoJson(structuredClone(collection)).toTransferable(), version: -1 }

    await vi.waitFor(() => expect(workers[0]!.requests).toHaveLength(1))
    workers[0]!.onmessage!({ data: { id: workers[0]!.requests[0]!.id, table, error: undefined } })
    await expect(build).rejects.toThrow(/version/)
  })
})

describe('buildShapeTable, when its worker fails', () => {
  const text = JSON.stringify(collection)

  it('builds on the main thread when the worker does not start, or does not load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const throwing = (): Worker => {
      throw new Error('no workers here')
    }

    expectSameTable(await buildShapeTable(text, { createWorker: throwing }), collection)

    const { workers, createWorker } = factory(false)
    const bytes = bytesOf(text)
    const build = buildShapeTable(bytes, { createWorker, transfer: true })

    workers[0]!.onerror!({ message: 'blocked by the policy' })
    expectSameTable(await build, collection)
    expectSameTable(await buildShapeTable(text, { createWorker }), collection)
    expect(workers).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('rejects what waits when a loaded worker fails, and starts a new one for the next build', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { workers, createWorker } = factory(true, true)
    const moved = buildShapeTable(bytesOf(text), { createWorker, transfer: true })
    const kept = buildShapeTable(bytesOf(text), { createWorker })
    const rejected = Promise.all([moved, kept].map(build => expect(build).rejects.toThrow(/out of memory\), most likely.*split the file or use vector tiles/)))

    await vi.waitFor(() => expect(workers[0]!.requests).toHaveLength(2))
    workers[0]!.onerror!({ message: 'out of memory' })
    await rejected

    const again = buildShapeTable(text, { createWorker })

    await vi.waitFor(() => expect(workers[1]!.requests).toHaveLength(1))
    workers[1]!.release()
    expectSameTable(await again, collection)
    expect([workers[0]!.onmessage, workers[0]!.onerror, workers[0]!.onmessageerror]).toStrictEqual([null, null, null])
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once about a worker that never answers, and keeps waiting', async () => {
    vi.useFakeTimers()

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { workers, createWorker } = factory(false)
    const controller = new AbortController()
    const build = buildShapeTable(text, { createWorker, signal: controller.signal })

    await vi.advanceTimersByTimeAsync(SILENT_WORKER_MILLISECONDS * 3)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('createWorker'))
    expect(workers[0]!.isTerminated).toBe(false)
    controller.abort()
    await expect(build).rejects.toMatchObject({ name: 'AbortError' })
  })
})
