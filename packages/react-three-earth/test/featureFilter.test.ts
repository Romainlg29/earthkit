import { describe, expect, it, vi } from 'vitest'

import { createFeatureFilter } from '../src/core/featureFilter.js'
import { MapStyleSource } from '../src/core/sources.js'

const forest = { type: 'Feature', id: 3, properties: { landuse: 'forest', area: 2e4 }, geometry: { type: 'Polygon', coordinates: [] } } as const
const meadow = { type: 'Feature', properties: { landuse: 'meadow', area: 5e4 }, geometry: { type: 'Polygon', coordinates: [] } } as const

describe('createFeatureFilter', () => {
  it('picks GeoJSON features with a MapLibre filter expression, properties, id and geometry type alike', () => {
    expect(createFeatureFilter(['==', ['get', 'landuse'], 'forest'])(forest)).toBe(true)
    expect(createFeatureFilter(['==', ['get', 'landuse'], 'forest'])(meadow)).toBe(false)
    expect(createFeatureFilter(['all', ['==', ['geometry-type'], 'Polygon'], ['>', ['get', 'area'], 1e4]])(meadow)).toBe(true)
    expect(createFeatureFilter(['==', ['id'], 3])(forest)).toBe(true)
    // The legacy filter syntax compiles too.
    expect(createFeatureFilter(['in', 'landuse', 'forest', 'wood'])(forest)).toBe(true)
    expect(createFeatureFilter(['>=', ['zoom'], 10])(forest, 12)).toBe(true)
    expect(createFeatureFilter(['>=', ['zoom'], 10])(forest)).toBe(false)
    // A MultiPolygon is a 'Polygon', as the map reads GeoJSON.
    const woods = { ...forest, geometry: { type: 'MultiPolygon', coordinates: [] } }

    expect(createFeatureFilter(['==', ['geometry-type'], 'Polygon'])(woods)).toBe(true)
    expect(createFeatureFilter(['==', '$type', 'Polygon'])(woods)).toBe(true)
  })

  it('states the fix for an expression that does not compile', () => {
    expect(() => createFeatureFilter(['bogus'])).toThrow(/write it as a MapLibre filter expression/)
  })
})

describe('MapStyleSource.querySourceFeatures with bounds', () => {
  it('checks the query at once, and waits for an Imagery layer to read the tiles with', async () => {
    const source = new MapStyleSource({ style: { version: 8, sources: {}, layers: [] } })

    await expect(source.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 2, eastDegrees: 1, northDegrees: 1 } })).rejects.toThrow(
      /swap them/,
    )
    let settled = false

    void source.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 } }).finally(() => (settled = true))
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
    expect(settled).toBe(false)
    // Without bounds it answers at once: no layer draws, so no tiles are drawn.
    expect(await source.querySourceFeatures('base')).toEqual([])
  })
})

describe('MapStyleSource.querySourceFeatures with bounds, across overlays', () => {
  it('passes over an overlay disposed before it loaded, and reads through the next one', async () => {
    const source = new MapStyleSource({ style: { version: 8, sources: {}, layers: [] } })
    let answer: unknown = null

    void source
      .querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 } })
      .then(features => (answer = features))
    const first = source.createOverlay({ opacity: 1 })

    first.dispose() // never initialised: a remount
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
    expect(answer).toBe(null)
    const second = source.createOverlay({ opacity: 1 })
    const read = vi.spyOn(second, 'querySourceFeatures').mockResolvedValue([])

    // Loaded: the summary is set and the backend ready.
    ;(second as unknown as { summary: object }).summary = { sources: [] }
    ;(second as unknown as { resolveBackendReady: () => void }).resolveBackendReady()
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(answer).toEqual([])
    second.dispose()
  })
})
