import { describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import type { EarthPointerEvent } from '../src/core/events.js'
import type { RenderedFeature } from '../src/core/featureQuery.js'
import type { LayerPointerEvent } from '../src/core/LayerEvents.js'

/** A feature as `earth.queryRenderedFeatures` gives it. */
type SetFeatureState = (feature: { source: string; sourceLayer: string; id: number }, state: { hover: boolean }) => void
const renderedFeature = (layer: string, id: number, setFeatureState: SetFeatureState = vi.fn()): RenderedFeature => {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [0, 0] },
    properties: {},
    source: 'base',
    sourceLayer: layer,
    state: {},
    layer: { id: layer, type: 'fill' },
    mapStyleSource: { setFeatureState } as unknown as RenderedFeature['mapStyleSource'],
  }
}
const pointerEvent = (type: string, xPixels = 10): EarthPointerEvent & { type: string } => {
  return { type, screen: { xPixels, yPixels: 10 }, geographic: null, originalEvent: {} as MouseEvent }
}
const flush = () =>
  new Promise<void>(resolve => {
    setTimeout(resolve, 0)
  })

describe('layer events, listeners and hover events', () => {
  it('calls listeners only over features of their layers, with those features', async () => {
    const earth = new Earth()
    const features = [renderedFeature('roads', 1), renderedFeature('water', 2)]
    const query = vi.spyOn(earth, 'queryRenderedFeatures').mockResolvedValue(features)
    const roads: LayerPointerEvent[] = []
    const parks: LayerPointerEvent[] = []

    earth.layerEvents.addEventListener('click', event => roads.push(event), { layers: ['roads'] })
    earth.layerEvents.addEventListener('click', event => parks.push(event), { layers: ['parks'] })
    earth.dispatchEvent(pointerEvent('click') as never)
    await flush()
    expect(query).toHaveBeenCalledTimes(1) // one query for every listener of the event
    expect(query.mock.calls[0]![1]!.layers).toEqual(['roads', 'parks'])
    expect(roads).toHaveLength(1)
    expect(roads[0]!.features.map(feature => feature.id)).toEqual([1])
    expect(roads[0]!.screen).toEqual({ xPixels: 10, yPixels: 10 })
    expect(parks).toEqual([])
  })

  it('fires pointerenter and pointerleave on crossing a layer, and leaves when the pointer exits the map', async () => {
    const earth = new Earth()
    let under: RenderedFeature[] = []

    vi.spyOn(earth, 'queryRenderedFeatures').mockImplementation(() => Promise.resolve(under))
    const events: string[] = []

    earth.layerEvents.addEventListener('pointerenter', event => events.push(`enter ${event.features.length}`), { layers: ['water'] })
    earth.layerEvents.addEventListener('pointerleave', event => events.push(`leave ${event.features.length}`), { layers: ['water'] })
    const move = async () => {
      earth.dispatchEvent(pointerEvent('pointermove') as never)
      await flush()
    }

    await move()
    under = [renderedFeature('water', 1)]
    await move()
    under = [renderedFeature('water', 2)]
    await move() // another feature of the same layer: no new enter
    under = []
    await move()
    under = [renderedFeature('water', 1)]
    await move()
    earth.dispatchEvent(pointerEvent('pointerout') as never)
    expect(events).toEqual(['enter 1', 'leave 0', 'enter 1', 'leave 0'])
  })
})

describe('layer events, the move query in flight', () => {
  it('keeps one move query in flight and queries the latest move next', async () => {
    const earth = new Earth()
    const resolvers: Array<(features: RenderedFeature[]) => void> = []
    const query = vi.spyOn(earth, 'queryRenderedFeatures').mockImplementation(
      () =>
        new Promise(resolve => {
          resolvers.push(resolve)
        }),
    )

    earth.layerEvents.addEventListener('pointermove', () => {}, { layers: ['water'] })
    for (let x = 0; x < 5; x++) earth.dispatchEvent(pointerEvent('pointermove', x) as never)

    expect(query).toHaveBeenCalledTimes(1)
    resolvers.shift()!([])
    await flush()
    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls[1]![0]).toEqual({ xPixels: 4, yPixels: 10 })
  })
})

describe('layer events, queries', () => {
  it('queries each tolerance apart, so one listener’s tolerance does not reach another', async () => {
    const earth = new Earth()
    const query = vi
      .spyOn(earth, 'queryRenderedFeatures')
      .mockImplementation((_screen, options) =>
        Promise.resolve(options?.tolerancePixels === 12 ? [renderedFeature('roads', 1), renderedFeature('pois', 2)] : []),
      )
    const pois: LayerPointerEvent[] = []
    const roads: LayerPointerEvent[] = []

    earth.layerEvents.addEventListener('click', event => roads.push(event), { layers: ['roads'], tolerancePixels: 12 })
    earth.layerEvents.addEventListener('click', event => pois.push(event), { layers: ['pois'] })
    earth.dispatchEvent(pointerEvent('click') as never)
    await flush()
    expect(query).toHaveBeenCalledTimes(2)
    expect(roads).toHaveLength(1)
    expect(pois).toEqual([]) // the poi was only within 12 pixels
  })

  it('clears hover state when the earth is disposed', async () => {
    const earth = new Earth()
    const setFeatureState = vi.fn<SetFeatureState>()

    vi.spyOn(earth, 'queryRenderedFeatures').mockResolvedValue([renderedFeature('water', 1, setFeatureState)])
    earth.layerEvents.addHoverState(['water'])
    earth.dispatchEvent(pointerEvent('pointermove') as never)
    await flush()
    earth.dispose()
    expect(setFeatureState.mock.calls.map(([, state]) => state.hover)).toEqual([true, false])
  })

  it('stops listening to the earth once the last listener is removed', async () => {
    const earth = new Earth()
    const query = vi.spyOn(earth, 'queryRenderedFeatures').mockResolvedValue([])
    const remove = earth.layerEvents.addEventListener('click', () => {}, { layers: ['roads'] })

    remove()
    earth.dispatchEvent(pointerEvent('click') as never)
    await flush()
    expect(query).not.toHaveBeenCalled()
    expect(() => earth.layerEvents.addEventListener('click', () => {}, { layers: [] })).toThrow(/at least one style layer/)
  })
})

describe('layer events, hover state and cursor', () => {
  it('sets and clears hover feature-state on the top-most feature', async () => {
    const earth = new Earth()
    const setFeatureState = vi.fn<SetFeatureState>()
    let under: RenderedFeature[] = []

    vi.spyOn(earth, 'queryRenderedFeatures').mockImplementation(() => Promise.resolve(under))
    const remove = earth.layerEvents.addHoverState(['water'])
    const move = async () => {
      earth.dispatchEvent(pointerEvent('pointermove') as never)
      await flush()
    }

    under = [renderedFeature('water', 1, setFeatureState), renderedFeature('water', 2, setFeatureState)]
    await move()
    await move() // still the same feature: nothing to do
    under = [renderedFeature('water', 2, setFeatureState)]
    await move()
    under = []
    await move()
    under = [renderedFeature('water', 3, setFeatureState)]
    await move()
    remove()
    const calls = setFeatureState.mock.calls.map(([feature, state]) => `${feature.id} ${state.hover}`)

    expect(calls).toEqual(['1 true', '1 false', '2 true', '2 false', '3 true', '3 false'])
    expect(setFeatureState.mock.calls[0]![0]).toEqual({ source: 'base', sourceLayer: 'water', id: 1 })
  })

  it('shows a cursor over a layer and restores the element’s own', async () => {
    const earth = new Earth()
    const element = { style: { cursor: 'grab' } } as unknown as HTMLElement

    Object.defineProperty(earth, 'pointerEventsElement', { get: () => element })
    let under: RenderedFeature[] = []

    vi.spyOn(earth, 'queryRenderedFeatures').mockImplementation(() => Promise.resolve(under))
    const remove = earth.layerEvents.addCursor(['water'])

    under = [renderedFeature('water', 1)]
    earth.dispatchEvent(pointerEvent('pointermove') as never)
    await flush()
    expect(element.style.cursor).toBe('pointer')
    remove()
    expect(element.style.cursor).toBe('grab')
  })
})
