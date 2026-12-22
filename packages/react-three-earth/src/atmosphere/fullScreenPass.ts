import { LinearFilter, NoColorSpace, type Camera, type RenderTarget, type Texture } from 'three'
import { array, float, vec4, vertexIndex } from 'three/tsl'
import { NodeMaterial, QuadMesh, type ArrayCamera, type Node, type Renderer } from 'three/webgpu'

/**
 * The clip-space position of a triangle that covers the whole target, by vertex index: `QuadMesh`'s own, for a pass
 * drawn with any camera (`renderer.render(quad, camera)`) rather than `QuadMesh.render`'s fixed one.
 */
const fullScreenTriangleVertex = /*#__PURE__*/ vec4(
  array([float(-1), float(-1), float(3)]).element(vertexIndex),
  array([float(3), float(-1), float(-1)]).element(vertexIndex),
  0,
  1,
)

/**
 * The quad of a map drawn with the scene's camera (`drawMap`), so nodes that follow the rendered camera see that one: the
 * vertices fill the target whatever the camera. `placeholder` is its colour until a pass is built.
 */
export const createMapQuad = (materialName: string, name: string, placeholder: Node<'vec4'>): QuadMesh => {
  const material = new NodeMaterial()

  material.name = materialName
  material.fragmentNode = placeholder
  material.vertexNode = fullScreenTriangleVertex
  const quad = new QuadMesh(material)

  quad.frustumCulled = false
  quad.layers.enableAll()
  quad.name = name

  return quad
}

/** Names a map's texture and has it sampled smoothly, as plain numbers with no mipmaps. */
export const configureMapTexture = (texture: Texture, name: string): void => {
  texture.name = name
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.colorSpace = NoColorSpace
  texture.generateMipmaps = false
}

/**
 * Draws a full-screen quad into a target, with `camera` or the quad's own, and puts the renderer's state back. Nothing is
 * cleared, as every texel is written: while the pass compiles, the draw is skipped and the target keeps its content.
 *
 * @hot
 */
export const drawMap = (renderer: Renderer, target: RenderTarget, quad: QuadMesh, camera?: Camera): void => {
  const previousTarget = renderer.getRenderTarget()
  const previousCubeFace = renderer.getActiveCubeFace()
  const previousMipmapLevel = renderer.getActiveMipmapLevel()
  const previousAutoClear = renderer.autoClear

  renderer.autoClear = false
  try {
    renderer.setRenderTarget(target)
    if (camera === undefined) quad.render(renderer)
    // One view of a multi-view camera: an array camera would draw each of its viewports into the map.
    else renderer.render(quad, (camera as ArrayCamera).isArrayCamera ? ((camera as ArrayCamera).cameras[0] ?? camera) : camera)
  } finally {
    renderer.autoClear = previousAutoClear
    renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel)
  }
}
