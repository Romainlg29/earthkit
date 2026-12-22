import type { Camera, Object3D } from 'three'
import type { Node } from 'three/webgpu'

import type { Atmosphere } from '../core/Atmosphere.js'
import { TRANSLUCENT_RENDER_PASS } from '../core/TranslucentPass.js'
import { addListener, notifyListeners } from './listeners.js'

/**
 * Where a render pass runs in `EarthRenderPipeline`:
 * - `scene`: on the scene's colour, before the atmosphere, so what it adds is hazed and lit like the ground (outlines).
 * - `radiance`: on the colour after aerial perspective and the sky, linear HDR (bloom, volumes composited with
 *   `createAerialPerspectiveAlongRay`). Without an atmosphere it receives the scene colour.
 * - `display`: on the tone-mapped, display-referred colour (grading, vignette). The built-in FXAA runs last here.
 */
export type RenderPassStage = 'scene' | 'radiance' | 'display'

/**
 * The stages of a render pass, in the order they run.
 */
export const RENDER_PASS_STAGES: readonly RenderPassStage[] = ['scene', 'radiance', 'display']

/** Something a pass created for one build (a render target, a node that owns one), freed when the output is rebuilt. */
export interface RenderPassResource {
  dispose(): void
}

/** What a render pass's `build` receives. */
export interface RenderPassInputs {
  /** The stage's colour so far (the previous pass's output): linear HDR in `scene` and `radiance`, display-referred in `display`. */
  color: Node<'vec4'>
  /** The scene's depth (the scene pass's depth texture), as three's `depth` node reads it. */
  depth: Node<'float'>
  /** The camera the scene is rendered with. */
  camera: Camera
  /**
   * The scene the scene pass draws, for passes that draw part of it again (the translucent pass), or null when the
   * pipeline was attached with colour and depth only (`attachInputs` without a scene).
   */
  scene: Object3D | null
  /** The atmosphere composited in the `radiance` stage, or null when there is none. */
  atmosphere: Atmosphere | null
  /**
   * Frees `resource` when the output is rebuilt or the pipeline disposed. Pass what the build created that
   * owns GPU memory (a node with its own render target, such as three's `bloom`). Such passes are reported
   * with timing `'unavailable'`, the rest as `'fused'`.
   */
  disposeOnRebuild(resource: RenderPassResource): void
  /** Asks for another frame where frames are drawn on demand, for a pass that has more to draw (`earth.requestFrame`). */
  requestFrame(): void
}

/**
 * A screen effect in `EarthRenderPipeline`, registered with `context.registerRenderPass` (or
 * `earth.renderPasses.register`). The pipeline calls `build` when its output is rebuilt and something the pass reads
 * changed: its input colour (a pass added or removed before it), the depth, the camera, the scene or the atmosphere.
 * Otherwise it keeps the last build, with what it owns. Never per frame. To build again with new settings that are not
 * uniforms, register the pass again.
 *
 * @example
 * ```ts
 * import { screenUV, vec4 } from 'three/tsl'
 * import type { PluginContext } from '@earthkit/globe/plugin'
 *
 * declare const context: PluginContext
 *
 * context.registerRenderPass({
 *   name: 'vignette',
 *   stage: 'display',
 *   build: ({ color }) => vec4(color.rgb.mul(screenUV.sub(0.5).length().oneMinus()), color.a),
 * })
 * ```
 */
export interface RenderPassDefinition {
  /** Unique on an earth: `'bloom'`, `'@acme/grading'`. */
  name: string
  stage: RenderPassStage
  /**
   * A finite number: lower runs first within the stage; passes with the same order run in registration order.
   * The built-in FXAA always runs after every `display` pass, whatever its order. Default: 0.
   */
  order?: number
  /** Returns the stage's new colour node. Pure TSL nodes are fused by three into one fullscreen shader. */
  build(inputs: RenderPassInputs): Node
}

/** How a pass's GPU time is reported in v1. */
export type RenderPassTiming = 'fused' | 'unavailable'

/** One pass in `earth.inspect().renderPasses`. */
export interface RenderPassInspection {
  name: string
  stage: RenderPassStage
  order: number
  /** True when a mounted `EarthRenderPipeline` built it into its output. */
  active: boolean
  /**
   * `'fused'`: a pure node pass, compiled into the stage's fullscreen shader, with no time of its own.
   * `'unavailable'`: the pass renders its own targets, which v1 does not time separately.
   */
  timing: RenderPassTiming
  /** Set when the last `build` threw: the pass was skipped. */
  error?: string
}

/**
 * Listener of a registry: called after a pass was registered or removed.
 * @internal
 */
export type RenderPassListener = () => void

/**
 * A registered pass with its registration sequence, for stable ordering.
 * @internal
 */
export interface RegisteredRenderPass {
  readonly definition: RenderPassDefinition
  readonly order: number
  readonly sequence: number
}

/** Checks a definition, throwing an error that states the fix. */
const validateRenderPass = (definition: RenderPassDefinition): void => {
  const name = definition?.name

  if (typeof name !== 'string' || name.length === 0) throw new Error('registerRenderPass: give the pass a non-empty `name`.')

  if (!RENDER_PASS_STAGES.includes(definition.stage)) {
    throw new Error(`registerRenderPass("${name}"): \`stage\` must be 'scene', 'radiance' or 'display', not ${JSON.stringify(definition.stage)}.`)
  }

  if (definition.order !== undefined && !Number.isFinite(definition.order)) {
    throw new Error(`registerRenderPass("${name}"): \`order\` must be a finite number, such as 10 or -1; leave it out for 0.`)
  }

  if (typeof definition.build !== 'function') {
    throw new Error(`registerRenderPass("${name}"): \`build\` must be a function returning the stage's new colour node.`)
  }
}

/**
 * Sorts passes by `order`, then registration sequence (stages filter the result).
 * @internal
 */
export const sortRenderPasses = <Pass extends RegisteredRenderPass>(passes: Iterable<Pass>): Pass[] => {
  return [...passes].sort((left, right) => left.order - right.order || left.sequence - right.sequence)
}

/**
 * The render passes installed on one `Earth` (`earth.renderPasses`). Plugins register through
 * `context.registerRenderPass`; an `EarthRenderPipeline` builds them into its output, and rebuilds it once
 * when they change.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { vec4 } from 'three/tsl'
 *
 * declare const earth: Earth
 *
 * const remove = earth.renderPasses.register({
 *   name: 'tint',
 *   stage: 'display',
 *   build: ({ color }) => vec4(color.rgb.mul(0.9), color.a),
 * })
 * // Later
 * remove()
 * ```
 */
export class RenderPassRegistry {
  protected readonly passes = new Map<string, RegisteredRenderPass>()
  protected readonly listeners = new Set<RenderPassListener>()
  /** What each mounted `EarthRenderPipeline` built last, by pipeline. */
  protected readonly buildReports = new Map<object, readonly RenderPassInspection[]>()
  protected sequence = 0
  protected translucentHolders = 0
  protected removeTranslucentPass: (() => void) | null = null

  /** Adds a pass. Returns a function that removes it. Throws when the name is taken, stating the fix. */
  register(definition: RenderPassDefinition): () => void {
    validateRenderPass(definition)
    if (this.passes.has(definition.name)) {
      throw new Error(`registerRenderPass: a render pass named "${definition.name}" is already registered; pick another name or remove the other pass first.`)
    }

    const entry: RegisteredRenderPass = { definition, order: definition.order ?? 0, sequence: ++this.sequence }

    this.passes.set(definition.name, entry)
    this.notify()

    return () => {
      if (this.passes.get(definition.name) !== entry) return

      this.passes.delete(definition.name)
      this.notify()
    }
  }

  /**
   * Keeps the translucent pass registered (`TRANSLUCENT_LAYER`): objects on that layer are drawn after the
   * atmosphere, hazed at their own distance. Returns a function that lets it go; the pass leaves once every holder
   * has. Hold it while an atmosphere is set (without one there is no haze to fix), and move objects to the layer
   * only while `isBuilt(TRANSLUCENT_RENDER_PASS_NAME)`: apps that compose their own pipeline never draw the layer.
   */
  retainTranslucentPass(): () => void {
    if (this.translucentHolders === 0) this.removeTranslucentPass = this.register(TRANSLUCENT_RENDER_PASS)

    this.translucentHolders++
    let released = false

    return () => {
      if (released) return

      released = true
      if (--this.translucentHolders > 0) return

      this.removeTranslucentPass?.()
      this.removeTranslucentPass = null
    }
  }

  get(name: string): RenderPassDefinition | undefined {
    return this.passes.get(name)?.definition
  }

  has(name: string): boolean {
    return this.passes.has(name)
  }

  get size(): number {
    return this.passes.size
  }

  /** The passes in registration order. */
  values(): IterableIterator<RenderPassDefinition> {
    return [...this.passes.values()].map(entry => entry.definition)[Symbol.iterator]()
  }

  /** The passes with their order and registration sequence, in registration order. */
  entries(): RegisteredRenderPass[] {
    return [...this.passes.values()]
  }

  /**
   * Whether a mounted pipeline built the pass `name` into its output, and it runs. Cheap: callable every frame,
   * to know when objects may move to the translucent layer (`isBuilt(TRANSLUCENT_RENDER_PASS_NAME)`).
   */
  isBuilt(name: string): boolean {
    for (const report of this.buildReports.values()) {
      for (const entry of report) if (entry.name === name && entry.active) return true
    }

    return false
  }

  /** Records what a pipeline built (null: it stopped building), for `inspect`. `EarthRenderPipeline` calls it. */
  setBuildReport(pipeline: object, report: readonly RenderPassInspection[] | null): void {
    if (report === null) this.buildReports.delete(pipeline)
    else this.buildReports.set(pipeline, report)
  }

  /**
   * The passes as built by the mounted pipelines (built-in ones such as `fxaa` included), then registered
   * passes no pipeline built, with `active: false`. `earth.inspect().renderPasses` reports it.
   */
  inspect(): RenderPassInspection[] {
    const result = new Map<string, RenderPassInspection>()

    for (const report of this.buildReports.values()) {
      for (const entry of report) {
        const seen = result.get(entry.name)

        if (seen === undefined || (!seen.active && entry.active)) result.set(entry.name, { ...entry })
      }
    }

    for (const { definition, order } of sortRenderPasses(this.passes.values())) {
      if (!result.has(definition.name)) result.set(definition.name, { name: definition.name, stage: definition.stage, order, active: false, timing: 'fused' })
    }

    return [...result.values()]
  }

  /** Calls `listener` after each change. Returns a function that removes it. */
  subscribe(listener: RenderPassListener): () => void {
    return addListener(this.listeners, listener)
  }

  protected notify(): void {
    notifyListeners(this.listeners, 'RenderPassRegistry')
  }
}
