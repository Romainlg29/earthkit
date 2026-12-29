import type { UniformNode } from 'three/webgpu'
import { type Camera, Matrix4, Vector3 } from 'three'
import { MOST_CIRRUS_STEPS } from './cirrus.js'
import type { CloudShading } from './cloudShading.js'
import { type CloudState, drawnThicknessMeters } from './cloudSettings.js'
import { type CloudViewNodes } from './cloudNodes.js'
import { cloudNearFade } from './shell.js'
import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { uniform } from 'three/tsl'

/**
 * What the camera's uniforms read from their clouds as they follow a render: the layer's shading and settings, its fade
 * to the flat map, whether a settling frame is drawn, and where to say that the view changed and how much shows.
 *
 * @internal
 */
export interface CloudViewer {
  shading: CloudShading
  state: () => CloudState
  morphVisibility: () => number
  drawingSettleFrame: () => boolean
  viewChanged: () => void
  shown: (visibility: number) => void
}

const scratchPosition = new Vector3()

/** From farther above cirrus than this, metres, its thickness and the trails of its ice span a few pixels. */
const CIRRUS_THICKNESS_REACH_METERS = 200_000

/**
 * How much of the layer shows to a camera at this height above the ellipsoid, 0 to 1: a flat sheet fades within about a
 * kilometre of it, above or below, and inside it; volumetric clouds stay, to fly through, and so does the near layer that stands in for them.
 *
 * @internal
 */
export const layerNearFade = (shading: CloudShading, state: CloudState, heightMeters: number): number =>
  shading.volumeLookKilometers.value > 0 || shading.streaks.value > 0
    ? 1
    : cloudNearFade(Math.max(state.altitudeMeters - heightMeters, heightMeters - state.altitudeMeters - drawnThicknessMeters(state), 0))

/**
 * The uniforms that follow the camera a pipeline renders with, made per build so that each pipeline (or earth) keeps
 * its own: the camera's position, the shell's quadratic in double precision, and the fade near the shell and on the
 * flat map. Whichever of them a shader reads first updates them all (a few dozen flops).
 *
 * @internal
 */
export const createCloudViewNodes = (camera: Camera, viewer: CloudViewer): CloudViewNodes => {
  const nodes: CloudViewNodes = {
    cameraKilometers: uniform(new Vector3()),
    scaledCamera: uniform(new Vector3()),
    scaledOffset: uniform(0),
    scaledCameraBase: uniform(new Vector3()),
    scaledOffsetBase: uniform(0),
    scaledCameraTop: uniform(new Vector3()),
    scaledOffsetTop: uniform(0),
    visibility: uniform(1),
    cirrusSteps: uniform(1),
    morphVisibility: uniform(1),
  }
  const scale = (target: Vector3, position: Vector3, inverse: Vector3): number =>
    target.set((position.x / 1000) * inverse.x, (position.y / 1000) * inverse.y, (position.z / 1000) * inverse.z).lengthSq() - 1
  // Every one of these uniforms asks for it; once per render is enough.
  let lastRender: unknown = null
  const lastMatrixWorld = new Matrix4()
  const follow = (frame: { renderId?: number; frameId?: number }): void => {
    const render = frame.renderId ?? frame.frameId

    if (render !== undefined && render === lastRender) return

    lastRender = render ?? null
    camera.updateMatrixWorld()
    // While the view changes, and a few frames after, the clouds rebuilt from the frames before are still converging. So
    // after any frame drawn for something else (the terrain in front of them changes as tiles load).
    if (!lastMatrixWorld.equals(camera.matrixWorld) || !viewer.drawingSettleFrame()) {
      lastMatrixWorld.copy(camera.matrixWorld)
      viewer.viewChanged()
    }

    const position = scratchPosition.setFromMatrixPosition(camera.matrixWorld)

    nodes.cameraKilometers.value.copy(position).divideScalar(1000)
    nodes.scaledOffset.value = scale(nodes.scaledCamera.value, position, viewer.shading.inverseRadii.value)
    nodes.scaledOffsetBase.value = scale(nodes.scaledCameraBase.value, position, viewer.shading.inverseBaseRadii.value)
    nodes.scaledOffsetTop.value = scale(nodes.scaledCameraTop.value, position, viewer.shading.inverseTopRadii.value)
    const height = getHeightAboveEllipsoidMeters(position)

    nodes.cirrusSteps.value = height - viewer.state().altitudeMeters > CIRRUS_THICKNESS_REACH_METERS ? 1 : MOST_CIRRUS_STEPS
    nodes.morphVisibility.value = viewer.morphVisibility()
    nodes.visibility.value = nodes.morphVisibility.value * layerNearFade(viewer.shading, viewer.state(), height)
    // Raining under the base, the shafts show (and want their frames) though the clouds fade near it.
    const raining = viewer.shading.showerExtinction.value > 0 && nodes.scaledOffsetBase.value < 0

    viewer.shown(raining ? nodes.morphVisibility.value : nodes.visibility.value)
  }

  for (const node of Object.values(nodes)) (node as UniformNode<'float', number>).onRenderUpdate(follow)

  return nodes
}
