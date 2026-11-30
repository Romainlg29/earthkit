import { describe, expect, it } from 'vitest'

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
  })

  it('states the fix for an expression that does not compile', () => {
    expect(() => createFeatureFilter(['bogus'])).toThrow(/write it as a MapLibre filter expression/)
  })
})

describe('MapStyleSource.querySourceFeatures with bounds', () => {
  it('checks the query at once, and waits for an Imagery layer to read the tiles with', async () => {
    const source = new MapStyleSource({ style: { version: 8, sources: {}, layers: [] } })
    await expect(source.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 2, eastDegrees: 1, northDegrees: 1 } })).rejects.toThrow(/swap them/)
    let settled = false
    void source.querySourceFeatures('base', { bounds: { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 } }).finally(() => (settled = true))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    // Without bounds it answers at once: no layer draws, so no tiles are drawn.
    expect(await source.querySourceFeatures('base')).toEqual([])
  })
})
