import { describe, expect, it } from 'vitest'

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
  features: Array.from({ length: count }, (_, id) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [id, 0] } })),
})

/** What the worker receives: the stand-ins, then the pieces the main thread would post. */
function receive(transfers: { transfer: number; features: readonly unknown[] }[]): Map<number, unknown[][]> {
  const received = new Map<number, unknown[][]>()
  for (const { transfer, features } of transfers) {
    const pieces: unknown[][] = []
    for (let start = 0; start < features.length; start += FEATURES_PER_PIECE) pieces.push(features.slice(start, start + FEATURES_PER_PIECE))
    received.set(transfer, pieces)
  }
  return received
}

describe('large GeoJSON sent in pieces', () => {
  it('replaces large collections in commands with stand-ins, and the worker puts their features back in order', () => {
    const large = collection(FEATURES_PER_PIECE * 2 + 5)
    const small = collection(3)
    const commands: StyleCommand[] = [
      { command: 'setGeoJSONSourceData', args: ['a', large as never] },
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
    const commands: StyleCommand[] = [{ command: 'setGeoJSONSourceData', args: ['a', 'https://example.com/a.geojson'] }]
    const { value, transfers } = splitLargeCollections(commands, mapCommandGeoJsonData, () => 1)
    expect(value).toBe(commands)
    expect(transfers).toEqual([])
  })

  it('splits the GeoJSON sources of a style document', () => {
    const large = collection(FEATURES_PER_PIECE + 1)
    const style = { version: 8, sources: { a: { type: 'geojson', data: large }, v: { type: 'vector', url: 'x' } }, layers: [] }
    const { value, transfers } = splitLargeCollections<unknown>(style, mapStyleGeoJsonData, () => 7)
    expect(transfers).toHaveLength(1)
    expect((value as typeof style).sources.v).toBe(style.sources.v)
    const restored = mapStyleGeoJsonData(value, data => restoreTransferredFeatures(data, receive(transfers))) as typeof style
    expect(restored.sources.a.data).toEqual(large)
  })
})
