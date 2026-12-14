import { describe, expect, it, vi } from 'vitest'

import { FeatureColorTable, featureKey } from '../src/vector/worker/featureState.js'
import { applyStyleCommand, copyStyleDocument, type StyleDocumentLayer } from '../src/vector/worker/styleDocument.js'
import type { TileBucket } from '../src/vector/worker/types.js'
import { bakedColors, baseStyle, createProcessor } from './helpers/styleFixtures.js'

describe('style commands in the worker, paint, background and visibility', () => {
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

describe('style commands in the worker, layers and runtime sources', () => {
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

describe('style commands in the worker, failures and global-state', () => {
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
