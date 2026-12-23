import { Object3D, type Texture } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FailedTextureRetry } from '../src/tiles/imagery/FailedTextureRetry.js'
import { ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import { XYZImageryOverlay } from '../src/tiles/imagery/XYZImageryOverlay.js'
import { ImageOverlayPlugin } from '../src/tiles/ImageOverlayPlugin.js'
import { fakeRenderer } from './helpers/overlayFixtures.js'

interface Info {
  range: number[] | null
  failed: boolean
  target: Texture | null
}

/** Two parts of one source tile: two terrain tiles that share it. */
const LEFT = [0, 0, 0.25, 0.5]
const RIGHT = [0.25, 0, 0.5, 0.5]
/** A part of two source tiles, side by side. */
const BOTH = [0.25, 0, 0.75, 0.5]
/** A part of another source tile. */
const OTHER = [0.5, 0, 0.75, 0.5]

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  vi.stubGlobal('ImageBitmap', vi.fn())
  vi.stubGlobal('createImageBitmap', (blob: Blob) => {
    return blob.size === 0 ? Promise.reject(new DOMException('no picture', 'InvalidStateError')) : Promise.resolve({ width: 256, height: 256 })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Terrain tiles over a real imagery overlay, whose server answers with `statuses` in turn, then 200. */
const setUp = async (statuses: Array<number | Promise<number>>) => {
  const requests: number[] = []
  const overlay = new XYZImageryOverlay({ url: 'https://maps.test/{z}/{x}/{y}.png', levels: 2, projection: 'EPSG:3857' })
  const textures = overlay as unknown as { setResolution(pixels: number): void; lockTexture(range: number[]): Promise<Texture> | Texture }

  overlay.compositor = new ImageryCompositor({ budgetMilliseconds: Infinity })
  overlay.fetch = async (_url, options) => {
    requests.push(Date.now())
    const status = (await statuses.shift()) ?? 200

    options?.signal?.throwIfAborted()

    return new Response(status === 200 ? 'picture' : null, { status })
  }

  await overlay._init()
  textures.setResolution(256)
  const tileInfo = new Map<object, Info>()
  const updated: object[] = []
  const host = {
    overlays: [overlay],
    overlayInfo: new Map([[overlay as object, { tileInfo }]]),
    tileControllers: new Map<object, AbortController>(),
    tiles: { visibleTiles: new Set<object>() },
    // As upstream: never rejects, and reports a failure.
    _fetchTileOverlayTexture: async (tile: object, _overlay: object, info: Info) => {
      try {
        info.target = (await overlay.getTexture(info.range as never)) as Texture
      } catch (error) {
        info.failed = true
        retry.report(tile, overlay, error)
      }
    },
  }
  const retry = new FailedTextureRetry(host as never, tile => void updated.push(tile))
  const lock = (range: number[]): void => void Promise.resolve(textures.lockTexture(range)).catch(() => {})
  const addTile = (range: number[]): { tile: object; info: Info } => {
    const tile = {}
    const info: Info = { range, failed: false, target: null }

    tileInfo.set(tile, info)
    host.tileControllers.set(tile, new AbortController())
    lock(range)
    void host._fetchTileOverlayTexture(tile, overlay, info)

    return { tile, info }
  }
  /** Lets time pass, drawing a compositor frame every 50 ms. */
  const pass = async (milliseconds: number): Promise<void> => {
    for (let passed = 0; passed < milliseconds; passed += 50) {
      await vi.advanceTimersByTimeAsync(50)
      overlay.compositor!.render(fakeRenderer())
    }
  }

  return { overlay, requests, retry, host, tileInfo, updated, lock, addTile, pass }
}

describe('FailedTextureRetry', () => {
  it('asks again for a source tile two ground textures share, until it arrives, then shows both', async () => {
    const { requests, updated, addTile, pass } = await setUp([503, 503])
    const left = addTile(LEFT)
    const right = addTile(RIGHT)

    await pass(100)
    expect(left.info.failed && right.info.failed).toBe(true)
    await pass(4000)
    expect(requests).toHaveLength(3)
    expect(requests[1]).toBeGreaterThanOrEqual(500)
    expect(requests[2]! - requests[1]!).toBeGreaterThanOrEqual(2000)
    expect(left.info.failed || right.info.failed).toBe(false)
    expect(left.info.target).not.toBeNull()
    expect(left.info.range).toEqual(LEFT)
    expect(updated).toEqual([left.tile, right.tile])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never asks again for a tile the server does not have, also when others are asked for again', async () => {
    const { requests, updated, addTile, pass } = await setUp([404, 503])

    addTile(LEFT)
    await pass(100)
    expect(vi.getTimerCount()).toBe(0)
    const other = addTile(OTHER)

    await pass(1000)
    expect(requests).toHaveLength(3)
    expect(updated).toEqual([other.tile])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not held back by a terrain tile that failed itself while it locked the same source tile', async () => {
    const { requests, updated, tileInfo, host, lock, addTile, pass } = await setUp([503])
    const left = addTile(LEFT)
    const failed = { internal: { loadingState: -1 } }
    const info: Info = { range: RIGHT, failed: false, target: null }

    tileInfo.set(failed, info)
    host.tileControllers.set(failed, new AbortController())
    lock(RIGHT)
    await pass(1000)
    expect(requests).toHaveLength(2)
    expect(updated).toEqual([left.tile])
    expect(info.range).toBeNull()
  })
})

describe('FailedTextureRetry, over several source tiles', () => {
  it('asks only for the source tiles that failed, not for those that arrived, still load or do not exist', async () => {
    const { requests, updated, addTile, pass, overlay } = await setUp([200, 503])
    const both = addTile(BOTH)

    await pass(1000)
    expect(requests).toHaveLength(3)
    expect(updated).toEqual([both.tile])
    // Nothing holds them but the texture.
    ;(overlay as unknown as { releaseTexture(range: number[]): void }).releaseTexture(BOTH)
    await pass(50)
    expect(Object.keys((overlay.imageSource as unknown as { cache: object }).cache)).toEqual([])

    const arrivesLater = new Promise<number>(resolve => {
      setTimeout(() => resolve(200), 800)
    })
    const slow = await setUp([503, arrivesLater])
    const late = slow.addTile(BOTH)

    await slow.pass(1500)
    expect(slow.requests).toHaveLength(3)
    expect(slow.updated).toEqual([late.tile])

    const mixed = await setUp([503, 404])

    mixed.addTile(BOTH)
    await mixed.pass(100_000)
    expect(mixed.requests).toHaveLength(3)
    expect(mixed.updated).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('FailedTextureRetry, when it stops', () => {
  it('gives up on a server that stays down, and starts again when another tile fails', async () => {
    const { requests, addTile, pass } = await setUp(Array.from({ length: 100 }, () => 503))

    addTile(LEFT)
    await pass(300_000)
    expect(requests).toHaveLength(7)
    expect(vi.getTimerCount()).toBe(0)

    addTile(RIGHT)
    await pass(1000)
    expect(requests).toHaveLength(8)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('locks nothing for a tile that left before the next try, and stops once disposed', async () => {
    const { requests, retry, host, tileInfo, addTile, pass } = await setUp([503, 503])
    const { tile } = addTile(LEFT)

    await pass(100)
    host.tileControllers.get(tile)!.abort()
    host.tileControllers.delete(tile)
    tileInfo.delete(tile)
    await pass(1000)
    expect(requests).toHaveLength(1)

    addTile(RIGHT)
    await pass(100)
    retry.dispose()
    await pass(1000)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('ImageOverlayPlugin', () => {
  it('asks again after a failed overlay texture, not after a failed terrain tile', () => {
    const listeners = new Map<string, (event: object) => void>()
    const tiles = {
      forEachLoadedModel: () => {},
      addEventListener: (type: string, listener: (event: object) => void) => void listeners.set(type, listener),
      removeEventListener: (type: string) => void listeners.delete(type),
      dispatchEvent: () => {},
      recalculateBytesUsed: () => {},
    }
    const plugin = new ImageOverlayPlugin()

    plugin.init(tiles)
    listeners.get('load-error')!({ tile: {}, error: new Error('terrain') })
    expect(vi.getTimerCount()).toBe(0)
    listeners.get('load-error')!({ tile: {}, overlay: {}, error: new Error('imagery') })
    expect(vi.getTimerCount()).toBe(1)

    const expand = vi.spyOn(plugin, 'expandVirtualChildren').mockResolvedValue()
    const tile = { engineData: { scene: new Object3D() } }

    plugin['showRestored'](tile)
    expect(expand).toHaveBeenCalledWith(tile.engineData.scene, tile)
    plugin.dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(listeners.has('load-error')).toBe(false)
  })
})
