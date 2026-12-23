import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Scene, type Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BackgroundCompilationGroup,
  backgroundCompilationsPending,
  backgroundDrawsSkipped,
  compileInBackground,
  compilesInBackground,
  enableBackgroundCompilation,
  holdBackgroundCompilation,
  onBackgroundCompilationSettled,
  releaseUnusedPipelines,
  retainedPipelineCount,
  waitingForFirstDraw,
} from '../src/core/backgroundCompilation.js'

interface FakeRenderObject {
  material: Material | null
}
/** A stand-in for three's pipelines: the first request of a material creates its pipeline, asynchronously when given promises. */
const fakeRenderer = () => {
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

        if (promises !== null) {
          promises.push(
            new Promise<void>(resolve => {
              finish = () => ((created.ready = true), resolve())
            }),
          )
        }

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
/** Three's release calls, as r187's `Pipelines` makes them once nothing draws with a pipeline. */
const renderer = () => {
  const released: object[] = []
  const pipelines = {
    getForRender: () => ({}),
    isReady: () => true,
    get: () => ({}),
    _releasePipeline: (pipeline: object) => void released.push(pipeline),
    _releaseProgram: (program: object) => void released.push(program),
    dispose: () => {},
  }
  const created = { _pipelines: pipelines, backend: { destroyPipeline: () => {} } } as unknown as WebGPURenderer

  enableBackgroundCompilation(created)
  const release = (pipeline: { usedTimes: number; vertexProgram: { usedTimes: number }; fragmentProgram: { usedTimes: number } }) => {
    ;(pipelines as unknown as { _releasePipeline(pipeline: object): void })._releasePipeline(pipeline)
    ;(pipelines as unknown as { _releaseProgram(program: object): void })._releaseProgram(pipeline.vertexProgram)
    ;(pipelines as unknown as { _releaseProgram(program: object): void })._releaseProgram(pipeline.fragmentProgram)
  }

  return { renderer: created, released, release }
}
const unused = () => ({ usedTimes: 0, vertexProgram: { usedTimes: 0 }, fragmentProgram: { usedTimes: 0 } })

// The count is the page's: one left pending would show in the next test file's earths
afterEach(() => {
  if (backgroundCompilationsPending() > 0) throw new Error('Finish every pipeline the test started.')
})

describe('background compilation, creating pipelines', () => {
  it('waits for the renderer to be initialised', () => {
    expect(enableBackgroundCompilation({} as WebGPURenderer)).toBe(false)
  })

  it('creates the pipelines of marked materials asynchronously and leaves the others as they were', async () => {
    const { renderer, pipelines, calls, pipelineOf } = fakeRenderer()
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
    pipelineOf.get(marked)!.finish()
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(onReady).toHaveBeenCalledTimes(1)
    pipelines.getForRender({ material })
    expect(onReady).toHaveBeenCalledTimes(1)
  })
})

describe('background compilation, skipped draws', () => {
  it('counts the draws skipped while a pipeline compiles, and only those', async () => {
    const { renderer, pipelines, pipelineOf } = fakeRenderer()

    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()

    compileInBackground(material)
    const before = backgroundDrawsSkipped()

    pipelines.getForRender({ material }) // starts the compile
    pipelines.getForRender({ material }) // still compiling
    pipelines.getForRender({ material: new MeshBasicMaterial() }) // not marked: drawn at once
    expect(backgroundDrawsSkipped() - before).toBe(2)
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    pipelines.getForRender({ material })
    expect(backgroundDrawsSkipped() - before).toBe(2)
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(onReady).not.toHaveBeenCalled()
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(onReady).toHaveBeenCalledTimes(1)
  })
})

describe('background compilation, onReady and pending compiles', () => {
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(backgroundCompilationsPending()).toBe(before)
    expect(settled).toHaveBeenCalledTimes(1)
    remove()
  })
})

describe('background compilation, compiling at the first draw', () => {
  it('compiles at once after the first draw with onlyBeforeFirstDraw', async () => {
    const { renderer, pipelines, pipelineOf, calls } = fakeRenderer()

    enableBackgroundCompilation(renderer)
    const material = new MeshBasicMaterial()

    compileInBackground(material, { onlyBeforeFirstDraw: true })
    pipelines.getForRender({ material })
    expect(calls.at(-1)).not.toBeNull()
    pipelineOf.get(material)!.finish()
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(group.drawn).toBe(false)
    pipelines.getForRender({ material: first })
    expect(group.drawn).toBe(true)
    // A material of the group never drawn itself now compiles at once too.
    pipelines.getForRender({ material: second })
    expect(calls.at(-1)).toBeNull()
  })
})

describe('background compilation, failures and holds', () => {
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
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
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

describe('released pipelines, keeping and releasing', () => {
  it('are kept for a while, then released with their stages', () => {
    const { renderer: kept, released, release } = renderer()
    const pipeline = unused()

    release(pipeline)
    expect(released).toEqual([])
    expect(retainedPipelineCount(kept)).toBe(1)
    releaseUnusedPipelines(kept, performance.now() + 1_000)
    expect(released).toEqual([])
    releaseUnusedPipelines(kept, performance.now() + 120_000)
    expect(released).toEqual([pipeline, pipeline.vertexProgram, pipeline.fragmentProgram])
    expect(retainedPipelineCount(kept)).toBe(0)
  })

  it('are forgotten, not released, once drawn with again', () => {
    const { renderer: kept, released, release } = renderer()
    const pipeline = unused()

    release(pipeline)
    // Three found it in its cache and counted it used again.
    pipeline.usedTimes = pipeline.vertexProgram.usedTimes = pipeline.fragmentProgram.usedTimes = 1
    releaseUnusedPipelines(kept, performance.now() + 120_000)
    expect(released).toEqual([])
    expect(retainedPipelineCount(kept)).toBe(0)
  })

  it('past the most kept, release the longest unused first', () => {
    const { renderer: kept, released, release } = renderer()
    const [first, second, third] = [unused(), unused(), unused()]

    release(first)
    release(second)
    release(third)
    releaseUnusedPipelines(kept, performance.now(), 60_000, 2)
    expect(released).toEqual([first, first.vertexProgram, first.fragmentProgram])
    expect(retainedPipelineCount(kept)).toBe(2)
  })

  it('do not count those used again against the most kept', () => {
    const { renderer: kept, released, release } = renderer()
    const [first, second, third, fourth] = [unused(), unused(), unused(), unused()]

    for (const pipeline of [first, second, third, fourth]) release(pipeline)

    fourth.usedTimes = fourth.vertexProgram.usedTimes = fourth.fragmentProgram.usedTimes = 1
    releaseUnusedPipelines(kept, performance.now(), 60_000, 2)
    expect(released.filter(each => each === first || each === second || each === third)).toEqual([first])
    expect(retainedPipelineCount(kept)).toBe(2)
  })
})

describe('released pipelines, shared stages and bounds', () => {
  it('keep a stage a kept pipeline holds, even when another pipeline using it went', () => {
    const { renderer: kept, released, release } = renderer()
    const shared = { usedTimes: 0 }
    const old = { usedTimes: 0, vertexProgram: shared, fragmentProgram: { usedTimes: 0 } }
    const recent = { usedTimes: 0, vertexProgram: shared, fragmentProgram: { usedTimes: 0 } }

    release(old)
    release(recent)
    releaseUnusedPipelines(kept, performance.now(), 60_000, 1)
    expect(released).toEqual([old, old.fragmentProgram])
  })

  it('stay bounded with no earth releasing them', () => {
    const { renderer: kept, released, release } = renderer()
    const all = Array.from({ length: 70 }, unused)

    for (const pipeline of all) release(pipeline)

    expect(retainedPipelineCount(kept)).toBeLessThanOrEqual(64)
    expect(released).toContain(all[0])
  })

  it('are forgotten when three disposes its caches', () => {
    const { renderer: kept, released, release } = renderer()

    release(unused())
    ;(kept as unknown as { _pipelines: { dispose(): void } })._pipelines.dispose()
    expect(retainedPipelineCount(kept)).toBe(0)
    releaseUnusedPipelines(kept, performance.now() + 120_000)
    expect(released).toEqual([])
  })
})

describe('waitingForFirstDraw', () => {
  it('waits while a mesh of the object is shown in a scene and no material of the group has been drawn', () => {
    const group = new BackgroundCompilationGroup()
    const object = new Group()
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial())

    object.add(mesh)
    expect(waitingForFirstDraw(group, object)).toBe(false) // in no scene: nothing will draw it
    const scene = new Scene()

    scene.add(object)
    expect(waitingForFirstDraw(group, object)).toBe(true)
    mesh.visible = false
    expect(waitingForFirstDraw(group, object)).toBe(false)
    mesh.visible = true
    object.visible = false
    expect(waitingForFirstDraw(group, object)).toBe(false)
    object.visible = true
    group.drawn = true
    expect(waitingForFirstDraw(group, object)).toBe(false)
  })
})
