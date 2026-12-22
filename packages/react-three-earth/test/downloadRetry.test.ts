import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDownloadRetry } from '../src/core/downloadRetry.js'
import { XYZImageryOverlay } from '../src/tiles/imagery/XYZImageryOverlay.js'
import { TestOverlay } from './helpers/invalidateHelpers.js'
import { tileCenter } from './helpers/overlayFixtures.js'

beforeEach(() => void vi.useFakeTimers({ now: 0 }))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A download whose first `failures` tries fail; `tries` notes when each was made. */
const createDownload = (failures: number) => {
  const tries: number[] = []
  const download = (): Promise<string> => {
    tries.push(Date.now())

    return tries.length <= failures ? Promise.reject(new Error(`failed ${tries.length}`)) : Promise.resolve('tile')
  }

  return { tries, download }
}

describe('createDownloadRetry', () => {
  it('asks again for a download that failed, three times at most', async () => {
    const retry = createDownloadRetry()
    const recovering = createDownload(3)
    const recovered = retry(recovering.download)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(await recovered).toBe('tile')
    expect(recovering.tries).toEqual([0, 500, 2500, 7500])

    const failing = createDownload(Infinity)
    const failed = expect(retry(failing.download)).rejects.toThrow('failed 4')

    await vi.advanceTimersByTimeAsync(60_000)
    await failed
    expect(failing.tries).toHaveLength(4)
  })

  it('stops as soon as the signal aborts, while waiting and while downloading', async () => {
    const retry = createDownloadRetry()
    const waiting = new AbortController()
    const { tries, download } = createDownload(Infinity)
    const stopped = expect(retry(download, waiting.signal)).rejects.toThrow('released')

    await vi.advanceTimersByTimeAsync(100)
    waiting.abort(new Error('released'))
    await stopped
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tries).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)

    const downloading = new AbortController()
    const aborted = retry(() => {
      downloading.abort(new Error('left'))

      return Promise.reject(new Error('failed'))
    }, downloading.signal)

    await expect(aborted).rejects.toThrow('left')
  })

  it('tries each download once while the server is down, and waits for it again once one succeeds', async () => {
    const retry = createDownloadRetry()
    const down = Array.from({ length: 8 }, () => expect(retry(createDownload(Infinity).download)).rejects.toThrow('failed'))

    await vi.advanceTimersByTimeAsync(7500)
    await Promise.all(down)
    const once = createDownload(Infinity)

    await expect(retry(once.download)).rejects.toThrow('failed 1')
    expect(once.tries).toHaveLength(1)

    expect(await retry(createDownload(0).download)).toBe('tile')
    const again = createDownload(1)
    const recovered = retry(again.download)

    await vi.advanceTimersByTimeAsync(500)
    expect(await recovered).toBe('tile')
  })
})

describe('ground tiles whose download fails', () => {
  it('are asked for again before their region of a map style is drawn', async () => {
    const overlay = new TestOverlay()
    const drawnAfter = async (milliseconds: number): Promise<number> => {
      await vi.advanceTimersByTimeAsync(milliseconds)
      const settled = overlay.settle()

      await vi.advanceTimersByTimeAsync(50)
      await settled

      return overlay.draws.length
    }

    overlay.failures = 3
    const locked = overlay.lockTexture(tileCenter)

    expect(await drawnAfter(400)).toBe(0)
    expect(await drawnAfter(100)).toBe(1)
    await expect(locked).resolves.toBeDefined()
  })

  it('are asked for again when an imagery server fails, not when it has no such tile', async () => {
    const statuses = [503, 429, 200]
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: statuses.shift() ?? 404 })))

    const overlay = new XYZImageryOverlay({ url: 'https://maps.test/{z}/{x}/{y}.png', levels: 18 })

    overlay.fetch = fetch
    await overlay._init()
    const { fetchData } = (overlay as unknown as { imageSource: { fetchData: (url: string, options: RequestInit) => Promise<Response> } }).imageSource
    const signal = new AbortController().signal
    const arrived = fetchData('https://maps.test/1/0/0.png', { signal })

    await vi.advanceTimersByTimeAsync(3000)
    expect((await arrived).status).toBe(200)
    expect(fetch).toHaveBeenCalledTimes(3)

    const missing = fetchData('https://maps.test/1/0/1.png', { signal })

    await vi.advanceTimersByTimeAsync(60_000)
    expect((await missing).status).toBe(404)
    expect(fetch).toHaveBeenCalledTimes(4)
  })
})
