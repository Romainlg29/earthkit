import { WGS84_ELLIPSOID } from '3d-tiles-renderer/three'
import { describe, expect, it, vi } from 'vitest'

import { QuantizedMeshSource } from '../src/core/sources.js'
import { Terrain } from '../src/core/Terrain.js'
import { ImageOverlayPlugin } from '../src/tiles/ImageOverlayPlugin.js'
import { FakeSplitWorker } from './helpers/splitWorkerFake.js'
import { gridTile, splitTile } from './helpers/tileSplitFixtures.js'

/** The upstream state a split and a tile's disposal read, as a loaded tile leaves it. */
interface PluginState {
  tiles: { surface: object; dispatchEvent(event: { type: string }): void } | null
  overlayInfo: Map<object, { tileInfo: Map<object, object> }>
  splits: { run(): boolean }
  processQueue: { removeByFilter(filter: unknown): void } | null
}

/** A plugin with one overlay that wants the tile split, its splits deferred (the first view has loaded). */
const pluginWith = (createTileSplitWorker: (() => Worker) | null) => {
  const plugin = new ImageOverlayPlugin({ createTileSplitWorker })
  const state = plugin as unknown as PluginState
  const fixture = gridTile(8)
  const tile = splitTile(fixture.region)
  const overlay = { frame: null, shouldSplit: () => true, releaseTexture: () => {} }
  const dispatchEvent = vi.fn()

  state.tiles = { surface: WGS84_ELLIPSOID, dispatchEvent }
  state.processQueue = { removeByFilter: () => {} }
  state.overlayInfo.set(overlay, { tileInfo: new Map([[tile, { target: {}, range: null, meshInfo: new Map() }]]) })
  plugin.deferSplits()

  return { plugin, state, tile, scene: fixture.scene, dispatchEvent }
}

describe('ImageOverlayPlugin with the split worker', () => {
  it('counts a split in the worker as pending, and gives the tile its children when it lands', () => {
    const worker = new FakeSplitWorker()
    const { plugin, state, tile, scene, dispatchEvent } = pluginWith(() => worker as unknown as Worker)

    void plugin.expandVirtualChildren(scene, tile)
    expect(plugin.splitsPending).toBe(1)
    state.splits.run()
    // Waiting no longer, but still pending: the terrain is not idle while the worker clips.
    expect([worker.inbox.length, plugin.splitsPending]).toEqual([1, 1])
    dispatchEvent.mockClear()
    worker.deliver()
    expect([tile.children.length, plugin.splitsPending]).toEqual([4, 0])
    expect(dispatchEvent).toHaveBeenCalledWith({ type: 'needs-update' })
  })

  it('drops the split of a tile disposed while the worker clipped it', () => {
    const worker = new FakeSplitWorker()
    const { plugin, state, tile, scene } = pluginWith(() => worker as unknown as Worker)

    void plugin.expandVirtualChildren(scene, tile)
    state.splits.run()
    plugin.disposeTile(tile)
    expect(plugin.splitsPending).toBe(0)
    worker.deliver()
    expect(tile.children).toHaveLength(0)
  })

  it('splits a tile again when it is asked to while the worker clips it, and gives it the newer children once', () => {
    const worker = new FakeSplitWorker()
    const { plugin, state, tile, scene } = pluginWith(() => worker as unknown as Worker)

    void plugin.expandVirtualChildren(scene, tile)
    state.splits.run()
    void plugin.expandVirtualChildren(scene, tile)
    state.splits.run()
    expect([worker.inbox.length, plugin.splitsPending]).toEqual([2, 1])
    worker.deliver()
    expect(tile.children).toHaveLength(0)
    worker.deliver()
    expect([tile.children.length, plugin.splitsPending]).toEqual([4, 0])
  })
})

describe('ImageOverlayPlugin without the split worker', () => {
  it('splits on the main thread with no worker, and warns when the worker cannot start', () => {
    const quiet = pluginWith(null)

    void quiet.plugin.expandVirtualChildren(quiet.scene, quiet.tile)
    quiet.state.splits.run()
    expect(quiet.tile.children).toHaveLength(4)

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = pluginWith(() => {
      throw new Error('no workers here')
    })

    void broken.plugin.expandVirtualChildren(broken.scene, broken.tile)
    broken.state.splits.run()
    expect([broken.tile.children.length, broken.plugin.splitsPending]).toEqual([4, 0])
    expect(warning).toHaveBeenCalledOnce()
    expect(String(warning.mock.calls[0]![0])).toContain('createTileSplitWorker')
    warning.mockRestore()
  })

  it('splits on the main thread once an answer cannot be read', () => {
    const worker = new FakeSplitWorker()
    const { plugin, state, tile, scene } = pluginWith(() => worker as unknown as Worker)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})

    void plugin.expandVirtualChildren(scene, tile)
    state.splits.run()
    worker.onmessageerror!()
    expect([tile.children.length, plugin.splitsPending, worker.terminated]).toEqual([4, 0, true])
    expect(String(warning.mock.calls[0]![0])).toContain('could not be read')
    warning.mockRestore()
  })
})

describe('Terrain.loading', () => {
  it('stays true while a tile waits for its split, in the worker too', () => {
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://t.test/' })], createTileSplitWorker: null })
    const tiles = terrain.tiles as unknown as { rootLoadingState: number; isLoading: boolean }
    const pending = vi.spyOn(terrain.overlays, 'splitsPending', 'get').mockReturnValue(0)

    // The root loaded, nothing downloading, parsing or waiting for an update.
    tiles.rootLoadingState = 3
    tiles.isLoading = false
    ;(terrain as unknown as { updateRequested: boolean }).updateRequested = false
    expect(terrain.loading).toBe(false)
    pending.mockReturnValue(1)
    expect(terrain.loading).toBe(true)
    terrain.dispose()
  })
})
