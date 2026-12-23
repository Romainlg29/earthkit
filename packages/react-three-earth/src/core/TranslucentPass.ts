import {
  Color,
  DepthTexture,
  DoubleSide,
  FloatType,
  Layers,
  NoBlending,
  RedFormat,
  RenderTarget,
  UnsignedByteType,
  type Camera,
  type Light,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type Texture,
} from 'three'
import { float, Fn, If, max, select, isBackgroundDepth, mix, property, uv, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, Node, PassNode, type NodeBuilder, type NodeFrame, type TextureNode } from 'three/webgpu'

import type { RenderPassDefinition } from '../plugins/renderPasses.js'
import type { Atmosphere } from './Atmosphere.js'
import { discardMultisampledColor } from './multisampledColor.js'
import { createScreenCameraNodes, forEachNeighbouringDepth, screenViewDirection, viewZFromDepth } from './screenNodes.js'

/**
 * The layer of see-through geometry that the atmosphere hazes at its own distance (`object.layers.set(TRANSLUCENT_LAYER)`):
 * in the opaque pass, transparent faces write no depth, so their haze goes by what stands behind them. Objects on this
 * layer are drawn in a pass of their own after the atmosphere, hazed at their nearest face. Their materials need
 * `transparent: true`. The pass runs while `earth.renderPasses.retainTranslucentPass()` is held: move objects to the layer
 * only while `earth.renderPasses.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)`. See the atmosphere-and-sun skill.
 */
export const TRANSLUCENT_LAYER = 30

/** The name the translucent pass is registered under in `earth.renderPasses`. */
export const TRANSLUCENT_RENDER_PASS_NAME = 'translucent'

const translucentLayers = new Layers()

translucentLayers.set(TRANSLUCENT_LAYER)

const savedClearColor = new Color()

/**
 * Writes the nearest face's depth and no colour, after the colour is drawn (see `TranslucentPassNode`). Without blending:
 * WebGPU refuses one that reads an alpha its target does not have.
 */
const depthOnlyMaterial = new MeshBasicNodeMaterial({ colorWrite: false, side: DoubleSide, blending: NoBlending })

depthOnlyMaterial.name = 'TranslucentDepthOnly'

/**
 * Draws the objects on `TRANSLUCENT_LAYER` (and nothing else) into a colour and depth target of their own, over a
 * transparent black clear: premultiplied colour with coverage in alpha. Lights the scene camera sees light them.
 * The colour is drawn first, with the materials' own depth writes (none, for see-through ones), so faces behind faces
 * blend; then the layer's depth alone, in a target of its own, so the composite knows the nearest face. Skips the
 * drawing while no visible object is on the layer, once its target is clear.
 *
 * @example
 * ```ts
 * import { TranslucentPassNode } from '@earthkit/globe/nodes'
 * import type { PerspectiveCamera, Scene } from 'three'
 *
 * declare const scene: Scene
 * declare const camera: PerspectiveCamera
 *
 * // Colour and depth of the objects on TRANSLUCENT_LAYER, to composite with a TranslucentCompositeNode.
 * const pass = new TranslucentPassNode(scene, camera)
 * const translucentColor = pass.getTextureNode('output')
 * const translucentDepth = pass.getTextureNode('depth')
 * ```
 */
export class TranslucentPassNode extends PassNode {
  static get type(): string {
    return 'TranslucentPassNode'
  }

  /** Whether the target holds nothing: drawn at least once, with no object on the layer that time. */
  protected targetClear = false
  /** Lights given the layer for one render, to take it off again after. */
  protected readonly lightsGivenLayer: Light[] = []
  /** The nearest faces' depth. One sample per pixel: drawn into the colour's multisampled target it took twice the colour's time. */
  protected readonly nearestDepth: RenderTarget & { depthTexture: DepthTexture }

  /** `requestFrame`: asks for another frame, once a material that reads the picture under it can be drawn with it. */
  constructor(
    scene: Object3D,
    camera: Camera,
    protected readonly requestFrame: () => void = () => {},
  ) {
    // Nothing reads the depth the colour is drawn with after the pass.
    super(PassNode.COLOR, scene, camera, { storeMultisampledDepthBuffer: false, resolveDepthBuffer: false })
    this.setLayers(translucentLayers)
    const depthTexture = new DepthTexture(1, 1)

    depthTexture.isRenderTargetTexture = true
    depthTexture.name = 'depth'
    // A render target needs a colour: the smallest there is, never written.
    this.nearestDepth = new RenderTarget(1, 1, { format: RedFormat, type: UnsignedByteType, depthTexture }) as RenderTarget & { depthTexture: DepthTexture }
    this.nearestDepth.texture.name = 'TranslucentDepthOnly'
  }

  /** `'depth'`: the nearest faces', not what the colour was drawn with. */
  override getTexture(name: string): Texture {
    return name === 'depth' ? this.nearestDepth.depthTexture : super.getTexture(name)
  }

  override setup(builder: NodeBuilder): ReturnType<PassNode['setup']> {
    if (builder.renderer.reversedDepthBuffer) this.nearestDepth.depthTexture.type = FloatType

    discardMultisampledColor(this, builder.renderer, this.requestFrame)

    return super.setup(builder)
  }

  override dispose(): void {
    super.dispose()
    this.nearestDepth.dispose()
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const { scene, camera, renderTarget: colorTarget } = this
    const lights = this.lightsGivenLayer

    lights.length = 0
    let hasObjects = false

    // The scene pass draws with the camera's layers: the lights it uses light the translucent objects too.
    scene.traverseVisible(object => {
      if ((object as Light).isLight) {
        if (object.layers.test(camera.layers) && !object.layers.isEnabled(TRANSLUCENT_LAYER)) lights.push(object as Light)
      } else if (!hasObjects && object.layers.isEnabled(TRANSLUCENT_LAYER)) {
        hasObjects = true
      }
    })
    if (!hasObjects && this.targetClear) return undefined

    this.targetClear = !hasObjects

    const renderer = frame.renderer!
    const sceneWithBackground = scene as Partial<Scene> & { backgroundNode?: unknown }
    const background = sceneWithBackground.background ?? null
    const backgroundNode = sceneWithBackground.backgroundNode ?? null

    renderer.getClearColor(savedClearColor)
    const clearAlpha = renderer.getClearAlpha()

    for (const light of lights) light.layers.enable(TRANSLUCENT_LAYER)

    // Cleared to nothing, so the composite sees coverage 0 where no translucent object stands.
    if (background !== null) sceneWithBackground.background = null

    if (backgroundNode !== null) sceneWithBackground.backgroundNode = null

    renderer.setClearColor(0x000000, 0)
    try {
      super.updateBefore(frame)
      this.overrideMaterial = depthOnlyMaterial
      this.renderTarget = this.nearestDepth
      super.updateBefore(frame)

      return undefined
    } finally {
      this.overrideMaterial = null
      this.renderTarget = colorTarget
      renderer.setClearColor(savedClearColor, clearAlpha)
      if (background !== null) sceneWithBackground.background = background

      if (backgroundNode !== null) sceneWithBackground.backgroundNode = backgroundNode

      for (const light of lights) light.layers.disable(TRANSLUCENT_LAYER)

      lights.length = 0
    }
  }
}

/**
 * What the translucent pass drew at the pixel, for the passes composed after it in the same output (`getTranslucentOnScreen`):
 * its light, hazed and premultiplied, with its coverage in alpha (0 where it drew nothing), and how far along the pixel's
 * ray its nearest face is.
 *
 * @example
 * ```ts
 * import type { TranslucentOnScreen } from '@earthkit/globe/nodes'
 *
 * declare const translucent: TranslucentOnScreen
 * const coverage = translucent.color.a
 * ```
 */
export interface TranslucentOnScreen {
  readonly color: Node<'vec4'>
  readonly distanceMeters: Node<'float'>
}

/** What each pipeline's translucent pass draws, by the scene depth it reads (one per pipeline). */
const translucentByDepth = new WeakMap<object, TranslucentOnScreen>()

/**
 * What the translucent pass drew over the scene of this `depth` (a render pass's input), or null when no pass was built. A pass that
 * draws something behind see-through objects takes their light off the colour, draws, and puts it back, as
 * `@earthkit/clouds` does. Read it after the pass's `color`, which draws it.
 *
 * @example
 * ```ts
 * import { getTranslucentOnScreen } from '@earthkit/globe/nodes'
 * import type { RenderPassInputs } from '@earthkit/globe/plugin'
 *
 * declare const inputs: RenderPassInputs
 *
 * const translucent = getTranslucentOnScreen(inputs.depth)
 * ```
 */
export const getTranslucentOnScreen = (depth: object): TranslucentOnScreen | null => translucentByDepth.get(depth) ?? null

/**
 * An output over the scene of this `depth` is built without the translucent pass: the passes after it read none.
 *
 * @internal
 */
export const forgetTranslucentOnScreen = (depth: object): void => void translucentByDepth.delete(depth)

/**
 * What a `TranslucentCompositeNode` composites: the stage's colour and depth, the translucent pass's colour and
 * depth, the camera, and the atmosphere that hazes the translucent faces (null for none).
 *
 * @example
 * ```ts
 * import type { TranslucentCompositeOptions } from '@earthkit/globe/nodes'
 *
 * declare const options: TranslucentCompositeOptions
 * console.log(options.atmosphere)
 * ```
 */
export interface TranslucentCompositeOptions {
  colorNode: Node<'vec4'>
  depthNode: Node<'float'>
  translucentColorNode: Node<'vec4'>
  translucentDepthNode: Node<'float'>
  camera: Camera
  atmosphere: Atmosphere | null
  /** Shader variables to leave what is drawn in, for the passes after this one. Default: null. */
  onScreen?: TranslucentOnScreen | null
}

/**
 * Composites the translucent pass over the stage's colour: each pixel's translucent colour is hazed at the distance
 * of its nearest translucent face (`Atmosphere.createAerialPerspectiveAlongRay`) and goes over the colour, unless
 * opaque geometry stands nearer. Without an atmosphere it goes over unhazed.
 *
 * @example
 * ```ts
 * import { TranslucentCompositeNode, TranslucentPassNode } from '@earthkit/globe/nodes'
 * import type { Atmosphere } from '@earthkit/globe'
 * import type { Node, PerspectiveCamera, Scene } from 'three/webgpu'
 *
 * declare const scene: Scene
 * declare const camera: PerspectiveCamera
 * declare const atmosphere: Atmosphere
 * declare const color: Node<'vec4'>
 * declare const depth: Node<'float'>
 *
 * const pass = new TranslucentPassNode(scene, camera)
 * const composite = new TranslucentCompositeNode({
 *   colorNode: color,
 *   depthNode: depth,
 *   translucentColorNode: pass.getTextureNode('output') as unknown as Node<'vec4'>,
 *   translucentDepthNode: pass.getTextureNode('depth') as unknown as Node<'float'>,
 *   camera,
 *   atmosphere,
 * })
 * ```
 */
export class TranslucentCompositeNode extends Node {
  static get type(): string {
    return 'TranslucentCompositeNode'
  }

  readonly colorNode: Node<'vec4'>
  readonly depthNode: Node<'float'>
  readonly translucentColorNode: Node<'vec4'>
  readonly translucentDepthNode: Node<'float'>
  readonly camera: Camera
  readonly atmosphere: Atmosphere | null
  readonly onScreen: TranslucentOnScreen | null

  constructor({ colorNode, depthNode, translucentColorNode, translucentDepthNode, camera, atmosphere, onScreen = null }: TranslucentCompositeOptions) {
    super('vec4')
    this.colorNode = colorNode
    this.depthNode = depthNode
    this.translucentColorNode = translucentColorNode
    this.translucentDepthNode = translucentDepthNode
    this.camera = camera
    this.atmosphere = atmosphere
    this.onScreen = onScreen
  }

  override setup(builder: NodeBuilder): Node<'vec4'> {
    const camera = this.camera as PerspectiveCamera
    const { projectionMatrixInverse, near, far } = createScreenCameraNodes(camera)
    const toViewZ = (depth: Node<'float'>) => viewZFromDepth(depth, near, far)
    const atmosphere = this.atmosphere
    const alongRay = atmosphere?.createAerialPerspectiveAlongRay(camera) ?? null
    const { colorNode, depthNode, translucentColorNode, translucentDepthNode, onScreen } = this

    return Fn(() => {
      // GLSL leaves a variable undefined until it is written.
      onScreen?.color.assign(vec4(0))
      const behind = vec4(colorNode).toVar()
      const front = vec4(translucentColorNode).toConst()

      If(front.a.greaterThan(0), () => {
        const frontDepth = vec4(translucentDepthNode).x.toConst()
        const sceneDepth = vec4(depthNode).x.toConst()
        // A multisampled edge pixel can have coverage but a background depth sample: it takes its nearest neighbour's.
        const frontViewZ = toViewZ(frontDepth).toVar()
        const frontHasDepth = isBackgroundDepth(frontDepth).not().toVar()

        If(frontHasDepth.not(), () => {
          this.nearestNeighbourViewZ(toViewZ, frontViewZ, frontHasDepth)
        })
        // View z is negative ahead of the camera: the larger, the nearer.
        const hidden = frontHasDepth.and(isBackgroundDepth(sceneDepth).not()).and(toViewZ(sceneDepth).greaterThan(frontViewZ))

        If(hidden.not(), () => {
          const light = front.rgb.toVar()

          if (alongRay !== null && atmosphere !== null) {
            If(frontHasDepth.and(atmosphere.context.opacity.greaterThan(0)), () => {
              const viewDirection = screenViewDirection(uv(), projectionMatrixInverse)
              const air = alongRay(frontViewZ.div(viewDirection.z))

              light.assign(mix(front.rgb, front.rgb.mul(air.transmittance).add(air.radiance.mul(front.a)), atmosphere.context.opacity))
            })
          }

          if (onScreen !== null) {
            If(frontHasDepth, () => {
              onScreen.color.assign(vec4(light, front.a))
              onScreen.distanceMeters.assign(frontViewZ.div(screenViewDirection(uv(), projectionMatrixInverse).z))
            })
          }

          const uncovered = float(1).sub(front.a)

          behind.assign(vec4(light.add(behind.rgb.mul(uncovered)), front.a.add(behind.a.mul(uncovered))))
        })
      })

      return behind
    })()
  }

  /**
   * Sets `viewZ` to the nearest translucent depth among the four pixels beside this one, and `found` when there is
   * one. Does nothing when the translucent depth is not a texture to sample around.
   */
  protected nearestNeighbourViewZ(toViewZ: (depth: Node<'float'>) => Node<'float'>, viewZ: Node<'float'>, found: Node<'bool'>): void {
    const depthTexture = this.translucentDepthNode as unknown as TextureNode

    if (!depthTexture.isTextureNode) return

    forEachNeighbouringDepth(depthTexture, depth => {
      const neighbourViewZ = toViewZ(depth)

      viewZ.assign(select(found, max(viewZ, neighbourViewZ), neighbourViewZ))
      found.assign(true)
    })
  }
}

/**
 * The built-in pass that draws `TRANSLUCENT_LAYER` after the atmosphere, first in the `radiance` stage (so bloom and
 * the like see it). Registered by `earth.renderPasses.retainTranslucentPass()`.
 */
export const TRANSLUCENT_RENDER_PASS: RenderPassDefinition = {
  name: TRANSLUCENT_RENDER_PASS_NAME,
  stage: 'radiance',
  order: -Number.MAX_SAFE_INTEGER,
  build: ({ color, depth, camera, atmosphere, scene, disposeOnRebuild, requestFrame }) => {
    if (scene === null) {
      throw new Error(
        'the translucent pass draws the scene again: attach the pipeline with attach(renderPipeline, scenePass, camera), or give attachInputs a scene',
      )
    }

    const pass = new TranslucentPassNode(scene, camera, requestFrame)

    disposeOnRebuild(pass)
    const onScreen: TranslucentOnScreen = { color: property('vec4') as unknown as Node<'vec4'>, distanceMeters: property('float') as unknown as Node<'float'> }

    translucentByDepth.set(depth, onScreen)

    return new TranslucentCompositeNode({
      colorNode: color,
      depthNode: depth,
      translucentColorNode: pass.getTextureNode('output') as unknown as Node<'vec4'>,
      translucentDepthNode: pass.getTextureNode('depth') as unknown as Node<'float'>,
      camera,
      atmosphere,
      onScreen,
    })
  },
}
