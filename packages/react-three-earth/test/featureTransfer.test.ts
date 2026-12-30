import { describe, expect, it, vi } from 'vitest'

import { WorkerMapStyleBackend } from '../src/vector/MapStyleBackend.js'

import {
  FEATURES_PER_PIECE,
  mapCommandGeoJsonData,
  mapStyleGeoJsonData,
  restoreTransferredFeatures,
  splitLargeCollections,
  TRANSFERRED_FEATURES_KEY,
} from '../src/vector/featureTransfer.js'
import type { StyleCommand } from '../src/vector/worker/types.js'

const collection = (count: number) => ({
  type: 'FeatureCollection',
  features: Array.from({ length: count }, (_value, id) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [id, 0] } })),
})

/** What the worker receives: the stand-ins, then the pieces the main thread would post. */
const receive = (transfers: { transfer: number; features: readonly unknown[] }[]): Map<number, unknown[][]> => {
  const received = new Map<number, unknown[][]>()

  for (const { transfer, features } of transfers) {
    const pieces: unknown[][] = []

    for (let start = 0; start < features.length; start += FEATURES_PER_PIECE) pieces.push(features.slice(start, start + FEATURES_PER_PIECE))

    received.set(transfer, pieces)
  }

  return received
}

describe('large GeoJSON sent in pieces', () => {
  it.each([3, null, { features: [] }])("keeps the features of a collection with a member named like a table's changes (%j)", edits => {
    const large = { ...collection(FEATURES_PER_PIECE + 1), edits }
    const commands: StyleCommand[] = [{ command: 'setGeoJSONSourceData', args: ['geojson', large as never] }]
    const { value, transfers } = splitLargeCollections(commands, mapCommandGeoJsonData, () => 1)
    const received = receive(transfers)

    expect(mapCommandGeoJsonData(value, data => restoreTransferredFeatures(data, received))[0]!.args[1]).toEqual(large)
  })

  it('replaces large collections in commands with stand-ins, and the worker puts their features back in order', () => {
    const large = collection(FEATURES_PER_PIECE * 2 + 5)
    const small = collection(3)
    const commands: StyleCommand[] = [
      { command: 'setGeoJSONSourceData', args: ['geojson', large as never] },
      { command: 'addSource', args: ['b', { type: 'geojson', data: large }] },
      { command: 'setSource', args: ['c', { type: 'geojson', data: small }] },
      { command: 'removeLayer', args: ['x'] },
    ]
    let next = 1
    const { value, transfers } = splitLargeCollections(commands, mapCommandGeoJsonData, () => next++)

    expect(transfers.map(({ transfer }) => transfer)).toEqual([1, 2])
    expect((value[0]!.args[1] as typeof large).features).toEqual([])
    expect((value[0]!.args[1] as Record<string, unknown>)[TRANSFERRED_FEATURES_KEY]).toBe(1)
    expect(value[2]).toBe(commands[2]) // small: untouched
    expect(value[3]).toBe(commands[3])
    expect(large.features).toHaveLength(FEATURES_PER_PIECE * 2 + 5) // the caller's object stays whole

    const received = receive(transfers)
    const restored = mapCommandGeoJsonData(value, data => restoreTransferredFeatures(data, received))

    expect(restored[0]!.args[1]).toEqual(large)
    expect((restored[1]!.args[1] as { data: unknown }).data).toEqual(large)
    expect(received.size).toBe(0)
  })

  it('leaves commands without large collections as they are', () => {
    const commands: StyleCommand[] = [{ command: 'setGeoJSONSourceData', args: ['geojson', 'https://example.com/a.geojson'] }]
    const { value, transfers } = splitLargeCollections(commands, mapCommandGeoJsonData, () => 1)

    expect(value).toBe(commands)
    expect(transfers).toEqual([])
  })

  it('splits the GeoJSON sources of a style document', () => {
    const large = collection(FEATURES_PER_PIECE + 1)
    const style = { version: 8, sources: { geojson: { type: 'geojson', data: large }, vector: { type: 'vector', url: 'x' } }, layers: [] }
    const { value, transfers } = splitLargeCollections<unknown>(style, mapStyleGeoJsonData, () => 7)

    expect(transfers).toHaveLength(1)
    expect((value as typeof style).sources.vector).toBe(style.sources.vector)
    const restored = mapStyleGeoJsonData(value, data => restoreTransferredFeatures(data, receive(transfers))) as typeof style

    expect(restored.sources.geojson.data).toEqual(large)
  })
})

describe('WorkerMapStyleBackend with large GeoJSON', () => {
  /** A worker that records messages, and throws as structured clone does on a function. */
  const fakeWorker = () => {
    const posted: { type: string; [key: string]: unknown }[] = []
    const worker = {
      onmessage: null,
      onerror: null,
      postMessage(message: { type: string; features?: unknown[] }) {
        if (message.features?.some(feature => typeof (feature as { properties?: { callback?: unknown } }).properties?.callback === 'function') === true) {
          throw new DOMException('could not be cloned', 'DataCloneError')
        }

        posted.push(message)
      },
      terminate() {},
    }

    return { worker: worker as unknown as Worker, posted }
  }
  const host = { onAtlasUpdate() {}, onFeatureColorUpdate() {} }

  it('sends the pieces, then the command, and keeps later messages behind them', async () => {
    const { worker, posted } = fakeWorker()
    const backend = new WorkerMapStyleBackend(worker, host as never)
    const large = collection(FEATURES_PER_PIECE * 3)

    void backend.updateStyle([{ command: 'setGeoJSONSourceData', args: ['geojson', large as never] }])
    backend.invalidate(null)
    expect(posted).toEqual([])
    await vi.waitFor(() => expect(posted.at(-1)?.type).toBe('invalidate'))
    const pieces = posted.filter(message => message.type === 'features')

    expect(pieces.flatMap(piece => piece.features as unknown[])).toEqual(large.features)
    expect(posted.map(message => message.type).slice(-2)).toEqual(['style', 'invalidate'])
  })

  it('fails the request, and has the worker drop the pieces, when a piece cannot be sent', async () => {
    const { worker, posted } = fakeWorker()
    const backend = new WorkerMapStyleBackend(worker, host as never)
    const large = collection(FEATURES_PER_PIECE * 2)

    ;(large.features[FEATURES_PER_PIECE + 1]!.properties as Record<string, unknown>).callback = () => {}
    await expect(backend.updateStyle([{ command: 'setGeoJSONSourceData', args: ['geojson', large as never] }])).rejects.toThrow('could not be cloned')
    expect(posted.some(message => message.type === 'style')).toBe(false)
    expect(posted.at(-1)).toEqual({ type: 'discardFeatures', transfers: [1] })
  })
})
