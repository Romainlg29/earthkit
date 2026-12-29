import type { Camera, Object3D } from 'three'
import { renderOutput } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { RegisteredRenderPass, RenderPassInspection, RenderPassResource, RenderPassStage } from '../plugins/renderPasses.js'
import type { Atmosphere } from './Atmosphere.js'
import { dither } from './renderPipelineNodes.js'
import { disposeAll } from './renderPipelineSupport.js'

/**
 * One step of a build, with what it was built from, for the next build to reuse (`EarthRenderPipeline.builtSteps`).
 *
 * @internal
 */
export interface BuiltStep {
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

/** A step built now: what it read, what it made, and what it owns. */
interface KeptStep {
  input: Node
  output: Node
  owned: RenderPassResource[]
  variant?: string
}

/** Keys of the steps that are not passes: the aerial perspective, the tone mapping to display colour, the dithering. */
const AERIAL_PERSPECTIVE_STEP = {}
const DISPLAY_STEP = {}
const DITHER_STEP = {}

/**
 * What a build reads: the inputs, the passes in order, the steps of the last build, and how a pass's output stays
 * shown only while it is registered.
 *
 * @internal
 */
export interface PipelineBuildOptions {
  previousSteps: ReadonlyMap<object, BuiltStep>
  depth: Node
  camera: Camera
  scene: Object3D | null
  atmosphere: Atmosphere | null
  passes: readonly RegisteredRenderPass[]
  requestFrame: () => void
  present: (registered: RegisteredRenderPass, input: Node, output: Node, owned: readonly RenderPassResource[]) => Node
}

/**
 * One build of an `EarthRenderPipeline`'s output: runs the stages, reusing the steps whose inputs did not change, and
 * gathers the steps, the resources and the report.
 *
 * @internal
 */
export class PipelineBuild {
  readonly steps = new Map<object, BuiltStep>()
  readonly resources: RenderPassResource[] = []
  readonly report: RenderPassInspection[] = []
  /** False once a `display` pass or the dithering ran. */
  outputColorTransform = true

  constructor(protected readonly options: PipelineBuildOptions) {}

  /** The step `key` built from `input` last time, if every input is the same; it is then kept for the next build. */
  reuse(key: object, input: Node, variant = ''): BuiltStep | null {
    const { previousSteps, depth, camera, scene, atmosphere } = this.options
    const step = previousSteps.get(key)

    if (step === undefined || step.input !== input || step.variant !== variant) return null

    if (step.depth !== depth || step.camera !== camera || step.scene !== scene || step.atmosphere !== atmosphere) return null

    this.steps.set(key, step)
    this.resources.push(...step.owned)

    return step
  }

  /** Keeps a step built now for the next build, and returns its output. */
  keep(key: object, { input, output, owned, variant = '' }: KeptStep): Node {
    const { depth, camera, scene, atmosphere } = this.options

    this.steps.set(key, { input, depth, camera, scene, atmosphere, variant, output, owned })

    return output
  }

  /** Runs the passes of a stage in order over `input`, and returns the stage's colour. */
  runStage(stage: RenderPassStage, input: Node): Node {
    let current = input

    for (const registered of this.options.passes) {
      if (registered.definition.stage === stage) current = this.runPass(registered, current)
    }

    return current
  }

  /** The aerial perspective over the `scene` stage's colour, when an atmosphere is composited. */
  addAerialPerspective(input: Node): Node {
    const atmosphere = this.options.atmosphere

    if (atmosphere === null) return input

    // The options it reads when built: one changed since builds it again.
    const variant = `${atmosphere.aerialPerspectiveVolume}:${atmosphere.lightShafts}:${atmosphere.store.getState().starFieldRevision}`
    const built = this.reuse(AERIAL_PERSPECTIVE_STEP, input, variant)

    if (built !== null) return built.output

    const aerialPerspective = atmosphere.createAerialPerspective(input, this.options.depth, this.options.camera)

    // Freed by the build that drops it: it holds a reference on its camera's aerial-perspective volume, when it reads one.
    this.resources.push(aerialPerspective as unknown as RenderPassResource)

    return this.keep(AERIAL_PERSPECTIVE_STEP, { input, output: aerialPerspective, owned: [aerialPerspective as unknown as RenderPassResource], variant })
  }

  /** The tone mapping to display colour, the dithering and the `display` stage, when any of them runs. */
  addDisplay(radiance: Node, dithering: boolean): Node {
    const hasDisplayPasses = this.options.passes.some(({ definition }) => definition.stage === 'display')
    const dithers = dithering && this.options.atmosphere !== null

    if (!hasDisplayPasses && !dithers) return radiance

    // Display passes and the dithering work on tone-mapped colour in the output colour space, so that transform
    // runs first, here. The dithering goes before the display passes: FXAA reads an 8-bit copy, which would
    // band the sky before any later noise could help.
    const displayColor =
      this.reuse(DISPLAY_STEP, radiance)?.output ??
      this.keep(DISPLAY_STEP, { input: radiance, output: renderOutput(radiance as never) as unknown as Node, owned: [] })
    const dithered = dithers
      ? (this.reuse(DITHER_STEP, displayColor)?.output ?? this.keep(DITHER_STEP, { input: displayColor, output: dither(displayColor), owned: [] }))
      : displayColor

    this.outputColorTransform = false

    return this.runStage('display', dithered)
  }

  protected runPass(registered: RegisteredRenderPass, input: Node): Node {
    const { name, stage } = registered.definition
    const entry: RenderPassInspection = { name, stage, order: registered.order, active: true, timing: 'fused' }
    // Keyed by the registration: a pass registered again (with new settings in its build) builds again.
    const built = this.reuse(registered, input)
    let current = input

    if (built === null) current = this.buildPass(registered, input, entry)
    else {
      current = built.output
      if (built.owned.length > 0) entry.timing = 'unavailable'
    }

    this.report.push(entry)

    return current
  }

  protected buildPass(registered: RegisteredRenderPass, input: Node, entry: RenderPassInspection): Node {
    const { definition } = registered
    const { depth, camera, scene, atmosphere, requestFrame } = this.options
    const owned: RenderPassResource[] = []

    try {
      const output = definition.build({
        color: input as Node<'vec4'>,
        depth: depth as Node<'float'>,
        camera,
        scene,
        atmosphere,
        disposeOnRebuild: resource => void owned.push(resource),
        requestFrame,
      })

      if ((output as { isNode?: boolean } | null | undefined)?.isNode !== true) throw new Error("build must return a node (the stage's new colour)")

      const current = this.keep(registered, { input, output: this.options.present(registered, input, output, owned), owned })

      this.resources.push(...owned)
      if (owned.length > 0) entry.timing = 'unavailable'

      return current
    } catch (error) {
      disposeAll(owned)
      entry.active = false
      entry.error = (error as Error)?.message ?? String(error)
      console.error(`Render pass "${definition.name}" failed to build and is skipped: ${entry.error}. Fix its build function.`, error)

      return input
    }
  }
}
