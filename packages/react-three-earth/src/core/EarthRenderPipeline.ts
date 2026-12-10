import { RenderTarget, UnsignedByteType, type Camera, type Material, type Object3D } from 'three'
import { renderOutput, select, uniform, vec4 } from 'three/tsl'
import { RenderPipeline, RendererUtils, type Node, type PassNode, type UniformNode } from 'three/webgpu'

import {
  sortRenderPasses,
  type RegisteredRenderPass,
  type RenderPassInspection,
  type RenderPassResource,
  type RenderPassStage,
} from '../plugins/renderPasses.js'
import type { Atmosphere } from './Atmosphere.js'
import { compileInBackground, holdBackgroundCompilation, stopCompilingInBackground } from './backgroundCompilation.js'
import type { Earth } from './Earth.js'
import { createFxaaEntry, dither } from './renderPipelineNodes.js'

/** Edge antialiasing in the `display` stage. */
export type EarthRenderPipelineAntialiasing = 'fxaa' | 'none'

/**
 * What an `EarthRenderPipeline` composites and how it finishes the image.
 *
 * @example
 * ```ts
 * import { EarthRenderPipeline, type EarthRenderPipelineOptions } from '@earthkit/globe/rendering'
 * import type { Atmosphere, Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const atmosphere: Atmosphere
 *
 * const options: EarthRenderPipelineOptions = { atmosphere, antialiasing: 'fxaa', dithering: true }
 * const pipeline = new EarthRenderPipeline(earth, options)
 * ```
 */
export interface EarthRenderPipelineOptions {
  /**
   * The atmosphere composited in the `radiance` stage (aerial perspective and the sky). Null leaves the
   * scene colour as it is. Default: null.
   */
  atmosphere?: Atmosphere | null
  /**
   * Antialiasing after the atmosphere. The atmosphere decides sky or ground per pixel from one depth sample,
   * which undoes the canvas's multisampling along silhouettes such as the planet's limb; `'fxaa'` is a single
   * cheap pass that smooths them again (it also softens fine text in imagery slightly). Runs last in the
   * `display` stage, only while an atmosphere is composited. Default: `'fxaa'`.
   */
  antialiasing?: EarthRenderPipelineAntialiasing
  /**
   * Adds half a step of noise to the 8-bit output, so that smooth sky gradients (dusk, deep blue) do not band.
   * Runs after tone mapping, before the `display` passes, only while an atmosphere is composited. Costs one
   * noise value per pixel.
   * Default: true.
   */
  dithering?: boolean
}

/** What the pipeline builds from: the scene pass's colour and depth, and its camera. */
export interface EarthRenderPipelineInputs {
  color: Node
  depth: Node
  camera: Camera
  /**
   * The scene the pass draws, for passes that draw part of it again (the translucent pass, `TRANSLUCENT_LAYER`).
   * Without it, those passes are skipped. `attach` sets it.
   */
  scene?: Object3D | null
}

/** The output `buildOutput` returns: set both on a three `RenderPipeline`. */
export interface EarthRenderPipelineOutput {
  outputNode: Node
  /** False once a `display` pass or the dithering ran: the colour is already tone-mapped and in the output colour space. */
  outputColorTransform: boolean
}

/** One step of a build, with what it was built from, for the next build to reuse (`EarthRenderPipeline.builtSteps`). */
interface BuiltStep {
  input: Node
  depth: Node
  camera: Camera
  scene: Object3D | null
  atmosphere: Atmosphere | null
  /** Anything else the step read when built (the atmosphere's aerial-perspective options). */
  variant: string
  output: Node
  /** What it owns that holds GPU memory, freed by the build that no longer reuses it. */
  owned: RenderPassResource[]
}

/** Keys of the steps that are not passes: the aerial perspective, the tone mapping to display colour, the dithering. */
const AERIAL_PERSPECTIVE_STEP = {}
const DISPLAY_STEP = {}
const DITHER_STEP = {}

/** One build of the output: what `buildOutput` returns, what it owns, and the composite to compile first. */
interface BuiltOutput extends EarthRenderPipelineOutput {
  /** What it was built from: a fallback only while the scene pass and camera are the same. */
  inputs: EarthRenderPipelineInputs
  resources: RenderPassResource[]
  report: RenderPassInspection[]
  composite: Material | null
  /** The atmosphere it draws with (`replacesShown`). */
  atmosphere: Atmosphere | null
  /** The aerial perspective's options it was built with, reported to the atmosphere when shown. */
  drawn: { aerialPerspectiveVolume: boolean; lightShafts: boolean } | null
}

interface PendingOutput {
  output: BuiltOutput
  /** Ends the output's count in `backgroundCompilationsPending`. */
  release: () => void
  timeout: ReturnType<typeof setTimeout>
}

/**
 * How long a new output waits for its composite to compile in the background before it is shown regardless, the
 * composite then compiling at once (a compile that never reports, or frames that never came: a hidden tab).
 */
const COMPOSITE_COMPILATION_LIMIT_MILLISECONDS = 10_000

/**
 * Builds a three `RenderPipeline`'s output from the scene pass, in three stages:
 *
 * `scene` (the scene's colour) → `radiance` (after aerial perspective and the sky, linear HDR; the scene
 * colour without an atmosphere) → `display` (after tone mapping and the dithering, so display passes receive dithered
 * colour; FXAA runs last here).
 *
 * Passes come from `earth.renderPasses` (plugins register them with `context.registerRenderPass`). The output
 * node is rebuilt once when passes, the atmosphere or the antialiasing change, never per frame, and a rebuild keeps
 * each step whose inputs did not change: a pass added rebuilds the passes after it, not those before. `<RenderPipeline>`
 * runs one in React; vanilla apps attach
 * one to their own pipeline.
 *
 * @example
 * ```ts
 * import { EarthRenderPipeline } from '@earthkit/globe/rendering'
 * import type { Atmosphere, Earth } from '@earthkit/globe'
 * import type { PerspectiveCamera, Scene } from 'three'
 * import { pass } from 'three/tsl'
 * import { RenderPipeline, type WebGPURenderer } from 'three/webgpu'
 *
 * declare const earth: Earth
 * declare const atmosphere: Atmosphere
 * declare const renderer: WebGPURenderer
 * declare const scene: Scene
 * declare const camera: PerspectiveCamera
 *
 * const renderPipeline = new RenderPipeline(renderer)
 * const earthPipeline = new EarthRenderPipeline(earth, { atmosphere })
 * earthPipeline.attach(renderPipeline, pass(scene, camera), camera)
 * renderer.setAnimationLoop(() => {
 *   earth.update(camera, renderer)
 *   renderPipeline.render()
 * })
 * ```
 */
export class EarthRenderPipeline {
  readonly earth: Earth
  protected _atmosphere: Atmosphere | null
  protected _antialiasing: EarthRenderPipelineAntialiasing
  protected _dithering: boolean
  protected renderPipeline: RenderPipeline | null = null
  protected inputs: EarthRenderPipelineInputs | null = null
  protected report: RenderPassInspection[] = []
  protected rebuildScheduled = false
  protected unsubscribe: (() => void) | null = null
  /** Set by the FXAA pass while a build runs: the composite material of that build. */
  protected buildingComposite: Material | null = null
  protected readonly fxaaEntry = createFxaaEntry(material => void (this.buildingComposite = material))
  /** The output the pipeline shows, while a newer one compiles (`rebuild`). */
  protected shown: BuiltOutput | null = null
  /** A newer output compiling in the background, shown once its composite is ready. */
  protected pending: PendingOutput | null = null
  /**
   * Draws a pending output into a pixel of its own after each frame (`drawPending`): a pipeline of its own, so that the
   * composite is set up in the same context (tone mapping, colour space) as in the pipeline that shows it later, and
   * compiles to the same shader. Created on first use.
   */
  protected compiler: { pipeline: RenderPipeline; target: RenderTarget; state: RendererState | null } | null = null
  protected stopDrawingPending: (() => void) | null = null
  /**
   * What the last build made, by what it was made from: a rebuild reuses each step whose inputs are the same nodes, so
   * adding or removing one pass (a weather's rain starting) rebuilds the passes after it and the output, not the
   * passes before it with their render targets and shaders (the clouds', the aerial perspective's).
   */
  protected builtSteps = new Map<object, BuiltStep>()
  /**
   * 1 while a pass is registered, 0 once removed: the output shown while the new one compiles skips a removed pass at
   * once (its step reads `select(present, output, input)`), so turning an effect off shows on the next frame. A pass
   * whose output is a texture node is left as it is, and draws until the new output shows.
   */
  protected readonly passPresence = new WeakMap<RegisteredRenderPass, UniformNode<'float', number>>()

  constructor(earth: Earth, { atmosphere = null, antialiasing = 'fxaa', dithering = true }: EarthRenderPipelineOptions = {}) {
    this.earth = earth
    this._atmosphere = atmosphere
    this._antialiasing = antialiasing
    this._dithering = dithering
    this.watchAtmosphere()
  }

  protected stopWatchingAtmosphere: (() => void) | null = null

  /** Rebuilds when the atmosphere's `aerialPerspectiveVolume` or `lightShafts` change: they are read when the passes are built. */
  protected watchAtmosphere(): void {
    this.stopWatchingAtmosphere?.()
    this.stopWatchingAtmosphere =
      this._atmosphere?.store.subscribe((state, previous) => {
        if (state.aerialPerspectiveVolume !== previous.aerialPerspectiveVolume || state.lightShafts !== previous.lightShafts) this.invalidate()
      }) ?? null
  }

  /** True between `attach` and `detach` (or `dispose`). */
  get isAttached(): boolean {
    return this.renderPipeline !== null
  }

  get atmosphere(): Atmosphere | null {
    return this._atmosphere
  }

  /** Rebuilds the output (once, at the end of the current task). */
  set atmosphere(value: Atmosphere | null) {
    if (this._atmosphere === value) return

    this._atmosphere = value
    this.watchAtmosphere()
    this.invalidate()
  }

  get antialiasing(): EarthRenderPipelineAntialiasing {
    return this._antialiasing
  }

  /** Rebuilds the output (once, at the end of the current task). */
  set antialiasing(value: EarthRenderPipelineAntialiasing) {
    if (this._antialiasing === value) return

    this._antialiasing = value
    this.invalidate()
  }

  get dithering(): boolean {
    return this._dithering
  }

  /** Rebuilds the output (once, at the end of the current task). */
  set dithering(value: boolean) {
    if (this._dithering === value) return

    this._dithering = value
    this.invalidate()
  }

  /**
   * Builds `renderPipeline`'s output from `scenePass` now, and again whenever the passes change. Call it
   * again when the scene pass or the camera is replaced.
   */
  attach(renderPipeline: RenderPipeline, scenePass: PassNode, camera: Camera): void {
    this.attachInputs(renderPipeline, { color: scenePass.getTextureNode('output'), depth: scenePass.getTextureNode('depth'), camera, scene: scenePass.scene })
  }

  /** Like `attach`, from colour and depth nodes of your own (a pass that is not three's `pass`). */
  attachInputs(renderPipeline: RenderPipeline, inputs: EarthRenderPipelineInputs): void {
    this.unsubscribe ??= this.earth.renderPasses.subscribe(() => this.invalidate())
    if (this.stopWatchingAtmosphere === null) this.watchAtmosphere()

    this.renderPipeline = renderPipeline
    this.inputs = inputs
    this.rebuild()
  }

  /** Stops building into the pipeline it was attached to and following the passes. Its output stays as last built. */
  detach(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.stopWatchingAtmosphere?.()
    this.stopWatchingAtmosphere = null
    // A pending output is shown now (compiling at once if the pipeline renders again): the pipeline's output draws it
    // already, so freeing it would only have it allocated again.
    const pending = this.pending

    if (pending !== null && this.renderPipeline !== null) {
      stopCompilingInBackground(pending.output.composite!)
      this.showPending(pending)
    }

    this.renderPipeline = null
    this.inputs = null
    this.setReport([])
  }

  /** Schedules a rebuild at the end of the current task, so several changes in a row rebuild once. */
  invalidate(): void {
    if (this.rebuildScheduled || this.renderPipeline === null) return

    this.rebuildScheduled = true
    queueMicrotask(() => {
      // A direct `rebuild` (or `attach`) since then already built the latest state.
      if (this.rebuildScheduled) this.rebuild()
    })
  }

  /** Rebuilds the attached pipeline's output now. */
  rebuild(): void {
    this.rebuildScheduled = false
    const renderPipeline = this.renderPipeline
    const inputs = this.inputs

    if (renderPipeline === null || inputs === null) return

    const output = this.build(inputs)

    this.setReport(output.report)
    this.dropPending(output)
    // Without a composite, on the first build (nothing on screen yet: the sky, or the stand-in sky, shows from the first
    // frame, which waits for it), or when the atmosphere changed (the one shown may have freed its textures), the new
    // output shows at once, its composite compiling in the frame. A pass removed keeps drawing until the new composite
    // has compiled: what it owns (`disposeOnRebuild`) is freed only when the output that drew it goes.
    if (output.composite === null || this.shown === null || this.replacesShown(output)) return this.show(renderPipeline, output)

    // The composite (the frame's largest shader) compiles in the background while the pipeline keeps showing what it
    // showed, untouched (the scene as it is when the inputs changed): compiled at once, it blocked the page for half a
    // second or more on an integrated GPU. The new output is drawn each frame meanwhile into
    // a pixel of its own (`drawPending`), so that its composite's pass runs, and so compiles. Rebuilding the output shown
    // instead (both in one output) would set its composite up again: compiled again, or nothing on screen meanwhile.
    if (this.shown === null || !sameInputs(this.shown.inputs, inputs)) {
      renderPipeline.outputNode = renderOutput(inputs.color as never) as never
      renderPipeline.outputColorTransform = false
      renderPipeline.needsUpdate = true
    }

    this.stopDrawingPending ??= afterRender(renderPipeline, () => this.drawPending())
    const composite = output.composite
    const pending: PendingOutput = {
      output,
      release: holdBackgroundCompilation(),
      timeout: setTimeout(() => {
        stopCompilingInBackground(composite)
        this.showPending(pending)
      }, COMPOSITE_COMPILATION_LIMIT_MILLISECONDS),
    }

    this.pending = pending
    // Only until it is first drawn: a later change of its shader (a sky layer, the light shafts) compiles at once, as the
    // frame needs it. `onReady` is called from within a render: shown after it.
    compileInBackground(composite, { onReady: () => queueMicrotask(() => this.showPending(pending)), onlyBeforeFirstDraw: true })
    this.earth.requestFrame()
  }

  protected showPending(pending: PendingOutput): void {
    if (this.pending !== pending || this.renderPipeline === null) return

    clearTimeout(pending.timeout)
    pending.release()
    this.pending = null
    this.stopPendingDraws()
    this.show(this.renderPipeline, pending.output)
  }

  /** Shows `output`, freeing what the output shown before owned and `output` does not. */
  protected show(renderPipeline: RenderPipeline, output: BuiltOutput): void {
    renderPipeline.outputNode = output.outputNode as never
    renderPipeline.outputColorTransform = output.outputColorTransform
    renderPipeline.needsUpdate = true
    this.setShown(output)
    this.earth.requestFrame()
  }

  /** Makes `output` the one shown, tells its atmosphere what it draws with, and frees what the previous one owned alone. */
  protected setShown(output: BuiltOutput): void {
    const previous = this.shown

    this.shown = output
    if (previous?.atmosphere !== output.atmosphere) previous?.atmosphere?.reportDrawn(null)

    output.atmosphere?.reportDrawn(output.drawn)
    if (previous !== null) {
      const kept = new Set(output.resources)

      disposeAll(previous.resources.filter(resource => !kept.has(resource)))
    }
  }

  /**
   * Draws the pending output into the compiler's pixel, after the frame (its scene pass already drawn for it): its
   * composite then compiles (`rebuild`).
   */
  protected drawPending(): void {
    const pending = this.pending
    const renderer = this.renderPipeline?.renderer

    if (pending === null || renderer === undefined) return

    const compiler = (this.compiler ??= createCompiler(renderer))

    if (compiler.pipeline.outputNode !== pending.output.outputNode) {
      compiler.pipeline.outputNode = pending.output.outputNode as never
      compiler.pipeline.needsUpdate = true
    }

    compiler.state = RendererUtils.resetRendererState(renderer, compiler.state ?? ({} as RendererState))
    renderer.setRenderTarget(compiler.target)
    compiler.pipeline.render()
    RendererUtils.restoreRendererState(renderer, compiler.state)
    // Until it is ready, every frame counts.
    this.earth.requestFrame()
  }

  /** Stops drawing a pending output, letting go of its nodes. */
  protected stopPendingDraws(): void {
    this.stopDrawingPending?.()
    this.stopDrawingPending = null
    if (this.compiler !== null) {
      this.compiler.pipeline.outputNode = vec4(0) as never
      this.compiler.pipeline.needsUpdate = true
    }
  }

  /**
   * Whether `output` drops the atmosphere that the output shown draws with, whose owner may have freed what it samples.
   * A pass added, removed or registered again (a plugin's setting that changes its shader: the clouds' quality) compiles
   * in the background: what the passes of the output shown own stays until that output goes.
   */
  protected replacesShown(output: BuiltOutput): boolean {
    return this.shown !== null && this.shown.atmosphere !== output.atmosphere
  }

  /** Drops the pending output, freeing what neither the shown one nor `next` (a newer build) holds. */
  protected dropPending(next: BuiltOutput | null = null): void {
    const pending = this.pending

    if (pending === null) return

    clearTimeout(pending.timeout)
    pending.release()
    this.pending = null
    this.stopPendingDraws()
    const kept = new Set([...(this.shown?.resources ?? []), ...(next?.resources ?? [])])

    disposeAll(pending.output.resources.filter(resource => !kept.has(resource)))
  }

  /**
   * Builds the output node from colour and depth, running every stage, without touching a pipeline. For apps
   * that compose the result further. Steps whose inputs are the same nodes as in the last build are kept (the same
   * inputs twice give the same node); what owns GPU memory is freed by the next build that drops it, or `dispose`.
   */
  buildOutput(inputs: EarthRenderPipelineInputs): EarthRenderPipelineOutput {
    const output = this.build(inputs)

    this.setReport(output.report)
    this.dropPending(output)
    this.setShown(output)

    return { outputNode: output.outputNode, outputColorTransform: output.outputColorTransform }
  }

  /**
   * Builds an output, freeing nothing: `rebuild` and `buildOutput` decide when the previous one goes. Steps whose inputs
   * are the same nodes as in the last build are kept (the same inputs twice give the same node).
   */
  protected build({ color, depth, camera, scene = null }: EarthRenderPipelineInputs): BuiltOutput {
    this.buildingComposite = null
    const atmosphere = this._atmosphere
    const passes = this.collectPasses()
    // A pass built last time and gone now: the output still shown skips it from the next frame.
    const stillRegistered = new Set<object>(passes)

    for (const key of this.builtSteps.keys()) {
      const presence = stillRegistered.has(key) ? undefined : this.passPresence.get(key as RegisteredRenderPass)

      if (presence !== undefined) presence.value = 0
    }

    const report: RenderPassInspection[] = []
    const resources: RenderPassResource[] = []
    const previousSteps = this.builtSteps
    const steps = new Map<object, BuiltStep>()
    /** The step `key` built from `input` last time, if every input is the same; it is then kept for the next build. */
    const reuse = (key: object, input: Node, variant = ''): BuiltStep | null => {
      const step = previousSteps.get(key)

      if (
        step === undefined ||
        step.input !== input ||
        step.depth !== depth ||
        step.camera !== camera ||
        step.scene !== scene ||
        step.atmosphere !== atmosphere ||
        step.variant !== variant
      ) {
        return null
      }

      steps.set(key, step)
      resources.push(...step.owned)

      return step
    }
    const keep = (key: object, input: Node, output: Node, owned: RenderPassResource[], variant = ''): Node => {
      steps.set(key, { input, depth, camera, scene, atmosphere, variant, output, owned })

      return output
    }
    const runStage = (stage: RenderPassStage, input: Node): Node => {
      let current = input

      for (const registered of passes) {
        const { definition, order } = registered

        if (definition.stage !== stage) continue

        const owned: RenderPassResource[] = []
        const entry: RenderPassInspection = { name: definition.name, stage, order, active: true, timing: 'fused' }
        // Keyed by the registration: a pass registered again (with new settings in its build) builds again.
        const built = reuse(registered, current)

        if (built !== null) {
          current = built.output
          if (built.owned.length > 0) entry.timing = 'unavailable'

          report.push(entry)
          continue
        }

        try {
          const output = definition.build({
            color: current as Node<'vec4'>,
            depth: depth as Node<'float'>,
            camera,
            scene,
            atmosphere,
            disposeOnRebuild: resource => void owned.push(resource),
          })

          if ((output as { isNode?: boolean } | null | undefined)?.isNode !== true) throw new Error("build must return a node (the stage's new colour)")

          current = keep(registered, current, registered === this.fxaaEntry ? output : this.presentOnly(registered, current, output), owned)
          resources.push(...owned)
          if (owned.length > 0) entry.timing = 'unavailable'
        } catch (error) {
          disposeAll(owned)
          entry.active = false
          entry.error = (error as Error)?.message ?? String(error)
          console.error(`Render pass "${definition.name}" failed to build and is skipped: ${entry.error}. Fix its build function.`, error)
        }

        report.push(entry)
      }

      return current
    }

    let current = runStage('scene', color)

    if (atmosphere !== null) {
      // The options it reads when built: one changed since builds it again.
      const variant = `${atmosphere.aerialPerspectiveVolume}:${atmosphere.lightShafts}`
      const built = reuse(AERIAL_PERSPECTIVE_STEP, current, variant)

      if (built !== null) current = built.output
      else {
        const aerialPerspective = atmosphere.createAerialPerspective(current, depth, camera)

        // Freed by the build that drops it: it holds a reference on its camera's aerial-perspective volume, when it reads one.
        current = keep(AERIAL_PERSPECTIVE_STEP, current, aerialPerspective, [aerialPerspective as unknown as RenderPassResource], variant)
        resources.push(aerialPerspective as unknown as RenderPassResource)
      }
    }

    current = runStage('radiance', current)
    const hasDisplayPasses = passes.some(({ definition }) => definition.stage === 'display')
    const dithers = this._dithering && atmosphere !== null
    let outputColorTransform = true

    if (hasDisplayPasses || dithers) {
      // Display passes and the dithering work on tone-mapped colour in the output colour space, so that transform
      // runs first, here. The dithering goes before the display passes: FXAA reads an 8-bit copy, which would
      // band the sky before any later noise could help.
      const radiance = current
      const displayColor = reuse(DISPLAY_STEP, radiance)?.output ?? keep(DISPLAY_STEP, radiance, renderOutput(radiance as never) as unknown as Node, [])
      const dithered = dithers ? (reuse(DITHER_STEP, displayColor)?.output ?? keep(DITHER_STEP, displayColor, dither(displayColor), [])) : displayColor

      current = runStage('display', dithered)
      outputColorTransform = false
    }

    // The next build reuses this one's steps; `show` and `dropPending` free only what the builds that stay dropped.
    this.builtSteps = steps
    const composite = this.buildingComposite

    this.buildingComposite = null
    const drawn = atmosphere === null ? null : { aerialPerspectiveVolume: atmosphere.aerialPerspectiveVolume, lightShafts: atmosphere.lightShafts }

    return { outputNode: current, outputColorTransform, inputs: { color, depth, camera, scene }, resources, report, composite, atmosphere, drawn }
  }

  /** The passes of the last build, in the order they ran. */
  inspect(): RenderPassInspection[] {
    return this.report.map(entry => ({ ...entry }))
  }

  /**
   * Detaches and frees what the last build created (render targets of passes such as FXAA). The pipeline it
   * built into must not render that output any more; `attach` again to build a new one.
   */
  dispose(): void {
    this.detach()
    this.compiler?.pipeline.dispose()
    this.compiler?.target.dispose()
    this.compiler = null
    disposeAll(this.shown?.resources ?? [])
    this.shown?.atmosphere?.reportDrawn(null)
    this.shown = null
    this.stopWatchingAtmosphere?.()
    this.stopWatchingAtmosphere = null
    this.builtSteps.clear()
  }

  /** Registered passes plus the built-in ones, in the order they run within each stage. FXAA always runs last. */
  /** `output` while `registered` is registered, `input` once it is removed (`passPresence`). */
  protected presentOnly(registered: RegisteredRenderPass, input: Node, output: Node): Node {
    // A texture stays one, for the passes that sample it as such (FXAA reads it directly): such a pass lingers instead.
    if ((output as Node & { isTextureNode?: boolean }).isTextureNode === true) return output

    let presence = this.passPresence.get(registered)

    if (presence === undefined) {
      presence = uniform(1)
      this.passPresence.set(registered, presence)
    }

    return select(presence.greaterThan(0.5), output, input) as unknown as Node
  }

  protected collectPasses(): RegisteredRenderPass[] {
    const passes = sortRenderPasses(this.earth.renderPasses.entries())

    if (this._antialiasing === 'fxaa' && this._atmosphere !== null) passes.push(this.fxaaEntry)

    return passes
  }

  protected setReport(report: RenderPassInspection[]): void {
    this.report = report
    this.earth.renderPasses.setBuildReport(this, report.length === 0 ? null : report)
  }
}

const createCompiler = (renderer: RenderPipeline['renderer']): { pipeline: RenderPipeline; target: RenderTarget; state: RendererState | null } => {
  const pipeline = new RenderPipeline(renderer, vec4(0) as never)

  pipeline.outputColorTransform = false

  return { pipeline, target: new RenderTarget(1, 1, { type: UnsignedByteType, depthBuffer: false }), state: null }
}

/** Calls `callback` after each `renderPipeline.render()` until the returned function is called. */
const afterRender = (renderPipeline: RenderPipeline, callback: () => void): (() => void) => {
  const render = renderPipeline.render

  renderPipeline.render = function (this: RenderPipeline) {
    render.call(this)
    callback()
  }

  return () => void (renderPipeline.render = render)
}

type RendererState = RendererUtils.RendererState

const sameInputs = (a: EarthRenderPipelineInputs, b: EarthRenderPipelineInputs): boolean => {
  return a.color === b.color && a.depth === b.depth && a.camera === b.camera
}

const disposeAll = (resources: readonly RenderPassResource[]): void => {
  for (const resource of resources) {
    try {
      resource.dispose()
    } catch (error) {
      console.error('EarthRenderPipeline: a render pass resource threw on dispose.', error)
    }
  }
}
