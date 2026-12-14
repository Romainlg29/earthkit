import { describe, expect, it } from 'vitest'

import { MapStyleSource } from '../src/core/sources.js'
import { bucketKey } from '../src/vector/MapStyleOverlay.js'
import { baseStyle, microtask, createSettledOverlay, TILES } from './helpers/styleFixtures.js'
import { farAway, tileCenter } from './helpers/overlayFixtures.js'

describe('MapStyleOverlay style changes', () => {
  it('redraws only the regions drawing a feature whose slot colour changed, without processing tiles', async () => {
    const { mapStyle, overlay } = await createSettledOverlay()

    // Feature keys are opaque to the overlay: emit one directly, as setFeatureState would
    ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: 'hot', state: { hover: true } })
    await overlay.settle()
    expect(overlay.sentStates).toEqual([[{ key: 'hot', state: { hover: true } }]])
    expect(overlay.processed).toEqual([])
    expect(overlay.drawnRegions).toEqual([tileCenter.join('_')])
  })

  it('processes again the tiles of a feature whose state changes geometry', async () => {
    const { mapStyle, overlay } = await createSettledOverlay()

    ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: 'wide', state: { selected: true } })
    await overlay.settle()
    expect(overlay.processed).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 3, z: 2, zoom: 2 })])
    expect(overlay.drawnRegions).toEqual([farAway.join('_')])
  })

  it('forgets feature-state changes that no tile in flight can have missed', async () => {
    const { mapStyle, overlay } = await createSettledOverlay()

    for (let id = 0; id < 50; id++) {
      ;(mapStyle as unknown as { emit(change: object): void }).emit({ type: 'featureState', key: `feature ${id}`, state: { hover: true } })
    }

    await overlay.settle()
    expect((overlay as unknown as { featureStateChangedAt: Map<string, number> }).featureStateChangedAt.size).toBe(0)
  })

  it('sends a burst of style changes as one message and processes again only the rebuilt source', async () => {
    const { mapStyle, overlay } = await createSettledOverlay()

    mapStyle.addLayer({ id: 'roads', type: 'line', source: 'other', 'source-layer': 'roads' })
    mapStyle.setPaintProperty('roads', 'line-color', '#ff0000')
    overlay.rebuiltSources = ['other']
    await overlay.settle()
    expect(overlay.sentCommands).toHaveLength(1)
    expect(overlay.sentCommands[0]!.map(command => command.command)).toEqual(['addLayer', 'setPaintProperty'])
    expect(overlay.processed.every(key => key.endsWith('/other'))).toBe(true)
    expect(overlay.processed.length).toBeGreaterThan(0)
    expect(new Set(overlay.drawnRegions)).toEqual(new Set([tileCenter.join('_'), farAway.join('_')]))
  })
})

describe('MapStyleSource style API', () => {
  it('shares one style model between its overlays and forwards events', async () => {
    const source = new MapStyleSource({ style: baseStyle(), baseUrl: 'https://maps.test/' })
    const first = source.createOverlay({ opacity: 1 })
    const second = source.createOverlay({ opacity: 1 })

    expect(first.mapStyle).toBe(second.mapStyle)
    const events: string[] = []

    source.addEventListener('styledata', () => events.push('styledata'))
    source.addEventListener('sourcedata', ({ sourceId, change }) => events.push(`${change} ${sourceId}`))
    source.setPaintProperty('roads', 'line-color', '#ffffff') // before load: kept
    await source.getMapStyle().load()
    source.addSource('extra', { type: 'vector', tiles: [TILES] })
    await microtask()
    expect(source.getPaintProperty('roads', 'line-color')).toBe('#ffffff')
    expect(source.getSource('extra')).toEqual({ type: 'vector', tiles: [TILES] })
    expect(events).toEqual(['styledata', 'styledata', 'add extra'])
    first.dispose()
    second.dispose()
  })
})
