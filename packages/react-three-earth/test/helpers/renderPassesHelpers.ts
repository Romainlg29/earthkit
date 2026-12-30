import { createStore } from '../../src/core/store.js'
import { PerspectiveCamera } from 'three'
import { vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { vi } from 'vitest'

import type { Atmosphere } from '../../src/core/Atmosphere.js'
import { PassPresenceNode } from '../../src/core/renderPipelineNodes.js'
import { type RenderPassDefinition } from '../../src/plugins/renderPasses.js'

export const createCamera = () => new PerspectiveCamera()

/** A pass's own output, through the pipeline's `PassPresenceNode` that skips it once removed. */
export const passOutput = (node: Node): Node => {
  return node instanceof PassPresenceNode ? node.output : node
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
  ({ renderer: {}, outputNode: null as Node | null, outputColorTransform: true, needsUpdate: false }) as unknown as RenderPipeline & { outputNode: Node }

export const fakeScenePass = (color: Node, depth: Node, ownScale = 1): PassNode => {
  const state = { scale: ownScale }

  return {
    getTextureNode: (name: string) => (name === 'output' ? color : depth),
    setResolutionScale: vi.fn((scale: number) => void (state.scale = scale)),
    getResolutionScale: () => state.scale,
  } as unknown as PassNode
}

export const fakeAtmosphere = () => {
  const output = vec4(1, 1, 1, 1) as unknown as Node
  const createAerialPerspective = vi.fn(() => output)

  return { atmosphere: { createAerialPerspective, store: createStore({}), reportDrawn: () => {} } as unknown as Atmosphere, createAerialPerspective, output }
}
