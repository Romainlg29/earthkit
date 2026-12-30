import { EventDispatcher, type Camera, type Material, type Object3D, type RenderTarget } from 'three'
import { renderOutput, select, uniform, vec4 } from 'three/tsl'
import { RendererUtils, type Node, type PassNode, type RenderPipeline, type UniformNode } from 'three/webgpu'

import { sortRenderPasses, type RegisteredRenderPass, type RenderPassInspection, type RenderPassResource } from '../plugins/renderPasses.js'
import { TRANSLUCENT_RENDER_PASS, forgetTranslucentOnScreen } from './TranslucentPass.js'
import { AdaptiveResolutionScale } from './adaptiveResolutionScale.js'
import type { Atmosphere } from './Atmosphere.js'
import { backgroundCompilationsPending, compileInBackground, holdBackgroundCompilation, stopCompilingInBackground } from './backgroundCompilation.js'
import type { Earth } from './Earth.js'
import { PipelineBuild, type BuiltStep } from './renderPipelineBuild.js'
import { createFxaaEntry, isCopyOf, PassPresenceNode, type ScalableTarget } from './renderPipelineNodes.js'
import { RenderScaleTargets } from './renderPipelineScale.js'
import { discardMultisampledColor } from './multisampledColor.js'
import { afterRender, createCompiler, disposeAll, releaseFrameBufferTargets, type RendererState } from './renderPipelineSupport.js'

/** Edge antialiasing in the `display` stage. */
export type EarthRenderPipelineAntialiasing = 'fxaa' | 'none'

/**
 * The share of the canvas's width and height the 3D scene is drawn at: a number in (0, 1], or `'auto'` to lower it on a GPU
 * too slow for the display's refresh and raise it again once frames are quick.
 */
export type EarthRenderPipelineResolutionScale = number | 'auto'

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
 * const options: EarthRenderPipelineOptions = { atmosphere, antialiasing: 'fxaa', dithering: true, resolutionScale: 'auto' }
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
  /**
   * The share of the canvas's width and height the scene pass and the composite (aerial perspective, sky, the passes) are
   * drawn at, FXAA scaling the picture up: 0.7 draws half the pixels. `'auto'` steps through `AUTO_RESOLUTION_SCALES` while
   * frames run under 50 per second, and back up once they keep up. A change resizes targets only, compiling nothing, and
   * dispatches `'resolutionscalechange'`; a pass's `rtt(color)` follows it, one with a `resolutionScale` of its own keeps that.
   * Without FXAA (`antialiasing: 'none'`, or no atmosphere) the output samples the smaller scene bilinearly. Default: 1.
   */
  resolutionScale?: EarthRenderPipelineResolutionScale
}

/** The events an `EarthRenderPipeline` dispatches (`addEventListener`). */
export interface EarthRenderPipelineEventMap {
  /** The share of the canvas the scene is drawn at (`currentResolutionScale`) changed: `'auto'` took a step, or `resolutionScale` was set. */
  resolutionscalechange: { resolutionScale: number }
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

/** One build of the output: what `buildOutput` returns, what it owns, and the composite to compile first. */
interface BuiltOutput extends EarthRenderPipelineOutput {
  /** What it was built from: a fallback only while the scene pass and camera are the same. */
  inputs: EarthRenderPipelineInputs
  /** FXAA's input, the target the composite is drawn into, when the render scale sizes it. */
  compositeTarget: ScalableTarget | null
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
 * Builds a three `RenderPipeline`'s output from the scene pass, in three stages: `scene` (the scene's colour) → `radiance` (after aerial
 * perspective and the sky, linear HDR) → `display` (after tone mapping and dithering; FXAA runs last). Passes come from `earth.renderPasses`
 * (`context.registerRenderPass`). The output is rebuilt when passes, the atmosphere or the antialiasing change, never per frame, keeping each
 * step whose inputs did not change: a pass added rebuilds the passes after it, not those before. `<RenderPipeline>` runs one in React; vanilla
 * apps attach one to their own pipeline.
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
 *
 * With a scene pass of your own (`attachInputs`), follow `'auto'` through its event:
 *
 * ```ts
 * import { EarthRenderPipeline } from '@earthkit/globe/rendering'
 * import type { Earth } from '@earthkit/globe'
 * import type { PerspectiveCamera } from 'three'
 * import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
 *
 * declare const earth: Earth
 * declare const renderPipeline: RenderPipeline
 * declare const myPass: PassNode
 * declare const camera: PerspectiveCamera
 *
 * const earthPipeline = new EarthRenderPipeline(earth, { resolutionScale: 'auto' })
 * earthPipeline.addEventListener('resolutionscalechange', ({ resolutionScale }) => myPass.setResolutionScale(resolutionScale))
 * myPass.setResolutionScale(earthPipeline.currentResolutionScale)
 * earthPipeline.attachInputs(renderPipeline, { color: myPass.getTextureNode('output') as Node, depth: myPass.getTextureNode('depth') as Node, camera })
 * ```
 */
export class EarthRenderPipeline extends EventDispatcher<EarthRenderPipelineEventMap> {
  readonly earth: Earth
  protected _atmosphere: Atmosphere | null
  protected _antialiasing: EarthRenderPipelineAntialiasing
  protected _dithering: boolean
  protected _resolutionScale: EarthRenderPipelineResolutionScale
  /** Picks the scale from frame times while `resolutionScale` is `'auto'`. */
  protected adaptiveResolution = new AdaptiveResolutionScale()
  /** The scale the targets were last given. */
  protected appliedResolutionScale = 1
  /** What the render scale sizes: the scene pass `attach` was given, the composite's targets, the passes' copies. */
  protected readonly scaled = new RenderScaleTargets()
  /** Stops following `renderPipeline.render()` (`afterFrame`); null while not followed. */
  protected stopFollowingFrames: (() => void) | null = null
  protected renderPipeline: RenderPipeline | null = null
  protected inputs: EarthRenderPipelineInputs | null = null
  protected report: RenderPassInspection[] = []
  protected rebuildScheduled = false
  protected unsubscribe: (() => void) | null = null
  /** Set by the FXAA pass while a build runs: the composite material of that build. */
  protected buildingComposite: Material | null = null
  protected readonly fxaaEntry = createFxaaEntry((material, target, output) => {
    this.buildingComposite = material
    this.scaled.addCompositeTarget(output, target)
  })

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
  /**
   * What the last build made, by what it was made from: a rebuild reuses each step whose inputs are the same nodes, so
   * adding or removing one pass (a weather's rain starting) rebuilds the passes after it and the output, not the
   * passes before it with their render targets and shaders (the clouds', the aerial perspective's).
   */
  protected builtSteps = new Map<object, BuiltStep>()
  /**
   * 1 while a pass is registered, 0 once removed: the output shown while the new one compiles skips a removed pass at
   * once (its step reads its output or its input by it, `presentOnly`), so turning an effect off shows on the next frame. A pass
   * whose output is a texture node is left as it is, and draws until the new output shows.
   */
  protected readonly passPresence = new WeakMap<RegisteredRenderPass, UniformNode<'float', number>>()

  constructor(earth: Earth, { atmosphere = null, antialiasing = 'fxaa', dithering = true, resolutionScale = 1 }: EarthRenderPipelineOptions = {}) {
    super()
    this.earth = earth
    this._atmosphere = atmosphere
    this._antialiasing = antialiasing
    this._dithering = dithering
    this._resolutionScale = checkResolutionScale(resolutionScale)
    this.appliedResolutionScale = this.currentResolutionScale
    this.watchAtmosphere()
  }

  protected stopWatchingAtmosphere: (() => void) | null = null

  /** Rebuilds when the atmosphere's `aerialPerspectiveVolume`, `lightShafts` or `starField` change: they are read when the passes are built. */
  protected watchAtmosphere(): void {
    this.stopWatchingAtmosphere?.()
    this.stopWatchingAtmosphere =
      this._atmosphere?.store.subscribe((state, previous) => {
        const rebuild =
          state.aerialPerspectiveVolume !== previous.aerialPerspectiveVolume ||
          state.lightShafts !== previous.lightShafts ||
          state.nightSkyRevision !== previous.nightSkyRevision

        if (rebuild) this.invalidate()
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

  get resolutionScale(): EarthRenderPipelineResolutionScale {
    return this._resolutionScale
  }

  /** Resizes the scene pass's and the composite's targets from the next frame; `'auto'` starts again from full resolution. */
  set resolutionScale(value: EarthRenderPipelineResolutionScale) {
    if (this._resolutionScale === checkResolutionScale(value)) return

    if (value === 'auto') this.adaptiveResolution = new AdaptiveResolutionScale()

    this._resolutionScale = value
    this.followFramesWhileNeeded()
    this.applyResolutionScale()
  }

  /** The share of the canvas's width and height the scene is drawn at now: `resolutionScale`, or what `'auto'` picked. For a performance overlay. */
  get currentResolutionScale(): number {
    return this._resolutionScale === 'auto' ? this.adaptiveResolution.resolutionScale : this._resolutionScale
  }

  /**
   * Builds `renderPipeline`'s output from `scenePass` now, and again whenever the passes change. Call it
   * again when the scene pass or the camera is replaced.
   */
  attach(renderPipeline: RenderPipeline, scenePass: PassNode, camera: Camera): void {
    discardMultisampledColor(scenePass, renderPipeline.renderer, () => this.earth.requestFrame())
    const inputs = { color: scenePass.getTextureNode('output'), depth: scenePass.getTextureNode('depth'), camera, scene: scenePass.scene }

    this.attachTo(renderPipeline, inputs, scenePass)
  }

  /**
   * Like `attach`, from colour and depth nodes of your own (a pass that is not three's `pass`). The render scale then sizes the
   * composite only: give your pass `currentResolutionScale` first, then each `'resolutionscalechange'` (one fires here at a scale other than 1; see the class's example).
   */
  attachInputs(renderPipeline: RenderPipeline, inputs: EarthRenderPipelineInputs): void {
    this.attachTo(renderPipeline, inputs, null)
  }

  protected attachTo(renderPipeline: RenderPipeline, inputs: EarthRenderPipelineInputs, scenePass: PassNode | null): void {
    this.unsubscribe ??= this.earth.renderPasses.subscribe(() => this.invalidate())
    if (this.stopWatchingAtmosphere === null) this.watchAtmosphere()

    if (this.renderPipeline !== renderPipeline) this.stopFrames()

    this.renderPipeline = renderPipeline
    this.inputs = inputs
    this.scaled.setScenePass(scenePass, this.appliedResolutionScale)
    // A pass of the app's own hears of a scale set before it was attached.
    if (scenePass === null && this.appliedResolutionScale !== 1) {
      this.dispatchEvent({ type: 'resolutionscalechange', resolutionScale: this.appliedResolutionScale })
    }

    releaseFrameBufferTargets(renderPipeline.renderer)
    this.rebuild()
    this.followFramesWhileNeeded()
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

    this.stopFrames()
    this.scaled.releaseScenePass()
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
    // Without a composite, on the first build, or when the atmosphere changed (the one shown may have freed its textures),
    // the new output shows at once. A pass removed keeps drawing until the new composite has compiled: what it owns
    // (`disposeOnRebuild`) is freed only when the output that drew it goes.
    if (output.composite === null || this.shown === null || this.replacesShown(output)) return this.show(renderPipeline, output)

    // The composite (the frame's largest shader; compiled at once, it blocked the page for half a second on an integrated
    // GPU) compiles in the background while the old output stays on screen: the new one is drawn each frame into a pixel
    // of its own (`drawPending`) so its pass runs and compiles. See "Background composite compile" in SPIKE.md.
    if (this.shown === null || !sameInputs(this.shown.inputs, inputs)) {
      renderPipeline.outputNode = renderOutput(inputs.color as never) as never
      renderPipeline.outputColorTransform = false
      renderPipeline.needsUpdate = true
    }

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
    this.followFramesWhileNeeded()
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

  /** Follows `renderPipeline.render()` while a composite compiles or `'auto'` measures frames, and only then. */
  protected followFramesWhileNeeded(): void {
    const renderPipeline = this.renderPipeline

    if (renderPipeline === null) return

    const needed = this.pending !== null || this._resolutionScale === 'auto'

    if (needed) this.stopFollowingFrames ??= afterRender(renderPipeline, () => this.afterFrame())
    else this.stopFrames()
  }

  protected stopFrames(): void {
    this.stopFollowingFrames?.()
    this.stopFollowingFrames = null
  }

  /** After each frame: draws a pending composite, else measures the frame for `'auto'`. @hot */
  protected afterFrame(): void {
    if (this.pending !== null) this.drawPending()
    else if (this._resolutionScale === 'auto') this.measureFrame()
  }

  /**
   * Gives `'auto'` the frame's time: only a frame the one before asked for (`earth.frameIntervalSeconds`), once the first view
   * has loaded and while no shader compiles in the background, whose frames cost what the scale does not. @hot
   */
  protected measureFrame(): void {
    const earth = this.earth

    if (!earth.loaded || backgroundCompilationsPending() > 0) return

    if (!this.adaptiveResolution.measure(earth.frameIntervalSeconds)) return

    this.applyResolutionScale()
    announceResolutionScale(this.adaptiveResolution)
  }

  /** Gives the scene pass and the targets of the outputs shown and pending the current scale; they resize on their next draw. */
  protected applyResolutionScale(): void {
    const scale = this.currentResolutionScale

    if (scale === this.appliedResolutionScale) return

    this.appliedResolutionScale = scale
    this.scaled.scaleScenePass(scale)
    if (this.shown !== null) this.scaleTargets(this.shown, scale)

    if (this.pending !== null) this.scaleTargets(this.pending.output, scale)

    this.earth.requestFrame()
    this.dispatchEvent({ type: 'resolutionscalechange', resolutionScale: scale })
  }

  /** The targets of `output` drawn at the scene pass's size (`RenderScaleTargets.scaleOutput`). */
  protected scaleTargets(output: BuiltOutput, scale: number): void {
    this.scaled.scaleOutput(output.compositeTarget, output.resources, scale)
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
    this.followFramesWhileNeeded()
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

    if (!passes.some(({ definition }) => definition === TRANSLUCENT_RENDER_PASS)) forgetTranslucentOnScreen(depth)

    this.hideRemovedPasses(passes)
    const build = new PipelineBuild({
      previousSteps: this.builtSteps,
      depth,
      camera,
      scene,
      atmosphere,
      passes,
      requestFrame: () => this.earth.requestFrame(),
      present: (registered, input, output, owned) => (registered === this.fxaaEntry ? output : this.presentOnly(registered, input, output, owned)),
    })
    const radiance = build.runStage('radiance', build.addAerialPerspective(build.runStage('scene', color)))
    const current = build.addDisplay(radiance, this._dithering)

    // The next build reuses this one's steps; `show` and `dropPending` free only what the builds that stay dropped.
    this.builtSteps = build.steps
    const composite = this.buildingComposite

    this.buildingComposite = null
    const drawn = atmosphere === null ? null : { aerialPerspectiveVolume: atmosphere.aerialPerspectiveVolume, lightShafts: atmosphere.lightShafts }
    const { resources, report, outputColorTransform } = build
    const compositeTarget = this.scaled.compositeTargetOf(build.steps.get(this.fxaaEntry)?.output)
    const inputs = { color, depth, camera, scene }
    const output = { outputNode: current, outputColorTransform, inputs, compositeTarget, resources, report, composite, atmosphere, drawn }

    if (this.appliedResolutionScale !== 1) this.scaleTargets(output, this.appliedResolutionScale)

    return output
  }

  /** A pass built last time and gone now: the output still shown skips it from the next frame. */
  protected hideRemovedPasses(passes: readonly RegisteredRenderPass[]): void {
    const stillRegistered = new Set<object>(passes)

    for (const key of this.builtSteps.keys()) {
      const presence = stillRegistered.has(key) ? undefined : this.passPresence.get(key as RegisteredRenderPass)

      if (presence !== undefined) presence.value = 0
    }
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

  /** `output` while `registered` is registered, `input` once it is removed (`passPresence`). */
  protected presentOnly(registered: RegisteredRenderPass, input: Node, output: Node, owned: readonly RenderPassResource[] = []): Node {
    // A texture stays one, for the passes that sample it as such (FXAA reads it directly): such a pass lingers instead.
    if ((output as Node & { isTextureNode?: boolean }).isTextureNode === true) return output

    let presence = this.passPresence.get(registered)

    if (presence === undefined) {
      presence = uniform(1)
      this.passPresence.set(registered, presence)
    }

    // A pass that renders the colour to a texture of its own reads it there: held in a variable, it would run twice a pixel.
    if (owned.some(resource => isCopyOf(resource, input))) return select(presence.greaterThan(0.5), output, input) as unknown as Node

    return new PassPresenceNode(presence, output, input)
  }

  /** Registered passes plus the built-in ones, in the order they run within each stage. FXAA always runs last. */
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

const sameInputs = (left: EarthRenderPipelineInputs, right: EarthRenderPipelineInputs): boolean => {
  return left.color === right.color && left.depth === right.depth && left.camera === right.camera
}

/** `value`, or an error that states the fix. */
const checkResolutionScale = (value: EarthRenderPipelineResolutionScale): EarthRenderPipelineResolutionScale => {
  if (value === 'auto' || (typeof value === 'number' && value > 0 && value <= 1)) return value

  throw new Error(`resolutionScale must be 'auto' or a number in (0, 1], not ${String(value)}: pass 1 for the canvas's full resolution.`)
}

/** Tells the console of a step `'auto'` took, once per step. */
const announceResolutionScale = (adaptive: AdaptiveResolutionScale): void => {
  const milliseconds = (adaptive.frameSeconds * 1000).toFixed(1)

  console.info(
    `Render pipeline: frames took ${milliseconds} ms, so 'auto' draws the scene at ${adaptive.resolutionScale.toFixed(2)} of the canvas's width and height; pass resolutionScale={1} to keep full resolution.`,
  )
}
