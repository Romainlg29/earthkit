import { afterEach, describe, expect, it, vi } from 'vitest'

import { answerSplatRequest, type SplatRequest, type SplatResponse } from '../src/core/tileset/decodeSpz.js'
import { explainLoadError } from '../src/core/tileset/explainLoadError.js'
import { SplatDecoder } from '../src/core/tileset/SplatDecoder.js'

afterEach(() => vi.restoreAllMocks())

/** One orange splat at (1, 2, 3), as SPZ version 2 stores it (no spherical harmonics), gzipped. */
const encodeSpz = (): Promise<ArrayBuffer> => {
  const bytes = new Uint8Array(16 + 19)
  const view = new DataView(bytes.buffer)
  const fixedPoint = (value: number): number[] => {
    const scaled = value * 4096

    return [scaled & 255, (scaled >> 8) & 255, (scaled >> 16) & 255]
  }

  view.setUint32(0, 0x5053474e, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, 1, true)
  bytes.set([0, 12, 0, 0], 12)
  bytes.set([...fixedPoint(1), ...fixedPoint(2), ...fixedPoint(3), 255, 200, 120, 60, 160, 160, 160, 128, 128, 128], 16)
  const zipped = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))

  return new Response(zipped).arrayBuffer()
}

/** A worker that answers on this thread, or fails to load. */
class LocalWorker {
  onmessage: ((event: { data: SplatResponse }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  terminated = false

  constructor(protected readonly fails = false) {}

  postMessage(request: SplatRequest): void {
    if (this.fails) queueMicrotask(() => this.onerror?.({ message: 'blocked' }))
    else void answerSplatRequest(request, response => this.onmessage?.({ data: response }))
  }

  terminate(): void {
    this.terminated = true
  }
}

const decoderWith = (worker: LocalWorker): SplatDecoder => {
  return new SplatDecoder(() => worker as unknown as Worker)
}

describe('SplatDecoder', () => {
  it('decodes an SPZ file in the worker', async () => {
    const attributes = await decoderWith(new LocalWorker()).decode(await encodeSpz())
    const position = attributes.find(({ name }) => name === 'position')!

    expect([...position.array].map(value => Math.abs(value))).toEqual([1, 2, 3])
  })

  it('decodes on the main thread when the worker cannot load, saying how to give it one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const worker = new LocalWorker(true)
    const decoder = decoderWith(worker)

    await expect(decoder.decode(await encodeSpz())).resolves.not.toHaveLength(0)
    await expect(decoder.decode(await encodeSpz())).resolves.not.toHaveLength(0)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('createSplatWorker')
    expect(worker.terminated).toBe(true)
  })

  it('fails on bytes that are no SPZ file', async () => {
    await expect(decoderWith(new LocalWorker()).decode(new ArrayBuffer(8))).rejects.toThrow()
  })

  it('drops what is waiting when disposed, as aborted', async () => {
    const worker = new LocalWorker()

    vi.spyOn(worker, 'postMessage').mockImplementation(() => {})
    const decoder = decoderWith(worker)
    const decoding = decoder.decode(new ArrayBuffer(8))

    decoder.dispose()
    await expect(decoding).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminated).toBe(true)
  })
})

describe('load errors', () => {
  it('names the decoder that is missing', () => {
    expect(explainLoadError(new Error('THREE.GLTFLoader: No DRACOLoader instance provided.'))).toContain('pass dracoLoader')
    expect(explainLoadError(new Error('THREE.GLTFLoader: setKTX2Loader must be called before loading KTX2 textures'))).toContain('pass ktx2Loader')
    expect(explainLoadError(new Error('something else'))).toBe('something else')
  })
})
