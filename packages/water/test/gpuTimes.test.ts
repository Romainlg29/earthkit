import type { ComputeNode, WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { computeGroupMilliseconds, tracksGpuTimestamps, WATER_GPU_TIME_RESOLVE_FRAMES } from '../src/gpuTimes.js'
import { Water } from '../src/Water.js'

const rendererWith = (timestamps: Map<string, number> | null, trackTimestamp = true): WebGPURenderer => {
  return { backend: { trackTimestamp, timestampQueryPool: { compute: timestamps === null ? null : { timestamps } } } } as unknown as WebGPURenderer
}

const node = (id: number) => ({ id }) as unknown as ComputeNode

/** Waits for the promises the GPU timing resolves. */
const flush = () =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

describe('GPU times', () => {
  it('reads a compute group from the last frame that ran it, summing its runs in that frame', () => {
    const timestamps = new Map([
      ['c:0:5,6,7:f10', 0.4],
      ['c:1:12:f10', 0.5],
      ['c:0:5,6,7:f11', 0.3],
      ['c:2:12:f11', 0.02],
      ['c:3:12:f11', 0.03],
      // Another group whose ids end with the same digits, and a render pass: neither is the probe's.
      ['c:4:2,12:f11', 9],
      ['r:0:12:f11', 9],
    ])
    const renderer = rendererWith(timestamps)

    expect(computeGroupMilliseconds(renderer, [node(5), node(6), node(7)])).toBeCloseTo(0.3)
    expect(computeGroupMilliseconds(renderer, node(12))).toBeCloseTo(0.05)
    expect(computeGroupMilliseconds(renderer, [node(8)])).toBeNull()
  })

  it('knows nothing without timestamp tracking', () => {
    expect(tracksGpuTimestamps(rendererWith(null, false))).toBe(false)
    expect(tracksGpuTimestamps(rendererWith(new Map()))).toBe(true)
    expect(computeGroupMilliseconds(rendererWith(null), node(1))).toBeNull()
    expect(computeGroupMilliseconds({} as WebGPURenderer, node(1))).toBeNull()
  })
})

describe('GPU times of the depth cache', () => {
  it("reads the depth cache back every few frames, only when the renderer records timestamps, and keeps a pass's last time", async () => {
    const water = new Water()
    const depthCache = water.waveMesh.ground.computeNodes.map(kernel => kernel.id).join(',')
    const timestamps = new Map<string, number>()
    let resolves = 0
    const renderer = rendererWith(timestamps)

    Object.assign(renderer, {
      resolveTimestampsAsync: (type: string) => {
        expect(type).toBe('compute')
        resolves++
        timestamps.clear()
        if (resolves === 1) timestamps.set(`c:0:${depthCache}:f3`, 1.25)

        return Promise.resolve(1.25)
      },
    })
    const measure = (times: number) => {
      for (let frame = 0; frame < times; frame++) (water as unknown as { gpuTimer: { measure(renderer: WebGPURenderer): void } }).gpuTimer.measure(renderer)
    }

    measure(WATER_GPU_TIME_RESOLVE_FRAMES - 1)
    expect(resolves).toBe(0)
    measure(1)
    await flush()
    expect(resolves).toBe(1)
    expect(water.gpuTimes.depthCacheMilliseconds).toBe(1.25)
    expect(water.gpuTimes.waveFieldMilliseconds).toBeNull()
    // Not redrawn since: it keeps its last time.
    measure(WATER_GPU_TIME_RESOLVE_FRAMES)
    await flush()
    expect(resolves).toBe(2)
    expect(water.gpuTimes.depthCacheMilliseconds).toBe(1.25)
    // Without timestamps, it never asks (three would warn).
    const untracked = rendererWith(null, false)
    let asked = 0

    Object.assign(untracked, {
      resolveTimestampsAsync: () => {
        asked++

        return Promise.resolve()
      },
    })
    for (let frame = 0; frame < 2 * WATER_GPU_TIME_RESOLVE_FRAMES; frame++) {
      ;(water as unknown as { gpuTimer: { measure(renderer: WebGPURenderer): void } }).gpuTimer.measure(untracked)
    }

    expect(asked).toBe(0)
    water.dispose()
  })
})
