import { Vector3 } from 'three'
import { cameraViewMatrix, clamp, diffuseColor, dot, mix, normalWorld, output, positionWorld, sRGBTransferEOTF, uniform, vec3, vec4 } from 'three/tsl'
import type { Node, NodeFrame } from 'three/webgpu'

import { tileDrawStateOf } from './tilesetState.js'

// One graph for every tile of every tileset, its values read from the object drawn: a node's cache key is its id, so
// nodes made per tile would give each tile a shader build of its own.

const WHITE = new Vector3(1, 1, 1)

const tileMorph = uniform(0).onObjectUpdate(({ object }: NodeFrame, self) => {
  self.value = tileDrawStateOf(object)?.morph ?? 0
})
/** 1 where a tile authored unlit shows its own colour: on the flat map, and without an atmosphere. */
const unlitShare = uniform(0).onObjectUpdate(({ object }: NodeFrame, self) => {
  const state = tileDrawStateOf(object)

  self.value = state === undefined || !state.tileset.hasAtmosphere ? 1 : state.morph
})
const flatMapLuminance = uniform(1).onObjectUpdate(({ object }: NodeFrame, self) => {
  const state = tileDrawStateOf(object)

  // Off the map (no atmosphere, on the globe) there is no exposure to undo.
  self.value = state === undefined || state.morph === 0 ? 1 : state.tileset.flatMapLuminance
})
const flatLightDirection = uniform(new Vector3(0, 0, 1)).onObjectUpdate(({ object }: NodeFrame, self) => {
  self.value = tileDrawStateOf(object)?.tileset.flatLightDirection ?? WHITE
})
const illumination = uniform(new Vector3(1, 1, 1)).onObjectUpdate(({ object }: NodeFrame, self) => {
  self.value = tileDrawStateOf(object)?.tileset.illumination ?? WHITE
})

/** Diameter of a point of a point cloud, in CSS pixels. */
export const pointSizeNode = uniform(3).onObjectUpdate(({ object }: NodeFrame, self) => {
  self.value = tileDrawStateOf(object)?.tileset.pointSizePixels ?? 3
}) as unknown as Node<'float'>

/**
 * The normal of a tile authored unlit, in view space: the ellipsoid's up (within 0.2°). Its texture holds the light of
 * the day it was captured, so it is lit as flat ground is, by the time of day and not by the slope of each wall.
 */
export const groundNormalNode = cameraViewMatrix.transformDirection(positionWorld.normalize()) as unknown as Node<'vec3'>

const flatLamp = clamp(dot(normalWorld, flatLightDirection), 0, 1).mul(0.35).add(0.65)

/** Lit by the scene's lights on the globe; on the flat map, which is unlit, shaded by a fixed lamp. */
export const litOutputNode = vec4(mix(output.rgb, diffuseColor.rgb.mul(flatLamp).mul(flatMapLuminance), tileMorph), output.a) as unknown as Node<'vec4'>

/** For tiles authored unlit: lit as the ground with an atmosphere, their own colour on the flat map and without one. */
export const unlitOutputNode = vec4(mix(output.rgb, diffuseColor.rgb.mul(flatMapLuminance), unlitShare), output.a) as unknown as Node<'vec4'>

/** What points and splats emit for their colour: under the atmosphere's light, or on the flat map. */
const emittedColor = (color: Node<'vec3'>): Node<'vec3'> => {
  return color.mul(mix(illumination, vec3(flatMapLuminance), tileMorph)) as unknown as Node<'vec3'>
}

/** The output of points whose colour is linear (glTF). */
export const pointOutputNode = vec4(emittedColor(output.rgb), output.a) as unknown as Node<'vec4'>

/** The output of points and splats whose colour is sRGB (`pnts` tiles, Gaussian splats). */
export const srgbPointOutputNode = vec4(emittedColor(sRGBTransferEOTF(clamp(output.rgb, 0, 1)) as unknown as Node<'vec3'>), output.a) as unknown as Node<'vec4'>
