import { array, float, vec4, vertexIndex } from 'three/tsl'

/**
 * The clip-space position of a triangle that covers the whole target, by vertex index: `QuadMesh`'s own, for a pass
 * drawn with any camera (`renderer.render(quad, camera)`) rather than `QuadMesh.render`'s fixed one.
 */
export const fullScreenTriangleVertex = /*#__PURE__*/ vec4(
  array([float(-1), float(-1), float(3)]).element(vertexIndex),
  array([float(3), float(-1), float(-1)]).element(vertexIndex),
  0,
  1,
)
