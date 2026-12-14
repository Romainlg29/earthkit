import { describe, expect, it, vi } from 'vitest'
import type { ComputeNode, WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from '../src/waves/computeCompilation.js'

/** A WebGPU stand-in whose compiles settle when told. */
const renderer = () => {
  const finishes: { resolve: () => void; reject: () => void }[] = []
  const value = {
    backend: { isWebGPUBackend: true },
    compileComputeAsync: () =>
      new Promise<void>((resolve, reject) => {
        finishes.push({ resolve, reject })
      }),
  } as unknown as WebGPURenderer

  return { renderer: value, finishes }
}

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })
const group = [{}, {}] as unknown as ComputeNode[]

describe('ComputeCompilation', () => {
  it('answers false while the group compiles and true once it did, compiling it once', async () => {
    const { renderer: webGpuRenderer, finishes } = renderer()
    const onStart = vi.fn()
    const onReady = vi.fn()
    const compilation = new ComputeCompilation({ onStart, onReady })

    expect(compilation.ready(webGpuRenderer, group)).toBe(false)
    expect(compilation.ready(webGpuRenderer, group)).toBe(false)
    expect(finishes).toHaveLength(1)
    expect(onStart).toHaveBeenCalledTimes(1)
    finishes[0]!.resolve()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(compilation.ready(webGpuRenderer, group)).toBe(true)
  })

  it('stays not ready after a failed compile, so the group is never dispatched', async () => {
    const { renderer: webGpuRenderer, finishes } = renderer()
    const compilation = new ComputeCompilation()

    compilation.ready(webGpuRenderer, group)
    finishes[0]!.reject()
    await settle()
    expect(compilation.ready(webGpuRenderer, group)).toBe(false)
  })

  it('defers a disposal until every compilation running settled, a replaced group included', async () => {
    const { renderer: webGpuRenderer, finishes } = renderer()
    const compilation = new ComputeCompilation()
    const disposed = vi.fn()

    compilation.afterCompile(disposed)
    expect(disposed).toHaveBeenCalledTimes(1)
    compilation.ready(webGpuRenderer, group)
    compilation.reset()
    compilation.afterCompile(disposed)
    await settle()
    expect(disposed).toHaveBeenCalledTimes(1)
    finishes[0]!.resolve()
    await settle()
    expect(disposed).toHaveBeenCalledTimes(2)
    // The replaced group's settling readies nothing.
    expect(compilation.ready(webGpuRenderer, [{}] as unknown as ComputeNode[])).toBe(false)
  })

  it('is ready at once off WebGPU', () => {
    const compilation = new ComputeCompilation()

    expect(compilation.ready({ backend: { isWebGLBackend: true } } as unknown as WebGPURenderer, group)).toBe(true)
  })
})
