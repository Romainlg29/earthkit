import { Scene } from 'three'
import { QuadMesh, NodeMaterial, WebGPURenderer, type Node, type NodeBuilder } from 'three/webgpu'

interface ShaderBackend {
  createNodeBuilder(
    object: QuadMesh,
    renderer: WebGPURenderer,
  ): NodeBuilder & {
    build(): void
    // oxlint-disable-next-line earthkit/no-glsl -- three's name for the shader its node builder wrote
    fragmentShader: string
    scene: Scene
    material: NodeMaterial
    camera: unknown
  }
}

/** The WGSL three writes for a full-screen pass that outputs `node`, without a GPU: to count what it evaluates. */
export const generateFragmentShader = (node: Node): string => {
  const canvas = { addEventListener: () => {}, removeEventListener: () => {}, style: {}, width: 4, height: 4 } as unknown as HTMLCanvasElement
  const renderer = new WebGPURenderer({ canvas })

  // What `init` sets up, which needs a GPU: no shared bind groups, and no optional feature.
  Object.assign(renderer, { _bindings: undefined, hasFeature: () => false })
  const material = new NodeMaterial()

  material.fragmentNode = node
  const quad = new QuadMesh(material)
  const builder = (renderer as unknown as { backend: ShaderBackend }).backend.createNodeBuilder(quad, renderer)

  builder.scene = new Scene()
  builder.material = material
  builder.camera = quad.camera
  builder.build()

  // oxlint-disable-next-line earthkit/no-glsl -- three's name for the shader its node builder wrote
  return builder.fragmentShader
}
