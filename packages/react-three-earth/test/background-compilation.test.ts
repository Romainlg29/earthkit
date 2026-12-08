import { describe, expect, it, vi } from 'vitest'
import { MeshBasicMaterial, type Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { compileInBackground, compilesInBackground, enableBackgroundCompilation } from '../src/core/backgroundCompilation.js'

interface FakeRenderObject {
  material: Material | null
}

/** A stand-in for three's pipelines: the first request of a material creates its pipeline, asynchronously when given promises. */
function fakeRenderer() {
  const calls: (unknown[] | null)[] = []
  const destroyed: object[] = []
  const pipelineOf = new Map<Material | null, { ready: boolean; finish: () => void }>()
  const pipelines = {
    getForRender(renderObject: FakeRenderObject, promises: Promise<void>[] | null = null): object {
      calls.push(promises)
      let pipeline = pipelineOf.get(renderObject.material)
      if (pipeline === undefined) {
        let finish = (): void => {}
        const created = { ready: promises === null, finish: () => finish() }
        if (promises !== null) promises.push(new Promise<void>(resolve => (finish = () => ((created.ready = true), resolve()))))
        pipelineOf.set(renderObject.material, created)
        pipeline = created
      }
      return pipeline
    },
    isReady(renderObject: FakeRenderObject): boolean {
      return pipelineOf.get(renderObject.material)?.ready === true
    },
  }
  const backend = { destroyPipeline: (pipeline: object) => void destroyed.push(pipeline) }
  const renderer = { _pipelines: pipelines, backend } as unknown as WebGPURenderer
  return { renderer, pipelines, backend, calls, destroyed, pipelineOf }
}

describe('background compilation', () => {
  it('waits for the renderer to be initialised', () => {
    expect(enableBackgroundCompilation({} as WebGPURenderer)).toBe(false)
  })

  it('creates the pipelines of marked materials asynchronously and leaves the others as they were', () => {
    const { renderer, pipelines, calls } = fakeRenderer()
    const marked = new MeshBasicMaterial()
    const plain = new MeshBasicMaterial()
    compileInBackground(marked)
    expect(compilesInBackground(marked)).toBe(true)
    expect(compilesInBackground(plain)).toBe(false)
    expect(enableBackgroundCompilation(renderer)).toBe(true)
    expect(enableBackgroundCompilation(renderer)).toBe(true)
    pipelines.getForRender({ material: marked })
    pipelines.getForRender({ material: plain })
    pipelines.getForRender({ material: null })
    const compileAsyncPromises: Promise<void>[] = []
    pipelines.getForRender({ material: new MeshBasicMaterial() }, compileAsyncPromises)
    expect(calls[0]).not.toBeNull()
    expect(calls[1]).toBeNull()
    expect(calls[2]).toBeNull()
    // compileAsync keeps its own list, so it still waits for the pipeline; wrapped once, not twice.
    expect(calls[3]).toBe(compileAsyncPromises)
    expect(compileAsyncPromises).toHaveLength(1)
    expect(calls).toHaveLength(4)
  })

  it('calls onReady once, when the pipeline is done', async () => {
    const { renderer, pipelines, pipelineOf } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    const onReady = vi.fn()
    compileInBackground(material, onReady)
    pipelines.getForRender({ material })
    pipelines.getForRender({ material })
    await Promise.resolve()
    expect(onReady).not.toHaveBeenCalled()
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onReady).toHaveBeenCalledTimes(1)
    pipelines.getForRender({ material })
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('calls onReady at the first draw when the pipeline was already compiled', () => {
    const { renderer, pipelines } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    pipelines.getForRender({ material })
    const onReady = vi.fn()
    compileInBackground(material, onReady)
    pipelines.getForRender({ material })
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('destroys a pipeline released while it compiles once it is done', async () => {
    const { renderer, pipelines, backend, destroyed, pipelineOf } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    compileInBackground(material)
    const pipeline = pipelines.getForRender({ material })
    backend.destroyPipeline(pipeline)
    expect(destroyed).toHaveLength(0)
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(destroyed).toEqual([pipeline])
    const other = {}
    backend.destroyPipeline(other)
    expect(destroyed).toEqual([pipeline, other])
  })
})
