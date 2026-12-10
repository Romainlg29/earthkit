import type { ComputeNode, WebGPURenderer } from 'three/webgpu'

/** What every `ComputeCompilation` sharing it calls (a `WaveSurface`'s `compilationHooks`). */
export interface ComputeCompilationHooks {
  /** Called with each compilation's promise as it starts: what the earth counts as loading (`PluginContext.trackLoading`). */
  onStart?: ((compiled: Promise<unknown>) => void) | null
  /** Called once a group is ready: a frame to request when the app renders on demand. */
  onReady?: (() => void) | null
}

/**
 * Internal. Compiles a group of compute nodes in the background before their first dispatch: a dispatch of a node whose pipeline
 * is new compiles it at once, and the GPU stalls the frame meanwhile (tens of milliseconds a shader on Windows, a second
 * or more for the sea's dozens). `ready` starts three's `compileComputeAsync` for the group and answers false until its
 * pipelines are ready; the caller skips the group's work meanwhile, and dispatches as before once it answers true.
 * A failed compile stays not ready (the group's work stays skipped). Only on WebGPU: elsewhere (WebGL 2's transform
 * feedback) it answers true at once, as before.
 * @example
 * // no-check
 * // const compilation = new ComputeCompilation(surface.compilationHooks)
 * // if (compilation.ready(renderer, kernels)) renderer.compute(kernels)
 */
export class ComputeCompilation {
  /** Read at each compilation, so one hooks object set later serves every group sharing it. */
  protected readonly hooks: ComputeCompilationHooks
  /** The group compiled or compiling, by identity: another group (a new size, new kernels) starts over. */
  protected group: object | null = null
  protected readyValue = false
  /** Settles once the group's compilation does (at once when it needed none). */
  protected compiled: Promise<void> = Promise.resolve()
  /** Bumped by each new group, so a compilation that settles after its group was replaced changes nothing. */
  protected generation = 0
  /** Compilations still running, this group's or a replaced one's: what `afterCompile` waits for. */
  protected readonly inFlight = new Set<Promise<void>>()

  constructor(hooks: ComputeCompilationHooks = {}) {
    this.hooks = hooks
  }

  /**
   * True once every node of `group` (an array, or a single node) has its pipeline, so dispatching it costs no compile;
   * false while they compile in the background, starting them on the first call. Pass the same array each frame: a
   * different one starts over.
   */
  ready(renderer: WebGPURenderer, group: ComputeNode | readonly ComputeNode[]): boolean {
    if (group === this.group) return this.readyValue

    this.group = group
    const generation = ++this.generation

    // Without `compileComputeAsync` (a stand-in renderer), the dispatch compiles, as before.
    if ((renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend !== true || typeof renderer.compileComputeAsync !== 'function') {
      this.readyValue = true
      this.compiled = Promise.resolve()

      return true
    }

    this.readyValue = false
    const nodes = Array.isArray(group) ? [...(group as readonly ComputeNode[])] : [group as ComputeNode]
    const succeed = (): void => {
      if (generation !== this.generation) return

      this.readyValue = true
      this.hooks.onReady?.()
    }
    // A failed compile (three reports the error) stays not ready: dispatching it would throw every frame.
    const compiled = renderer.compileComputeAsync(nodes).then(succeed, () => {})

    this.compiled = compiled
    this.inFlight.add(compiled)
    void compiled.then(() => this.inFlight.delete(compiled))
    this.hooks.onStart?.(compiled)

    return false
  }

  /** Starts compiling `group` as `ready` does, and settles once it is ready. */
  whenReady(renderer: WebGPURenderer, group: ComputeNode | readonly ComputeNode[]): Promise<void> {
    this.ready(renderer, group)

    return this.compiled
  }

  /**
   * Runs `dispose` (freeing nodes of a group) at once when nothing compiles, else once every compilation running now
   * settled: three's `compileComputeAsync` would otherwise bring a node disposed between its steps back to life, and leak it.
   */
  afterCompile(dispose: () => void): void {
    if (this.inFlight.size === 0) dispose()
    else void Promise.all(this.inFlight).then(dispose)
  }

  /** Forgets the group: the next `ready` compiles again (after its nodes were disposed). */
  reset(): void {
    this.group = null
    this.readyValue = false
    this.generation++
  }
}
