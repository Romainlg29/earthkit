import type { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { StyleSpecification } from '../src/vector/styleTypes.js'

import { MapStyleSource } from '../src/core/sources.js'
import { ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import { MapStyle, type SequencedStyleChange } from '../src/vector/MapStyle.js'
import type { MapStyleBackend } from '../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { StyleLayer } from '../src/vector/StyleLayer.js'
import { FeatureColorTable, featureKey } from '../src/vector/worker/featureState.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { applyStyleCommand, copyStyleDocument, type StyleDocumentLayer } from '../src/vector/worker/styleDocument.js'
import type { FeatureStateChange, StyleCommand, TileBucket, TileRequest } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { baseStyle, createProcessor, bakedColors, loadedStyle, microtask } from './helpers/styleHelpers.js'

describe('style commands in the worker (1 of 3)', () => {
  it('re-evaluates a changed paint property and rebuilds only the source of that layer', async () => {
    const { processor, process } = await createProcessor()

    expect(bakedColors(await process())).toContain('0,255,0,255')
    const result = await processor.applyCommands([{ command: 'setPaintProperty', args: ['roads', 'line-color', '#ffffff'] }])

    expect(result.rebuiltSources).toEqual(['base'])
    expect(result.errors).toEqual([])
    const colors = bakedColors(await process())

    expect(colors).toContain('255,255,255,255')
    expect(colors).not.toContain('0,255,0,255')
  })

  it('changes the background summary without rebuilding any source', async () => {
    const { processor } = await createProcessor()
    const result = await processor.applyCommands([{ command: 'setPaintProperty', args: ['background', 'background-color', '#ffffff'] }])

    expect(result.rebuiltSources).toEqual([])
    expect(result.summary.backgroundByZoom[3]).toEqual([255, 255, 255, 255])
  })

  it('hides a layer, filters it and limits its zoom range', async () => {
    const { processor, process } = await createProcessor()

    await processor.applyCommands([{ command: 'setLayoutProperty', args: ['roads', 'visibility', 'none'] }])
    expect(bakedColors(await process())).not.toContain('0,255,0,255')
    await processor.applyCommands([
      { command: 'setLayoutProperty', args: ['roads', 'visibility', 'visible'] },
      { command: 'setLayerZoomRange', args: ['roads', 1, undefined] },
    ])
    expect(bakedColors(await process())).not.toContain('0,255,0,255')
    await processor.applyCommands([
      { command: 'setLayerZoomRange', args: ['roads', undefined, undefined] },
      { command: 'setFilter', args: ['roads', ['==', ['id'], 4]] },
    ])
    expect(bakedColors(await process())).not.toContain('0,255,0,255')
  })
})

describe('style commands in the worker (2 of 3)', () => {
  it('adds, moves and removes layers, rebuilding the sources whose order or groups changed', async () => {
    const { processor, process } = await createProcessor()
    const added = await processor.applyCommands([
      {
        command: 'addLayer',
        args: [{ id: 'outline', type: 'line', source: 'base', 'source-layer': 'buildings', paint: { 'line-color': '#ffff00' } }, undefined],
      },
    ])

    expect(added.rebuiltSources).toEqual(['base'])
    expect(bakedColors(await process())).toContain('255,255,0,255')
    // Moving a base layer above the "other" layer changes base's groups only
    const moved = await processor.applyCommands([{ command: 'moveLayer', args: ['roads', 'outline'] }])

    expect(moved.rebuiltSources).toEqual(['base'])
    // A new layer of another source between base layers renumbers the groups above it
    const split = await processor.applyCommands([
      { command: 'addLayer', args: [{ id: 'more-parks', type: 'fill', source: 'other', 'source-layer': 'parks' }, 'buildings'] },
    ])

    expect(split.rebuiltSources.sort()).toEqual(['base', 'other'])
    const removed = await processor.applyCommands([{ command: 'removeLayer', args: ['outline'] }])

    expect(removed.rebuiltSources).toContain('base')
    expect(bakedColors(await process())).not.toContain('255,255,0,255')
  })

  it('loads a source added at runtime once a layer reads it, and drops a removed one', async () => {
    const style = baseStyle()

    style.layers = style.layers.filter(layer => (layer as StyleDocumentLayer).source !== 'other')
    const { processor, process } = await createProcessor(style)

    expect(processor.summary.sources.map(source => source.id)).toEqual(['base'])
    const result = await processor.applyCommands([
      { command: 'addSource', args: ['extra', { type: 'vector', tiles: ['https://other.test/{z}/{x}/{y}.pbf'], attribution: 'Extra data' }] },
      {
        command: 'addLayer',
        args: [{ id: 'extra-parks', type: 'fill', source: 'extra', 'source-layer': 'parks', paint: { 'fill-color': '#123456' } }, undefined],
      },
    ])

    expect(result.summary.sources.map(source => source.id)).toEqual(['base', 'extra'])
    expect(result.summary.attributions).toEqual(['Extra data'])
    expect(bakedColors(await process('extra'))).toEqual(['18,52,86,255'])
    const removed = await processor.applyCommands([
      { command: 'removeLayer', args: ['extra-parks'] },
      { command: 'removeSource', args: ['extra'] },
    ])

    expect(removed.summary.sources.map(source => source.id)).toEqual(['base'])
  })
})

describe('style commands in the worker (3 of 3)', () => {
  it('does not fetch a failed source again on unrelated changes, only once it is replaced', async () => {
    const style = baseStyle()

    style.sources.other = { type: 'vector', url: 'https://maps.test/missing.json' } as never
    const { processor, fetchSpy } = await createProcessor(style)
    const calls = () => fetchSpy.mock.calls.filter(([url]) => String(url).includes('missing.json')).length

    expect(calls()).toBe(1)
    const result = await processor.applyCommands([{ command: 'setPaintProperty', args: ['background', 'background-color', '#000000'] }])

    expect(result.errors).toEqual([])
    expect(calls()).toBe(1)
  })

  it('reports an expression that does not compile and skips the layer, as at load', async () => {
    const { processor } = await createProcessor()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await processor.applyCommands([{ command: 'setPaintProperty', args: ['roads', 'line-width', ['interpolate', ['linear'], ['zoom']]] }])

    warn.mockRestore()
    expect(result.errors[0]).toMatch(/roads/)
    expect(result.summary.skippedLayers).toContain('roads')
  })

  it('evaluates global-state and rebuilds only sources whose layers read the changed name', async () => {
    const { processor, process } = await createProcessor()

    expect((await process('other')).shapes).toBeNull()
    const result = await processor.applyCommands([{ command: 'setGlobalStateProperty', args: ['highlight', 'parks'] }])

    expect(result.rebuiltSources).toEqual(['other'])
    expect(bakedColors(await process('other'))).toEqual(['0,0,255,255'])
    const unrelated = await processor.applyCommands([{ command: 'setGlobalStateProperty', args: ['unused', 1] }])

    expect(unrelated.rebuiltSources).toEqual([])
    // Back to the default from the style root `state`
    await processor.applyCommands([{ command: 'setGlobalStateProperty', args: ['highlight', undefined] }])
    expect((await process('other')).shapes).toBeNull()
  })

  it('starts from global-state values set before it loaded', async () => {
    const { process } = await createProcessor(baseStyle(), { globalState: { highlight: 'parks' } })

    expect(bakedColors(await process('other'))).toEqual(['0,0,255,255'])
  })
})

describe('feature-state in the worker', () => {
  const hoverKey = featureKey('base', 'buildings', 7)
  const roadKey = featureKey('base', 'roads', 3)

  it('gives state-dependent colours a slot, drawn even while transparent, and updates it without processing the tile', async () => {
    const { processor, process } = await createProcessor()
    const bucket = await process()
    const slots = bucket.shapes!.colorSlots!

    expect(slots).not.toBeNull()
    const slotted = [...new Set(slots)].filter(slot => slot !== 0)

    expect(slotted).toHaveLength(1) // the building with an id; the one without stays baked (and transparent: not drawn)
    expect(bucket.featureStateKeys).toEqual([hoverKey])
    expect(processor.takeFeatureColorUpdate()).toBeNull() // transparent, as the main thread's table starts
    processor.applyFeatureStates([{ key: hoverKey, state: { hover: true } }])
    const update = processor.takeFeatureColorUpdate()!

    expect([...update.slots]).toEqual(slotted)
    expect([...update.colors]).toEqual([255, 0, 0, 255])
    processor.applyFeatureStates([{ key: hoverKey, state: null }])
    expect([...processor.takeFeatureColorUpdate()!.colors]).toEqual([0, 0, 0, 0])
  })

  it('lists features whose state changes geometry, and draws them with their current state', async () => {
    const { processor, process } = await createProcessor(baseStyle(), { featureStates: [[roadKey, { selected: true }]], featureStateVersion: 5 })
    const wide = await process()

    expect(wide.rebuildFeatureKeys).toEqual([roadKey])
    expect(wide.featureStateVersion).toBe(5)
    processor.applyFeatureStates([{ key: roadKey, state: { selected: false } }])
    const narrow = await process()

    expect(narrow.featureStateVersion).toBe(6)
    expect(narrow.shapes!.positions.length).toBe(wide.shapes!.positions.length) // same vertices, narrower band
    const height = (bucket: TileBucket) => {
      const ys = [...bucket.shapes!.positions].filter((_value, index) => index % 2 === 1 && bucket.shapes!.colors[(index - 1) * 2 + 1] === 255)

      return Math.max(...ys) - Math.min(...ys)
    }

    expect(height(wide)).toBeGreaterThan(height(narrow) * 3)
  })

  it('reads feature ids from a property with promoteId', async () => {
    const style = baseStyle()

    ;(style.sources.base as Record<string, unknown>).promoteId = { buildings: 'ref' }
    const { process } = await createProcessor(style)

    expect((await process()).featureStateKeys).toEqual([featureKey('base', 'buildings', 'b-7')])
  })

  it('bakes the colour once the slot table is full', () => {
    const table = new FeatureColorTable()

    ;(table as unknown as { slots: unknown[] }).slots.length = 1024 * 1024
    expect(table.allocate('feature', 'slot', () => [1, 2, 3, 4], {})).toBe(0)
  })
})

describe('style documents', () => {
  it('checks commands against the document and states the fix', () => {
    const document = copyStyleDocument(baseStyle())

    expect(() => applyStyleCommand(document, { command: 'setPaintProperty', args: ['nope', 'fill-color', 'red'] })).toThrow(/no layer "nope".*addLayer/)
    expect(() => applyStyleCommand(document, { command: 'addLayer', args: [{ id: 'roads', type: 'line', source: 'base' }, undefined] })).toThrow(
      /already exists/,
    )
    expect(() => applyStyleCommand(document, { command: 'addLayer', args: [{ id: 'x', type: 'line', source: 'missing' }, undefined] })).toThrow(/addSource/)
    expect(() => applyStyleCommand(document, { command: 'removeSource', args: ['base'] })).toThrow(/"buildings", "roads" still read source "base"; removeLayer/)
    applyStyleCommand(document, { command: 'addLayer', args: [{ id: 'x', type: 'background' }, 'roads'] })
    expect(document.layers.map(layer => layer.id)).toEqual(['background', 'buildings', 'x', 'roads', 'parks'])
    applyStyleCommand(document, { command: 'moveLayer', args: ['x', undefined] })
    expect(document.layers.at(-1)!.id).toBe('x')
  })

  it('never edits the style object the app passed', () => {
    const style = baseStyle()
    const document = copyStyleDocument(style)

    applyStyleCommand(document, { command: 'setPaintProperty', args: ['roads', 'line-color', '#123456'] })
    expect(style.layers[2]!.paint).toEqual(baseStyle().layers[2]!.paint)
  })
})

describe('MapStyle (1 of 5)', () => {
  it('keeps changes made before load, applies them once loaded and reports those that fail', async () => {
    const mapStyle = new MapStyle({ style: baseStyle(), baseUrl: 'https://maps.test/' })
    const errors: Error[] = []

    mapStyle.addEventListener('error', ({ error }) => errors.push(error))
    mapStyle.setPaintProperty('roads', 'line-color', '#ffffff')
    mapStyle.removeLayer('nope')
    mapStyle.setGlobalStateProperty('highlight', 'parks')
    mapStyle.setFeatureState({ source: 'base', sourceLayer: 'buildings', id: 7 }, { hover: true })
    await mapStyle.load()
    await microtask()
    const snapshot = mapStyle.snapshot()

    expect(snapshot.style.layers[2]!.paint!['line-color']).toBe('#ffffff')
    expect(snapshot.globalState).toEqual({ highlight: 'parks' })
    expect(snapshot.featureStates).toEqual([[featureKey('base', 'buildings', 7), { hover: true }]])
    expect(errors.map(error => error.message)).toEqual([expect.stringMatching(/no layer "nope"/)])
  })

  it('batches changes per microtask, numbered, and throws on a bad change once loaded', async () => {
    const { mapStyle, changes } = await loadedStyle()

    await microtask()
    changes.length = 0
    mapStyle.setPaintProperty('roads', 'line-color', '#ffffff')
    mapStyle.setLayerVisibility('parks', false)
    expect(() => mapStyle.setFilter('nope', null)).toThrow(/no layer "nope"/)
    expect(changes).toEqual([])
    await microtask()
    expect(changes.map(change => change.sequence)).toEqual([mapStyle.sequence - 1, mapStyle.sequence])
    expect(mapStyle.getLayoutProperty('parks', 'visibility')).toBe('none')
  })
})

describe('MapStyle (2 of 5)', () => {
  it('merges and removes feature-state as MapLibre does, and checks the feature', async () => {
    const { mapStyle, changes } = await loadedStyle()
    const building = { source: 'base', sourceLayer: 'buildings', id: 7 }

    mapStyle.setFeatureState(building, { hover: true })
    mapStyle.setFeatureState(building, { selected: 1 })
    mapStyle.setFeatureState(building, { selected: 1 }) // no change, nothing sent
    expect(mapStyle.getFeatureState({ ...building, id: '7' })).toEqual({ hover: true, selected: 1 })
    mapStyle.removeFeatureState(building, 'hover')
    expect(mapStyle.getFeatureState(building)).toEqual({ selected: 1 })
    mapStyle.setFeatureState({ ...building, id: 8 }, { hover: true })
    mapStyle.removeFeatureState({ source: 'base', sourceLayer: 'buildings' })
    expect(mapStyle.getFeatureState(building)).toEqual({})
    expect(() => mapStyle.setFeatureState({ source: 'base', id: 1 }, {})).toThrow(/sourceLayer/)
    expect(() => mapStyle.setFeatureState({ source: 'nope', sourceLayer: 'x', id: 1 }, {})).toThrow(/no source "nope"/)
    await microtask()
    const states = changes.flatMap(({ change }) => (change.type === 'featureState' ? [[change.key.split('\u001F')[2], change.state]] : []))

    expect(states).toEqual([
      ['7', { hover: true }],
      ['7', { hover: true, selected: 1 }],
      ['7', { selected: 1 }],
      ['8', { hover: true }],
      ['7', null],
      ['8', null],
    ])
  })

  it('diffs setStyle into commands, keeping StyleLayer layers, and reloads for changes commands cannot express', async () => {
    const { mapStyle, changes, commands } = await loadedStyle()
    const highlight = new StyleLayer({
      id: 'highlight',
      type: 'line',
      source: 'base',
      sourceLayer: 'roads',
      paint: { 'line-color': '#ff00ff' },
      beforeId: 'parks',
    })

    highlight.addTo({ getMapStyle: () => mapStyle })
    await microtask()
    changes.length = 0
    const next = baseStyle()

    next.layers[2]!.paint!['line-color'] = '#ffffff'
    await mapStyle.setStyle(next)
    await microtask()
    expect(commands()).toEqual([{ command: 'setPaintProperty', args: ['roads', 'line-color', '#ffffff'] }])
    expect(mapStyle.getLayerIds()).toEqual(['background', 'buildings', 'roads', 'highlight', 'parks'])
    changes.length = 0
    await mapStyle.setStyle({ ...next, glyphs: 'https://fonts.test/{fontstack}/{range}.pbf' })
    await microtask()
    expect(changes.map(({ change }) => change.type)).toEqual(['reload'])
    expect(mapStyle.getStyle()!.glyphs).toBe('https://fonts.test/{fontstack}/{range}.pbf')
    expect(mapStyle.getLayerIds()).toContain('highlight')
  })
})
