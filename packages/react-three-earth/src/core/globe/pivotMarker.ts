// Pivot material adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06,
// itself ported from 3DTilesRendererJS's PivotPointMesh (Apache-2.0).
import { Mesh, PlaneGeometry, Vector2, type Material } from 'three'
import { cameraProjectionMatrix, Fn, fwidth, modelViewMatrix, positionGeometry, screenDPR, screenSize, smoothstep, uniform, uv, vec4 } from 'three/tsl'
import { NodeMaterial } from 'three/webgpu'

const drawingBufferScratch = /*#__PURE__*/ new Vector2()

/** A ring of constant size on the screen, drawn over everything, at its mesh's position. */
const createPivotMaterial = (): Material => {
  const size = uniform(15).mul(screenDPR)
  const thickness = uniform(2).mul(screenDPR)
  const opacity = uniform(0.5)
  // Sized in the canvas's pixels, not the scene pass's (`screenSize`): the render scale draws it smaller than the canvas.
  const canvasWidth = uniform(1).onRenderUpdate(({ renderer }) => Math.max(renderer?.getDrawingBufferSize(drawingBufferScratch).x ?? 1, 1))

  const material = new NodeMaterial()

  material.depthWrite = false
  material.depthTest = false
  material.transparent = true

  material.vertexNode = Fn(() => {
    const aspect = screenSize.x.div(screenSize.y)
    const offset = uv().mul(2).sub(1).toVar()

    offset.y.mulAssign(aspect)
    const screenPoint = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionGeometry, 1)).toVar()

    screenPoint.xy.addAssign(offset.mul(size.add(thickness)).mul(screenPoint.w).div(canvasWidth))

    return screenPoint
  })()

  material.outputNode = Fn(() => {
    const halfThickness = thickness.mul(0.5)
    const planeDimension = size.add(thickness)
    const ringOffset = planeDimension.sub(halfThickness).sub(2).div(planeDimension)
    const texelThickness = halfThickness.div(planeDimension)
    const distance = uv().mul(2).sub(1).length().sub(ringOffset).abs()
    const width = fwidth(distance).mul(0.5)
    const alpha = smoothstep(texelThickness.sub(width), texelThickness.add(width), distance)

    return vec4(1, 1, 1, opacity.mul(alpha.oneMinus()))
  })()

  return material
}

/** The marker shown at the point the camera turns about: a screen-sized ring, never raycast. */
export const createPivotMarker = (): Mesh => {
  const marker = new Mesh(new PlaneGeometry(0, 0), createPivotMaterial())

  marker.renderOrder = Infinity
  marker.frustumCulled = false
  marker.raycast = () => {}
  marker.name = 'pivot marker'

  return marker
}
