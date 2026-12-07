import { describe, expect, it } from 'vitest'
import { MeshBasicMaterial } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { compileInBackground, compilesInBackground, enableBackgroundCompilation } from '../src/core/backgroundCompilation.js'

function fakeRenderer(): { renderer: WebGPURenderer; calls: (unknown[] | null)[] } {
  const calls: (unknown[] | null)[] = []
  const pipelines = {
    getForRender(_renderObject: unknown, promises: unknown[] | null = null): string {
      calls.push(promises)
      promises?.push(Promise.resolve())
      return 'pipeline'
    },
  }
  return { renderer: { _pipelines: pipelines } as unknown as WebGPURenderer, calls }
}

describe('background compilation', () => {
  it('waits for the renderer to be initialised', () => {
    expect(enableBackgroundCompilation({} as WebGPURenderer)).toBe(false)
  })

  it('creates the pipelines of marked materials asynchronously and leaves the others as they were', () => {
    const { renderer, calls } = fakeRenderer()
    const marked = new MeshBasicMaterial()
    const plain = new MeshBasicMaterial()
    compileInBackground(marked)
    expect(compilesInBackground(marked)).toBe(true)
    expect(compilesInBackground(plain)).toBe(false)
    expect(enableBackgroundCompilation(renderer)).toBe(true)
    expect(enableBackgroundCompilation(renderer)).toBe(true)
    const pipelines = (renderer as unknown as { _pipelines: { getForRender(object: unknown, promises?: unknown[] | null): string } })._pipelines
    expect(pipelines.getForRender({ material: marked })).toBe('pipeline')
    expect(pipelines.getForRender({ material: plain })).toBe('pipeline')
    expect(pipelines.getForRender({ material: null })).toBe('pipeline')
    const compileAsyncPromises: unknown[] = []
    pipelines.getForRender({ material: marked }, compileAsyncPromises)
    expect(calls[0]).not.toBeNull()
    expect(calls[1]).toBeNull()
    expect(calls[2]).toBeNull()
    // compileAsync keeps its own list, so it still waits for the pipeline; wrapped once, not twice.
    expect(calls[3]).toBe(compileAsyncPromises)
    expect(compileAsyncPromises).toHaveLength(1)
    expect(calls).toHaveLength(4)
  })
})
