import { createStore } from '../../src/core/store.js'
import { Mesh, PerspectiveCamera, Scene } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Atmosphere } from '../../src/core/Atmosphere.js'
import { Earth } from '../../src/core/Earth.js'
import { EarthRenderPipeline } from '../../src/core/EarthRenderPipeline.js'
import { PLUGIN_API_VERSION } from '../../src/plugins/plugin.js'
import { RenderPassRegistry, type RenderPassDefinition } from '../../src/plugins/renderPasses.js'
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME, TranslucentCompositeNode, TranslucentPassNode } from '../../src/core/TranslucentPass.js'

export const camera = new PerspectiveCamera()

/** A pass's own output, through the pipeline's `select(present, output, input)` that skips it once removed. */
export const passOutput = (node: Node): Node => {
  const conditional = node as Node & { condNode?: unknown; ifNode?: Node }

  return conditional.condNode !== undefined && conditional.ifNode !== undefined ? conditional.ifNode : node
}

/** A pass that records its input and returns a fresh node, so the chain can be read back. */
export const recordingPass = (
  name: string,
  stage: RenderPassDefinition['stage'],
  log: Array<{ name: string; input: Node }>,
  order?: number,
): RenderPassDefinition & { output: Node } => {
  const output = vec4(0, 0, 0, 1) as unknown as Node
  const build: RenderPassDefinition['build'] = ({ color }) => {
    log.push({ name, input: color })

    return output
  }

  return { name, stage, order, output, build }
}

export const fakeRenderPipeline = () =>
  ({ outputNode: null as Node | null, outputColorTransform: true, needsUpdate: false }) as unknown as RenderPipeline & { outputNode: Node }

export const fakeScenePass = (color: Node, depth: Node): PassNode =>
  ({ getTextureNode: (name: string) => (name === 'output' ? color : depth) }) as unknown as PassNode

export const fakeAtmosphere = () => {
  const output = vec4(1, 1, 1, 1) as unknown as Node
  const createAerialPerspective = vi.fn(() => output)

  return { atmosphere: { createAerialPerspective, store: createStore({}), reportDrawn: () => {} } as unknown as Atmosphere, createAerialPerspective, output }
}
