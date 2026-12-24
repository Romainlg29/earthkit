import type { Earth } from '@earthkit/globe'
import type { PluginContext } from '@earthkit/globe/plugin'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GeoJSONProvider, Geocoder, type GeocoderOptions, type GeocoderService, type GeocoderResult, type GeocoderSearchOptions } from '../src/index.js'

import { local } from './helpers/places.js'

/** A provider that answers when told to, recording what it was asked. */
const controlledProvider = (name: string, { autocomplete = true } = {}) => {
  const calls: { query: string; options: GeocoderSearchOptions; resolve: (results: GeocoderResult[]) => void; reject: (error: unknown) => void }[] = []
  const provider: GeocoderService = {
    name,
    autocomplete,
    search: (query, options) =>
      new Promise((resolve, reject) => {
        calls.push({ query, options, resolve, reject })
        options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      }),
  }

  return { provider, calls }
}

const result = (name: string, extra: Partial<GeocoderResult> = {}): GeocoderResult => {
  return { id: `test:${name}`, name, description: '', position: [6, 46], bounds: null, category: null, provider: 'test', raw: null, ...extra }
}

const key = (key: string) => ({ key, preventDefault: vi.fn() })

/** Fake timers for the debounce, restored after each test. */
const fakeTimersInEachTest = () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
}

/** A map stand-in: the camera records its moves, the listeners are the earth's click and move events. */
const fakeEarth = (zoom = 12) => {
  const camera = {
    ready: true,
    readEllipsoidView: () => ({ center: [6.86, 45.83, 0], zoom }),
    flyTo: vi.fn(() => Promise.resolve(true)),
    fitBounds: vi.fn(() => Promise.resolve(true)),
  }
  const earth = { camera, requestFrame: vi.fn(), pointerEventsElement: null } as unknown as Earth
  const listeners = new Map<string, (event: unknown) => void>()
  const disposers: (() => void)[] = []
  const context = {
    earth,
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    onDispose: (callback: () => void) => disposers.push(callback),
  } as unknown as PluginContext

  return { earth, camera, context, listeners, disposers }
}

describe('Geocoder, typing and searching', () => {
  fakeTimersInEachTest()

  it('searches as you type after a pause, once', async () => {
    const { provider, calls } = controlledProvider('remote')
    const geocoder = new Geocoder({ provider, debounceMilliseconds: 200 })

    geocoder.setQuery('c')
    geocoder.setQuery('ch')
    geocoder.setQuery('cha')
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(199)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.map(call => [call.query, call.options.autocomplete])).toEqual([['cha', true]])
    expect(geocoder.getState().status).toBe('loading')
    calls[0]!.resolve([result('Chamonix')])
    await vi.runAllTimersAsync()
    expect(geocoder.getState()).toMatchObject({ status: 'success', resultsQuery: 'cha', open: true, activeIndex: -1 })
    expect(geocoder.getState().results.map(each => each.name)).toEqual(['Chamonix'])
  })

  it('searches nothing below the minimum length, and clears the results', async () => {
    const { provider, calls } = controlledProvider('remote')
    const geocoder = new Geocoder({ provider, minimumQueryLength: 3 })

    geocoder.setQuery('ch ')
    await vi.runAllTimersAsync()
    expect(calls).toHaveLength(0)
    expect(geocoder.getState()).toMatchObject({ status: 'idle', results: [], open: false })
  })

  it('drops the answer to an older query and aborts its request', async () => {
    const { provider, calls } = controlledProvider('remote')
    const geocoder = new Geocoder({ provider })

    geocoder.setQuery('gen')
    await vi.runAllTimersAsync()
    geocoder.setQuery('gene')
    await vi.runAllTimersAsync()
    expect(calls).toHaveLength(2)
    expect(calls[0]!.options.signal?.aborted).toBe(true)
    calls[1]!.resolve([result('Genève')])
    calls[0]!.resolve([result('Gennevilliers')])
    await vi.runAllTimersAsync()
    expect(geocoder.getState().results.map(each => each.name)).toEqual(['Genève'])
    expect(geocoder.getState().resultsQuery).toBe('gene')
  })
})

describe('Geocoder, providers and results', () => {
  fakeTimersInEachTest()

  it('asks providers that forbid autocomplete only on submit, and lists the results in provider order', async () => {
    const typed = controlledProvider('typed')
    const submitted = controlledProvider('submitted', { autocomplete: false })
    const geocoder = new Geocoder({ provider: [typed.provider, submitted.provider] })

    geocoder.setQuery('paris')
    await vi.runAllTimersAsync()
    expect([typed.calls.length, submitted.calls.length]).toEqual([1, 0])
    typed.calls[0]!.resolve([result('Paris, typed')])
    await vi.runAllTimersAsync()
    const searching = geocoder.search()

    expect([typed.calls.length, submitted.calls.length]).toEqual([2, 1])
    expect(typed.calls[1]!.options.autocomplete).toBe(false)
    submitted.calls[0]!.resolve([result('Paris, submitted')])
    typed.calls[1]!.resolve([result('Paris, typed again')])
    expect((await searching).map(each => each.name)).toEqual(['Paris, typed again', 'Paris, submitted'])
  })

  it('caches answers, so retyping a query asks nothing', async () => {
    const search = vi.fn((query: string) => Promise.resolve([result(query)]))
    const geocoder = new Geocoder({ provider: { name: 'counted', autocomplete: true, search } })

    for (const query of ['gen', 'gene', 'gen']) {
      geocoder.setQuery(query)
      await vi.runAllTimersAsync()
    }

    expect(search).toHaveBeenCalledTimes(2)
    expect(geocoder.getState().results[0]?.name).toBe('gen')
  })

  it('asks again when the bounds changed', async () => {
    const search = vi.fn((query: string) => Promise.resolve([result(query)]))
    const options: GeocoderOptions = { provider: { name: 'counted', autocomplete: true, search } }
    const geocoder = new Geocoder(options)

    await geocoder.search('geneva')
    options.bounds = { westDegrees: 6, southDegrees: 46, eastDegrees: 7, northDegrees: 47 }
    await geocoder.search('geneva')

    expect(search).toHaveBeenCalledTimes(2)
  })

  it('keeps the results of the providers that answered, and reports the one that failed', async () => {
    const failing: GeocoderService = {
      name: 'down',
      autocomplete: true,
      search: () => Promise.reject(new Error('503')),
    }
    const geocoder = new Geocoder({ provider: [local(), failing] })
    const errors: string[] = []

    geocoder.addEventListener('error', event => errors.push(`${event.provider}: ${event.error.message}`))
    await geocoder.search('montreux')
    expect(geocoder.getState()).toMatchObject({ status: 'success', error: null })
    expect(geocoder.getState().results.map(each => each.name)).toEqual(['Montreux'])
    expect(errors).toEqual(['down: 503'])
    // Every provider failing is an error.
    const broken = new Geocoder({ provider: failing })

    await broken.search('montreux')
    expect(broken.getState()).toMatchObject({ status: 'error', open: false, results: [] })
    expect(broken.getState().error?.message).toBe('503')
  })
})

describe('Geocoder, keys and selection', () => {
  fakeTimersInEachTest()

  it('moves the picked result with the arrow keys, wrapping, and selects it with Enter', async () => {
    const geocoder = new Geocoder({ provider: local() })

    await geocoder.search('mont')
    const selected: string[] = []

    geocoder.addEventListener('select', event => selected.push(event.result.name))
    const down = key('ArrowDown')

    expect(geocoder.handleKeyDown(down)).toBe(true)
    expect(down.preventDefault).toHaveBeenCalled()
    expect(geocoder.getState().activeIndex).toBe(0)
    geocoder.handleKeyDown(key('ArrowDown'))
    geocoder.handleKeyDown(key('ArrowDown'))
    geocoder.handleKeyDown(key('ArrowDown'))
    expect(geocoder.getState().activeIndex).toBe(0)
    geocoder.handleKeyDown(key('ArrowUp'))
    expect(geocoder.getState().activeIndex).toBe(2)
    geocoder.handleKeyDown(key('Enter'))
    expect(selected).toEqual(['Chamonix-Mont-Blanc'])
    expect(geocoder.getState()).toMatchObject({ query: 'Chamonix-Mont-Blanc', open: false, activeIndex: -1, selected: { name: 'Chamonix-Mont-Blanc' } })
    // Other keys are the input's.
    expect(geocoder.handleKeyDown(key('a'))).toBe(false)
    expect(geocoder.handleKeyDown({ ...key('Enter'), isComposing: true })).toBe(false)
  })

  it('Enter with nothing picked searches with every provider and selects the best result', async () => {
    const geocoder = new Geocoder({ provider: local() })

    geocoder.setQuery('montreux')
    geocoder.handleKeyDown(key('Enter'))
    await vi.runAllTimersAsync()
    expect(geocoder.getState().selected?.name).toBe('Montreux')
  })

  it('Escape closes the list, then clears everything', async () => {
    const geocoder = new Geocoder({ provider: local() })

    await geocoder.search('mont')
    geocoder.select(0)
    geocoder.open()
    expect(geocoder.getState().open).toBe(true)
    geocoder.handleKeyDown(key('Escape'))
    expect(geocoder.getState()).toMatchObject({ open: false, query: 'Montreux' })
    const cleared = vi.fn()

    geocoder.addEventListener('clear', cleared)
    geocoder.handleKeyDown(key('Escape'))
    expect(geocoder.getState()).toMatchObject({ query: '', results: [], selected: null })
    expect(cleared).toHaveBeenCalledOnce()
    expect(geocoder.handleKeyDown(key('Escape'))).toBe(false)
  })
})

describe('Geocoder, state and changes', () => {
  fakeTimersInEachTest()

  it('notifies subscribers with a new state on each change only', async () => {
    const geocoder = new Geocoder({ provider: local() })
    const states = new Set()

    geocoder.subscribe(state => states.add(state))
    const first = geocoder.getState()

    geocoder.close()
    expect(geocoder.getState()).toBe(first)
    await geocoder.search('mont')
    expect(states.size).toBeGreaterThan(0)
    expect(geocoder.getState()).not.toBe(first)
  })

  it('keeps the list closed when an answer arrives after Escape or blur, and closed with no results', async () => {
    const { provider, calls } = controlledProvider('remote')
    const geocoder = new Geocoder({ provider })

    geocoder.setQuery('paris')
    await vi.runAllTimersAsync()
    geocoder.close()
    calls[0]!.resolve([result('Paris')])
    await vi.runAllTimersAsync()
    expect(geocoder.getState()).toMatchObject({ open: false, status: 'success' })
    geocoder.open()
    expect(geocoder.getState().open).toBe(true)
    // No place found: nothing to show, and one Escape clears.
    geocoder.setQuery('zz')
    await vi.runAllTimersAsync()
    calls[1]!.resolve([])
    await vi.runAllTimersAsync()
    expect(geocoder.getState()).toMatchObject({ open: false, status: 'success', results: [] })
    geocoder.handleKeyDown(key('Escape'))
    expect(geocoder.getState().query).toBe('')
  })

  it('never caches an in-memory provider, so setFeatures shows at once', async () => {
    const provider = new GeoJSONProvider({
      features: [{ type: 'Feature', properties: { name: 'Old Store' }, geometry: { type: 'Point', coordinates: [0, 0] } }],
    })
    const geocoder = new Geocoder({ provider })

    expect((await geocoder.search('store')).map(each => each.name)).toEqual(['Old Store'])
    provider.setFeatures([{ type: 'Feature', properties: { name: 'New Store' }, geometry: { type: 'Point', coordinates: [0, 0] } }])
    expect((await geocoder.search('store')).map(each => each.name)).toEqual(['New Store'])
  })
})

describe('Geocoder, configuration', () => {
  it('refuses reverseOnClick without a provider that can reverse geocode', () => {
    expect(() => new Geocoder({ provider: { name: 'forward', autocomplete: true, search: () => Promise.resolve([]) }, reverseOnClick: true })).toThrow(
      /reverseOnClick` needs a provider/,
    )
  })

  it('refuses no provider or two with the same name, saying the fix', () => {
    expect(() => new Geocoder({ provider: [] })).toThrow(/no provider/)
    expect(() => new Geocoder({ provider: [local(), local()] })).toThrow(/two providers are named "geojson"/)
  })
})

describe('Geocoder on an earth, camera', () => {
  fakeTimersInEachTest()

  it('fits the camera to a place with bounds, flies to a point at the point zoom', async () => {
    const { camera, context } = fakeEarth()
    const geocoder = new Geocoder({ provider: local(), pointZoom: 15, flyTo: { durationSeconds: 1 } })

    geocoder.install(context)
    await geocoder.search('leman')
    geocoder.select(0)
    expect(camera.fitBounds).toHaveBeenCalledWith(
      { westDegrees: 6.1, southDegrees: 46.2, eastDegrees: 6.9, northDegrees: 46.5 },
      { paddingPixels: 48, maximumZoom: 17, durationSeconds: 1 },
    )
    await geocoder.search('montreux')
    geocoder.select(0)
    expect(camera.flyTo).toHaveBeenCalledWith({ center: [6.91, 46.43], zoom: 15 }, { paddingPixels: 48, maximumZoom: 17, durationSeconds: 1 })
  })

  it('stops loading on uninstall, for searches and reverse searches in flight', async () => {
    const { context } = fakeEarth()
    const { provider, calls } = controlledProvider('remote')
    const reversing: GeocoderService = {
      ...provider,
      reverse: (_position, options) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        }),
    }
    const geocoder = new Geocoder({ provider: reversing })

    geocoder.install(context)
    void geocoder.search('paris')
    const reverse = vi.fn()

    geocoder.addEventListener('reverse', reverse)
    void geocoder.reverse([2, 48])
    geocoder.uninstall()
    await vi.runAllTimersAsync()
    expect(calls[0]!.options.signal?.aborted).toBe(true)
    expect(geocoder.getState().status).toBe('idle')
    expect(geocoder.getState().reverse.status).toBe('idle')
    expect(reverse).not.toHaveBeenCalled()
  })
})

describe('Geocoder on an earth, flying and ranking', () => {
  fakeTimersInEachTest()

  it('keeps the heading and pitch asked for when flying to a point', async () => {
    const { camera, context } = fakeEarth()
    const geocoder = new Geocoder({ provider: local(), flyTo: { pitchDegrees: -45 } })

    geocoder.install(context)
    await geocoder.search('montreux')
    geocoder.select(0)
    expect(camera.flyTo).toHaveBeenCalledWith({ center: [6.91, 46.43], zoom: 16, pitchDegrees: -45 }, expect.anything())
  })

  it('leaves the camera with flyTo: false', async () => {
    const { camera, context } = fakeEarth()
    const geocoder = new Geocoder({ provider: local(), flyTo: false })

    geocoder.install(context)
    await geocoder.search('montreux')
    geocoder.select(0)
    expect(camera.flyTo).not.toHaveBeenCalled()
  })

  it('ranks near the view once zoomed in, not from far out', () => {
    const near = controlledProvider('near')
    const geocoder = new Geocoder({ provider: near.provider })

    geocoder.install(fakeEarth(12).context)
    void geocoder.search('x1')
    expect(near.calls[0]!.options.proximity).toEqual([6.86, 45.83])
    const far = controlledProvider('far')
    const farGeocoder = new Geocoder({ provider: far.provider })

    farGeocoder.install(fakeEarth(3).context)
    void farGeocoder.search('x1')
    expect(far.calls[0]!.options.proximity).toBeNull()
  })
})

describe('Geocoder on an earth, clicks', () => {
  fakeTimersInEachTest()

  it('reverse geocodes each click with reverseOnClick', async () => {
    const { context, listeners } = fakeEarth()
    const geocoder = new Geocoder({ provider: local(), reverseOnClick: true })

    geocoder.install(context)
    const answers: string[][] = []

    geocoder.addEventListener('reverse', event => answers.push(event.results.map(each => each.name)))
    listeners.get('click')!({ geographic: [6.1405, 46.2, 400] })
    listeners.get('click')!({ geographic: null })
    await vi.runAllTimersAsync()
    expect(answers).toEqual([['Genève', 'Lac Léman']])
    expect(geocoder.getState().reverse).toMatchObject({ status: 'success', position: [6.1405, 46.2] })
  })

  it('says which providers to add when none can reverse geocode', async () => {
    const geocoder = new Geocoder({ provider: { name: 'forward', autocomplete: true, search: () => Promise.resolve([]) } })

    await expect(geocoder.reverse([0, 0])).rejects.toThrow(/none of the providers \(forward\) can reverse geocode/)
  })
})
