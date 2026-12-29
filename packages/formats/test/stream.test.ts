import { setImmediate } from 'node:timers/promises'
import type { FeatureCollection } from 'geojson'
import { expect, it, vi } from 'vitest'

import { readGeoJson, writeGeoJson } from '../src/geojson.js'
import { createReader, type WorkerReply } from '../src/readMessages.js'

const point = { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [14, 50] }, properties: {} }
const many = (): FeatureCollection => ({ type: 'FeatureCollection', features: Array.from({ length: 4000 }, (_value, id) => ({ ...point, id })) })

// Exercise both ends of the wire with real structured clones, including the acknowledgement in the other direction.
class ReaderWorker {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null
  onmessageerror: (() => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly terminate = vi.fn()
  pieces = 0
  fragments = 0
  afterReply?: (reply: WorkerReply) => void
  readonly createWorker = () => this as unknown as Worker
  readonly postMessage = createReader(reply => {
    const data = structuredClone(reply)

    if (reply.kind === 'features') this.pieces++

    if (reply.kind === 'fragment') this.fragments++

    queueMicrotask(() => {
      this.onmessage?.({ data } as MessageEvent<WorkerReply>)
      this.afterReply?.(reply)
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

  expect(worker.pieces).toBeGreaterThan(1)
  expect(result.data).toEqual(input)
  expect(worker.onmessage).toBeNull()
  controller.abort()
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it('sends the first features before EOF and waits for an acknowledgement before sending more', async () => {
  const first = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  let pieces = 0
  let release: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
  const file = new Blob()
  const input = new TextEncoder().encode(JSON.stringify(many()))

  vi.spyOn(file, 'stream').mockReturnValue(
    new ReadableStream({
      start(controller) {
        controller.enqueue(input.subarray(0, -1))
        release = controller
      },
    }),
  )
  const receive = createReader(message => {
    if (message.kind === 'features') {
      pieces++
      if (pieces === 1) first.resolve()
      else queueMicrotask(() => receive(null))
    } else if (message.kind === 'done') finished.resolve()
    else if (message.kind === 'error') finished.reject(new Error(message.message))
  })

  receive(file)
  await first.promise
  await setImmediate()
  expect(pieces).toBe(1)
  release!.enqueue(input.subarray(-1))
  release!.close()
  receive(null)
  await finished.promise
  expect(pieces).toBeGreaterThan(1)
})

it('splits a single large record, including its positions, long strings, special keys and collection metadata', async () => {
  const text = `${'x'.repeat(8191)}🌍${'Č'.repeat(50_000)}`
  const properties = { ['__proto__']: { label: 'own data' }, text, nested: [[], {}, null] }
  const coordinates = Array.from({ length: 12_000 }, (_value, index) => [14, index / 1000, 40])
  const input = {
    type: 'FeatureCollection' as const,
    description: text,
    features: [{ type: 'Feature' as const, properties, geometry: { type: 'LineString' as const, coordinates } }],
  }
  const file = await writeGeoJson(input)
  const worker = new ReaderWorker()
  const result = await readGeoJson(file, { createWorker: worker.createWorker })

  expect(worker.fragments).toBeGreaterThan(2)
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

it('counts the whole feature against the batch limit when it crosses a decode cut', async () => {
  const first = { ...point, properties: { note: 'x'.repeat(30_000) } }
  const input = { type: 'FeatureCollection', features: [first, ...many().features.slice(0, 350)] }
  const worker = new ReaderWorker()
  const sizes: number[] = []
  let largestCount = 0

  worker.afterReply = reply => {
    if (reply.kind !== 'features') return

    largestCount = Math.max(largestCount, reply.features.length)
    sizes.push(reply.features.reduce((sum, feature) => sum + JSON.stringify(feature).length, 0))
  }

  const result = await readGeoJson(chunks(' '.repeat(16_384) + JSON.stringify(input)), { createWorker: worker.createWorker })

  expect(result.data).toEqual(input)
  expect(largestCount).toBeLessThanOrEqual(256)
  expect(Math.max(...sizes)).toBeLessThanOrEqual(32 * 1024)
  expect(sizes.length).toBeGreaterThan(1)
})

it('sends a long Unicode name only once across the slices of a long value', async () => {
  const key = `${'č'.repeat(16_383)}🌍${'ž'.repeat(48_000)}`
  const value = '🌍a'.repeat(32_000)
  const properties = { [key]: value, '': 'empty', ['__proto__']: { note: 'own data' } }
  const input = { type: 'FeatureCollection' as const, features: [{ ...point, properties }] }
  const worker = new ReaderWorker()
  const sizes: number[] = []

  worker.afterReply = reply => {
    if (reply.kind === 'fragment') sizes.push(JSON.stringify(reply).length)
  }

  const { data } = await readGeoJson(await writeGeoJson(input), { createWorker: worker.createWorker })

  expect(data).toEqual(input)
  expect(Object.hasOwn(data.features[0]!.properties!, '__proto__')).toBe(true)
  expect(sizes.length).toBeGreaterThan(5)
  // Include a little headroom for the protocol and JSON punctuation.
  expect(Math.max(...sizes)).toBeLessThan(17_000)
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(key.length + value.length + 4096)
})

it.each(['name', 'link'])('keeps a large unsupported CRS %s out of worker errors', async type => {
  const label = `EPSG:3857-${'ö'.repeat(90_000)}`
  const crs = { type, properties: type === 'name' ? { name: label } : { href: label } }
  const worker = new ReaderWorker()
  let length = 0

  worker.afterReply = reply => {
    if (reply.kind === 'error') length = reply.message.length
  }

  await expect(readGeoJson(chunks(JSON.stringify({ ...point, crs })), { createWorker: worker.createWorker })).rejects.toThrow(/EPSG:3857.*Reproject.*4326/)
  expect(length).toBeGreaterThan(0)
  expect(length).toBeLessThan(640)
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})

it.each(['features', 'fragment'])('stops after acknowledging the first %s with a custom abort reason', async kind => {
  const controller = new AbortController()
  const reason = new Error('Opened a different file')
  const worker = new ReaderWorker()
  const sent = vi.spyOn(worker, 'postMessage')
  const input = kind === 'features' ? many() : { ...point, properties: { note: 'x'.repeat(100_000) } }

  worker.afterReply = reply => {
    if (reply.kind === kind) controller.abort(reason)
  }

  const pending = readGeoJson(new Blob([JSON.stringify(input)]), { createWorker: worker.createWorker, signal: controller.signal })

  await expect(pending).rejects.toBe(reason)
  await setImmediate()
  expect(sent).toHaveBeenCalledTimes(2)
  expect(sent).toHaveBeenLastCalledWith(null)
  expect(worker.onmessage).toBeNull()
  expect(worker.terminate).toHaveBeenCalledTimes(1)
})
