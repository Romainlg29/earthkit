import { UnsignedByteType, type Material } from 'three'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import { Fn, rtt, select, vec3, vec4 } from 'three/tsl'
import { Node, type UniformNode } from 'three/webgpu'

import type { RegisteredRenderPass, RenderPassDefinition, RenderPassResource } from '../plugins/renderPasses.js'
import { interleavedGradientNoise } from './screenNodes.js'

/** The part of three's `RTTNode` the render scale sets: FXAA's input, the composite's target. */
export interface ScalableTarget {
  setResolutionScale(resolutionScale: number): unknown
}

/** Whether `node` is a three `RTTNode` sized from the canvas (`rtt(node)` without a width and height). */
export const isAutoResizedTarget = (node: unknown): node is ScalableTarget => {
  const { isRTTNode, autoResize } = node as { isRTTNode?: boolean; autoResize?: boolean }

  return isRTTNode === true && autoResize === true
}

/**
 * The built-in antialiasing, registered in the `display` stage after every other pass. `onComposite` receives the
 * material that draws everything before it into FXAA's input (the frame's largest shader: aerial perspective, sky,
 * the passes), to compile in the background, that input's target, which the render scale sizes, and FXAA's output.
 */
export const createFxaaEntry = (onComposite: (material: Material | null, target: ScalableTarget | null, output: Node) => void): RegisteredRenderPass => {
  const definition: RenderPassDefinition = {
    name: 'fxaa',
    stage: 'display',
    order: Number.MAX_SAFE_INTEGER,
    build: ({ color, disposeOnRebuild }) => {
      // FXAA samples neighbours, so it needs a texture. A pass before it may hand one over (its own `rtt`): the composite
      // is drawn into that, which the render scale then sizes.
      if ((color as Node & { isTextureNode?: boolean }).isTextureNode === true) {
        const output = fxaa(color as never) as unknown as Node

        onComposite(null, isAutoResizedTarget(color) ? color : null, output)

        return output
      }

      // 8 bits are enough for display-referred colour: a quarter of the default half-float target's memory.
      const input = rtt(color, null, null, { type: UnsignedByteType, depthBuffer: false })

      disposeOnRebuild(input as unknown as RenderPassResource)
      // Three r187's RTTNode draws with its `_quadMesh`.
      const material = (input as unknown as { _quadMesh?: { material?: Material } })._quadMesh?.material
      const output = fxaa(input as never) as unknown as Node

      onComposite(material ?? null, input as unknown as ScalableTarget, output)

      return output
    },
  }

  return { definition, order: Number.MAX_SAFE_INTEGER, sequence: 0 }
}

/**
 * Display-referred colour plus noise of up to half an 8-bit step either way, from Jimenez's interleaved gradient
 * noise (2014): cheap, no texture, and evenly spread at every scale, so it reads as grain only under a magnifier.
 */
export const dither = (color: Node): Node => {
  const offset = interleavedGradientNoise().sub(0.5).div(255)
  const rgba = color as Node<'vec4'>

  return vec4(rgba.rgb.add(vec3(offset)), rgba.a) as unknown as Node
}

/** Whether `resource`, handed over by a pass, is a texture that `color` is rendered to (`rtt(color)`, `convertToTexture(color)`). */
export const isCopyOf = (resource: RenderPassResource, color: Node): boolean => {
  const { isRTTNode, node } = resource as { isRTTNode?: boolean; node?: Node }

  return isRTTNode === true && node === color
}

/**
 * A pass's `output` while `presence` is 1, else its `input`. The input goes into a variable first: a bare `select` writes
 * the whole graph of the input into both of its branches, so the shader doubled with every pass (5.6 MB of WGSL for five).
 */
export class PassPresenceNode extends Node {
  constructor(
    readonly presence: UniformNode<'float', number>,
    readonly output: Node,
    readonly input: Node,
  ) {
    super('vec4')
  }

  override setup(): Node {
    return Fn(() => {
      const kept = vec4(this.input as Node<'vec4'>).toVar()

      return select(this.presence.greaterThan(0.5), this.output, kept)
    })() as unknown as Node
  }
}
