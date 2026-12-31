import { Interpolate } from '@maplibre/maplibre-gl-style-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { compileStyleLayer, type StyleFeature } from '../src/vector/worker/styleLayers.js'

const layer = (paint: Record<string, unknown>, globalState: Record<string, unknown> = {}) =>
  compileStyleLayer({ id: 'roads', type: 'line', source: 'base', paint }, 0, globalState)!
const feature = (width: number): StyleFeature => ({ type: 2, properties: { width } })
const BY_ZOOM = ['interpolate', ['linear'], ['zoom'], 0, 2, 10, 12]

afterEach(() => vi.restoreAllMocks())

describe('values of style properties', () => {
  it('are evaluated once for all the features of a zoom, and again at another', () => {
    const roads = layer({ 'line-width': BY_ZOOM })
    const evaluate = vi.spyOn(Interpolate.prototype, 'evaluate')
    // A label asks at the zoom and the next, for each feature
    const widths = [0, 1, 0, 1, 5, 5, 0].map(zoom => roads.evaluate<number>('paint', 'line-width', { zoom, feature: feature(1) }))

    expect(widths).toEqual([2, 3, 2, 3, 7, 7, 2])
    expect(evaluate).toHaveBeenCalledTimes(4)
  })

  it('follow the feature, its state and both with the zoom', () => {
    const roads = layer({
      'line-width': ['get', 'width'],
      'line-gap-width': ['case', ['boolean', ['feature-state', 'hover'], false], 9, 1],
      'line-offset': ['interpolate', ['linear'], ['zoom'], 0, ['get', 'width'], 10, 100],
    })
    const at = (name: string, width: number, hover = false) =>
      roads.evaluate<number>('paint', name, { zoom: 0, feature: feature(width), featureState: { hover } })

    expect([at('line-width', 3), at('line-width', 4)]).toEqual([3, 4])
    expect([at('line-gap-width', 3), at('line-gap-width', 3, true)]).toEqual([1, 9])
    expect([at('line-offset', 3), at('line-offset', 4)]).toEqual([3, 4])
  })

  it('follow the global state, which changes under a compiled layer', () => {
    const globalState = { width: 3 }
    const width = ['to-number', ['global-state', 'width']]
    const roads = layer({ 'line-width': width, 'line-gap-width': ['interpolate', ['linear'], ['zoom'], 0, width, 10, 100] }, globalState)
    const widths = () => ['line-width', 'line-gap-width'].map(name => roads.evaluate<number>('paint', name, { zoom: 0 }))

    expect(widths()).toEqual([3, 3])
    globalState.width = 5
    expect(widths()).toEqual([5, 5])
  })
})
