import { describe, expect, it, vi } from 'vitest'
import { MeshBasicMaterial, type Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import {
  BackgroundCompilationGroup,
  backgroundCompilationsPending,
  compileInBackground,
  compilesInBackground,
  enableBackgroundCompilation,
  holdBackgroundCompilation,
  onBackgroundCompilationSettled,
} from '../src/core/backgroundCompilation.js'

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
    get(renderObject: FakeRenderObject): { pipeline?: object } {
      return { pipeline: pipelineOf.get(renderObject.material) }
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
    compileInBackground(material, { onReady })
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

  it('waits for the pipeline the object draws with now, not one replaced while it compiled', async () => {
    const { renderer, pipelines, pipelineOf } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    const onReady = vi.fn()
    compileInBackground(material, { onReady })
    pipelines.getForRender({ material })
    const first = pipelineOf.get(material)!
    // A change of shader: the next draw asks for another pipeline, which compiles too.
    pipelineOf.delete(material)
    pipelines.getForRender({ material })
    first.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onReady).not.toHaveBeenCalled()
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('calls onReady at the first draw when the pipeline was already compiled', () => {
    const { renderer, pipelines } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    pipelines.getForRender({ material })
    const onReady = vi.fn()
    compileInBackground(material, { onReady })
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

  it('counts the pending compiles and tells when each settles', async () => {
    const { renderer, pipelines, pipelineOf } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    compileInBackground(material)
    const settled = vi.fn()
    const remove = onBackgroundCompilationSettled(settled)
    const before = backgroundCompilationsPending()
    pipelines.getForRender({ material })
    expect(backgroundCompilationsPending()).toBe(before + 1)
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(backgroundCompilationsPending()).toBe(before)
    expect(settled).toHaveBeenCalledTimes(1)
    remove()
  })

  it('compiles at once after the first draw with onlyBeforeFirstDraw', async () => {
    const { renderer, pipelines, pipelineOf, calls } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()
    compileInBackground(material, { onlyBeforeFirstDraw: true })
    pipelines.getForRender({ material })
    expect(calls.at(-1)).not.toBeNull()
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    // The first draw once ready.
    pipelines.getForRender({ material })
    expect(calls.at(-1)).not.toBeNull()
    // A changed shader now compiles at once.
    pipelineOf.delete(material)
    pipelines.getForRender({ material })
    expect(calls.at(-1)).toBeNull()
    expect(pipelines.isReady({ material })).toBe(true)
  })

  it('compiles a group at once once any of its materials has been drawn', async () => {
    const { renderer, pipelines, pipelineOf, calls } = fakeRenderer()
    enableBackgroundCompilation(renderer)
    const group = new BackgroundCompilationGroup()
    const first = new MeshBasicMaterial()
    const second = new MeshBasicMaterial()
    compileInBackground(first, { onlyBeforeFirstDraw: group })
    compileInBackground(second, { onlyBeforeFirstDraw: group })
    pipelines.getForRender({ material: first })
    pipelineOf.get(first)!.finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(group.drawn).toBe(false)
    pipelines.getForRender({ material: first })
    expect(group.drawn).toBe(true)
    // A material of the group never drawn itself now compiles at once too.
    pipelines.getForRender({ material: second })
    expect(calls.at(-1)).toBeNull()
  })

  it('settles the count when a compile fails', async () => {
    const pipelines = {
      getForRender(_renderObject: unknown, promises: Promise<void>[] | null = null): object {
        promises?.push(Promise.reject(new Error('lost context')))
        return {}
      },
      isReady: () => false,
      get: () => ({}),
    }
    enableBackgroundCompilation({ _pipelines: pipelines, backend: { destroyPipeline() {} } } as unknown as WebGPURenderer)
    const material = new MeshBasicMaterial()
    compileInBackground(material)
    const before = backgroundCompilationsPending()
    pipelines.getForRender({ material })
    expect(backgroundCompilationsPending()).toBe(before + 1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(backgroundCompilationsPending()).toBe(before)
  })

  it('counts a hold as pending until it is released, once', () => {
    const before = backgroundCompilationsPending()
    const release = holdBackgroundCompilation()
    expect(backgroundCompilationsPending()).toBe(before + 1)
    release()
    release()
    expect(backgroundCompilationsPending()).toBe(before)
  })
})
