import { setImmediate } from 'node:timers/promises'
import type { FeatureCollection } from 'geojson'
import { expect, it, vi } from 'vitest'

import { readGeoJson, writeGeoJson } from '../src/geojson.js'
import { createBatchSender, type SplitReply } from '../src/batchSender.js'
import { ITEM_FIELDS } from '../src/splitRecords.js'

const point = { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [14, 50] }, properties: {} }
const many = (): FeatureCollection => ({ type: 'FeatureCollection', features: Array.from({ length: 4000 }, (_value, id) => ({ ...point, id })) })

// Exercise both ends of the wire with real transfers, including the acknowledgement in the other direction.
class ReaderWorker {
  onmessage: ((event: MessageEvent<SplitReply>) => void) | null = null
  onmessageerror: (() => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly terminate = vi.fn()
  batches = 0
  afterReply?: (reply: SplitReply) => void
  readonly createWorker = () => this as unknown as Worker
  readonly postMessage = createBatchSender((reply, transfer) => {
    const data = structuredClone(reply, { transfer })

    if (data.batch !== undefined) this.batches++

    queueMicrotask(() => {
      this.onmessage?.({ data } as MessageEvent<SplitReply>)
      this.afterReply?.(data)
    })
  })
}

it('avoids worker startup through 2 KiB unless a factory was requested', async () => {
  const started = vi.fn()

  class DefaultWorker extends ReaderWorker {
    constructor() {
      super()
      started()
    }
  }

  vi.stubGlobal('Worker', DefaultWorker)

  try {
    const text = JSON.stringify(point).padEnd(2048)
    const tiny = new Blob([text])
    const larger = new Blob([text, ' '])
    const custom = new ReaderWorker()

    expect((await readGeoJson(tiny)).data.features).toEqual([point])
    expect(started).not.toHaveBeenCalled()
    await readGeoJson(tiny, { createWorker: custom.createWorker })
    expect(custom.terminate).toHaveBeenCalledTimes(1)
    await readGeoJson(larger, { createWorker: null })
    expect(started).not.toHaveBeenCalled()
    expect((await readGeoJson(larger)).data.features).toEqual([point])
    expect(started).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('assembles pieces in order, then detaches the worker and abort listener', async () => {
  const worker = new ReaderWorker()
  const controller = new AbortController()
  const input = many()
  const result = await readGeoJson(new Blob([JSON.stringify(input)]), { createWorker: worker.createWorker, signal: controller.signal })

  expect(worker.batches).toBeGreaterThan(1)
  expect(result.data).toEqual(input)
  expect(worker.onmessage).toBeNull()
  controller.abort()
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('sends the first features before EOF and never leaves more than four batches unread', async () => {
  const finished = Promise.withResolvers<void>()
  const input = new TextEncoder().encode(JSON.stringify({ ...many(), features: Array.from({ length: 12 }, () => many().features).flat() }))
  const file = new Blob()
  let release: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
  let batches = 0
  let isReading = false

  vi.spyOn(file, 'stream').mockReturnValue(
    new ReadableStream({
      start(controller) {
        controller.enqueue(input.subarray(0, -1))
        release = controller
      },
    }),
  )
  const receive = createBatchSender(({ batch, error }) => {
    if (error !== undefined) finished.reject(new Error(error))
    else if (batch === undefined) finished.resolve()
    else {
      batches++
      if (isReading) queueMicrotask(() => receive(null))
    }
  })

  receive(file)
  for (let turn = 0; turn < 20; turn++) await setImmediate()

  expect(batches).toBe(4)
  isReading = true
  for (let unread = 0; unread < 4; unread++) receive(null)

  release!.enqueue(input.subarray(-1))
  release!.close()
  await finished.promise
  expect(batches).toBeGreaterThan(20)
})

it('carries a single large record with long strings, special keys and collection metadata', async () => {
  const text = `${'x'.repeat(8191)}🌍${'Č'.repeat(50_000)}`
  const properties = { ['__proto__']: { label: 'own data' }, [text]: text, '': 'empty', nested: [[], {}, null] }
  const coordinates = Array.from({ length: 12_000 }, (_value, index) => [14, index / 1000, 40])
  const input = {
    type: 'FeatureCollection' as const,
    description: text,
    features: [{ type: 'Feature' as const, properties, geometry: { type: 'LineString' as const, coordinates } }],
  }
  const worker = new ReaderWorker()
  const result = await readGeoJson(await writeGeoJson(input), { createWorker: worker.createWorker })

  expect(result.data).toEqual(input)
  expect(Object.hasOwn(result.data.features[0]!.properties!, '__proto__')).toBe(true)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('terminates on a parse error from the worker', async () => {
  const worker = new ReaderWorker()

  await expect(readGeoJson(new Blob(['\n{']), { createWorker: worker.createWorker })).rejects.toThrow(/line 2/)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('reports a worker startup failure with both recovery options', async () => {
  const createWorker = (): Worker => {
    throw new Error('module unavailable')
  }

  await expect(readGeoJson(new Blob(), { createWorker })).rejects.toThrow(/module unavailable.*createWorker.*null/)
})

it.each(['onerror', 'onmessageerror'] as const)('terminates on worker %s', async event => {
  const worker = new ReaderWorker()
  const pending = readGeoJson(new Blob(['{}']), { createWorker: worker.createWorker })

  worker[event]?.({ message: 'load failed', preventDefault: vi.fn() } as unknown as ErrorEvent)
  await expect(pending).rejects.toThrow(/createWorker/)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('terminates when posting the Blob fails synchronously', async () => {
  const worker = new ReaderWorker()

  vi.spyOn(worker, 'postMessage').mockImplementation(() => {
    throw new Error('clone failed')
  })
  await expect(readGeoJson(new Blob(), { createWorker: worker.createWorker })).rejects.toThrow('clone failed')
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('terminates an active read and respects an already aborted signal without starting a worker', async () => {
  const controller = new AbortController()
  const worker = new ReaderWorker()
  const options = { createWorker: vi.fn(worker.createWorker), signal: controller.signal }
  const pending = readGeoJson(new Blob([JSON.stringify(point)]), options)

  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await expect(readGeoJson(new Blob(), options)).rejects.toMatchObject({ name: 'AbortError' })
  await expect(writeGeoJson(many(), options)).rejects.toMatchObject({ name: 'AbortError' })
  expect(options.createWorker).toHaveBeenCalledTimes(1)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it.each(['abort', 'error'])('cancels the page stream and releases the reader on %s', async reason => {
  const controller = new AbortController()
  const cancel = vi.fn()
  const file = new Blob()
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(target) {
      if (reason === 'error') target.enqueue(new TextEncoder().encode('not a record'))
    },
    cancel,
  })

  vi.spyOn(file, 'stream').mockReturnValue(stream)
  const pending = readGeoJson(file, { createWorker: null, signal: controller.signal })

  if (reason === 'abort') controller.abort()

  await expect(pending).rejects.toThrow()
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(stream.locked).toBe(false)
})

it.each(['features', 'string'])('yields to cancellation during a long write of %s', async kind => {
  const controller = new AbortController()
  let elapsed = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (elapsed += 5))

  try {
    const data: FeatureCollection =
      kind === 'features' ? many() : { type: 'FeatureCollection', features: [{ ...point, properties: { note: 'x'.repeat(96_000) } }] }
    const pending = writeGeoJson(data, { signal: controller.signal })

    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    clock.mockRestore()
  }
})

const chunks = (...parts: (string | number[])[]) => {
  const values = parts.map(part => (typeof part === 'string' ? new TextEncoder().encode(part) : new Uint8Array(part)))
  const file = new Blob(values)

  vi.spyOn(file, 'stream').mockImplementation(
    () =>
      new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          for (const value of values) controller.enqueue(value)

          controller.close()
        },
      }),
  )

  return file
}

it.each(['page', 'worker'])('reports the physical line of malformed UTF-8 on the %s', async mode => {
  const options = { createWorker: mode === 'page' ? null : () => new ReaderWorker().createWorker() }
  const prefix = `${JSON.stringify(point)}\r\n\r\n`
  const bytes = [...new TextEncoder().encode(prefix)]

  await expect(readGeoJson(chunks([...bytes, 0xff, 10, 10]), options)).rejects.toThrow(/line 3.*UTF-8/)
  await expect(readGeoJson(chunks(prefix, [0xe2], [0x82], [10, 10]), options)).rejects.toThrow(/line 3.*UTF-8/)
  await expect(readGeoJson(chunks(prefix, [0xf0, 0x9f]), options)).rejects.toThrow(/line 3.*UTF-8/)

  const start = '{"type":"Feature","properties":{"name":"'
  const end = [...new TextEncoder().encode('"}}\r\n\r\n')]

  await expect(readGeoJson(chunks(start, [0xf0], [0x9f], [0x8c], [0x8d, ...end, 0xff]), options)).rejects.toThrow(/line 3.*UTF-8/)
})

it('handles feature separators and a closing bracket each in their own chunk', async () => {
  const row = JSON.stringify(point)
  const file = chunks('{"type":"FeatureCollection","features":[', row, ',', row, ']', '}')
  const result = await readGeoJson(file, { createWorker: new ReaderWorker().createWorker })

  expect(result.data.features).toEqual([point, point])
})

it('cuts batches between features, so each parses alone', async () => {
  const worker = new ReaderWorker()
  let features = 0

  worker.afterReply = ({ batch }) => {
    if (batch !== undefined) features += batch.items.length / ITEM_FIELDS
  }

  const input = { type: 'FeatureCollection', features: [...many().features, ...many().features] }
  const result = await readGeoJson(chunks(' '.repeat(16_384) + JSON.stringify(input)), { createWorker: worker.createWorker })

  expect(result.data).toEqual(input)
  expect(worker.batches).toBeGreaterThan(2)
  // The collection itself is the last item
  expect(features).toBe(8001)
})

it.each(['name', 'link'])('keeps a large unsupported CRS %s out of the error', async type => {
  const label = `EPSG:3857-${'ö'.repeat(90_000)}`
  const crs = { type, properties: type === 'name' ? { name: label } : { href: label } }
  const pending = readGeoJson(chunks(JSON.stringify({ ...point, crs })), { createWorker: new ReaderWorker().createWorker })

  await expect(pending).rejects.toThrow(/EPSG:3857.*Reproject.*4326/)
  expect(((await pending.catch((error: unknown) => error)) as Error).message.length).toBeLessThan(640)
})

it('stops after the first batch with a custom abort reason', async () => {
  const controller = new AbortController()
  const reason = new Error('Opened a different file')
  const worker = new ReaderWorker()

  worker.afterReply = () => controller.abort(reason)
  await expect(readGeoJson(new Blob([JSON.stringify(many())]), { createWorker: worker.createWorker, signal: controller.signal })).rejects.toBe(reason)
  await setImmediate()
  expect(worker.onmessage).toBeNull()
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('says that a worker did not load when its error has no message', async () => {
  const worker = new ReaderWorker()
  const pending = readGeoJson(new Blob(['{}']), { createWorker: worker.createWorker })

  worker.onerror?.({ preventDefault: vi.fn() } as unknown as ErrorEvent)
  await expect(pending).rejects.toThrow(/did not load/)
})
