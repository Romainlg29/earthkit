import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import { MathUtils, type Vector3 } from 'three'
import { CLOUD_TYPE_HEAPING, cloudSunOcclusion, type CloudState, typeDensityScale } from './cloudSettings.js'
import type { Clouds } from './Clouds.js'
import { heapedTopShare, LAYER_ORDER_MARGIN_METERS, OVERCAST_FADE_END_METERS, OVERCAST_FADE_START_METERS } from './cloudNodes.js'

/**
 * The render pass's order among the radiance passes, for the cloud layer nearest the camera's height (the others run before).
 *
 * @internal
 */
export const CLOUD_PASS_ORDER = -100

/**
 * The cloud layers installed on each earth.
 *
 * @internal
 */
const layersByEarth = new WeakMap<Earth, Set<Clouds>>()

/** @internal */
export const layersOf = (earth: Earth): Set<Clouds> => {
  let layers = layersByEarth.get(earth)

  if (layers === undefined) layersByEarth.set(earth, (layers = new Set()))

  return layers
}

/**
 * What a cloud layer asks of its atmosphere's overcast each frame (`joinOvercast`): how much of the sun it hides, its top
 * and the camera's height, metres, and how much of it is drawn, 0 to 1. Filled in place every frame.
 *
 * @internal
 */
export interface CloudOvercastRequest {
  sunOcclusion: number
  topMeters: number
  cameraHeightMeters: number
  drawnShare: number
}

/**
 * Fills in what a layer with this state, covering `cover` of the sky over the camera, asks for (all but `drawnShare`).
 *
 * @internal
 * @hot
 */
export const fillOvercastRequest = (request: CloudOvercastRequest, state: CloudState, cover: number, cameraPositionMeters: Vector3): void => {
  const { densityScale, altitudeMeters, thicknessMeters, cloudType } = state
  // A set type's clouds stop at its top; varied ones may reach the layer's.
  const topMeters = altitudeMeters + thicknessMeters * (cloudType === 'varied' ? 1 : heapedTopShare(CLOUD_TYPE_HEAPING[cloudType]))
  // The cover over the camera says little of the ground seen from space: it fades out on the way there.
  const metersAboveTop = cameraPositionMeters.lengthSq() === 0 ? 0 : getHeightAboveEllipsoidMeters(cameraPositionMeters) - topMeters
  const nearness = 1 - MathUtils.smoothstep(metersAboveTop, OVERCAST_FADE_START_METERS, OVERCAST_FADE_END_METERS)

  request.sunOcclusion = cloudSunOcclusion(cover, typeDensityScale(densityScale, cloudType)) * nearness
  request.topMeters = topMeters
  request.cameraHeightMeters = metersAboveTop + topMeters
}

/**
 * Whether two resolved states are the same in every setting.
 *
 * @internal
 */
export const sameCloudState = (first: CloudState, second: CloudState): boolean => {
  for (const key of Object.keys(first) as (keyof CloudState)[]) if (first[key] !== second[key]) return false

  return true
}

/**
 * Registers the earth's cloud layers' sky layers lowest first: a reflecting sea sees them from below, so the low layer
 * is in front (`SkyLayerRegistry` composes the first in front). Re-registers only when the order changed.
 *
 * @internal
 */
export const orderSkyLayers = (earth: Earth): void => {
  const layers = [...layersOf(earth)]
    .filter(layer => layer.isInstalled)
    .sort((first, second) => first.state.altitudeMeters - second.state.altitudeMeters || (first.name < second.name ? -1 : 1))
  const wanted = layers.map(layer => layer.name)
  const registered = skyLayerOrderByEarth.get(earth) ?? []
  // The layers registered in that order, without the ones uninstalled since (their context removed theirs).
  const current = registered.filter(name => wanted.includes(name))

  if (layers.every(layer => layer.hasSkyLayer) && current.length === wanted.length && current.every((name, index) => name === wanted[index])) return

  for (const layer of layers) layer.setSkyLayerRegistered(false)

  for (const layer of layers) layer.setSkyLayerRegistered(true)

  skyLayerOrderByEarth.set(earth, wanted)
}

/**
 * The names of each earth's cloud layers in the order their sky layers were registered.
 *
 * @internal
 */
const skyLayerOrderByEarth = new WeakMap<Earth, string[]>()

/**
 * The cloud layers setting each atmosphere's overcast, with what each asks for and the atmosphere's values before.
 *
 * @internal
 */
interface OvercastEntry {
  before: { sunOcclusion: number; overcastTopMeters: number; drawnCloudShare: number }
  layers: Map<Clouds, { sunOcclusion: number; topMeters: number; drawnShare: number }>
  /** The camera's height when a layer last joined, metres above the ellipsoid. */
  cameraHeightMeters: number
}
/** @internal */
const overcastByAtmosphere = new WeakMap<Atmosphere, OvercastEntry>()

/**
 * Sets an atmosphere's overcast from every cloud layer over it: the light they let through together (each layer's share
 * multiplied), up to the highest top of those that shade the camera. Returns whether the atmosphere changed enough to show.
 *
 * @internal
 */
export const joinOvercast = (atmosphere: Atmosphere, layer: Clouds, request: CloudOvercastRequest): boolean => {
  const { sunOcclusion, topMeters, cameraHeightMeters, drawnShare } = request
  const occlusionBefore = atmosphere.sunOcclusion
  const drawnBefore = atmosphere.drawnCloudShare
  let entry = overcastByAtmosphere.get(atmosphere)

  if (entry === undefined) {
    entry = {
      before: { sunOcclusion: atmosphere.sunOcclusion, overcastTopMeters: atmosphere.overcastTopMeters, drawnCloudShare: atmosphere.drawnCloudShare },
      layers: new Map(),
      cameraHeightMeters,
    }
    overcastByAtmosphere.set(atmosphere, entry)
  }

  entry.cameraHeightMeters = cameraHeightMeters
  const joined = entry.layers.get(layer)

  if (joined === undefined) entry.layers.set(layer, { sunOcclusion, topMeters, drawnShare })
  else {
    // In place: this runs every frame.
    joined.sunOcclusion = sunOcclusion
    joined.topMeters = topMeters
    joined.drawnShare = drawnShare
  }

  applyOvercast(atmosphere, entry)

  return Math.abs(atmosphere.sunOcclusion - occlusionBefore) > 1e-3 || Math.abs(atmosphere.drawnCloudShare - drawnBefore) > 1e-3
}

/**
 * Takes a layer out of an atmosphere's overcast; the last one out puts back the values from before.
 *
 * @internal
 */
export const leaveOvercast = (atmosphere: Atmosphere, layer: Clouds): void => {
  const entry = overcastByAtmosphere.get(atmosphere)

  if (entry === undefined || !entry.layers.delete(layer)) return

  if (entry.layers.size > 0) {
    applyOvercast(atmosphere, entry)

    return
  }

  atmosphere.sunOcclusion = entry.before.sunOcclusion
  atmosphere.overcastTopMeters = entry.before.overcastTopMeters
  atmosphere.drawnCloudShare = entry.before.drawnCloudShare
  overcastByAtmosphere.delete(atmosphere)
}

/**
 * Under at least one layer's top, only the layers over the camera shade its sky (one between two decks sees the upper
 * one's grey, not the lower one's); above them all, every layer does, fading out towards space.
 *
 * @internal
 */
const applyOvercast = (atmosphere: Atmosphere, { layers, cameraHeightMeters }: OvercastEntry): void => {
  let under = false

  for (const { topMeters } of layers.values()) if (topMeters > cameraHeightMeters) under = true

  let through = 1
  // What the clouds that do not show (faded near the camera, still compiling) would let through on their own.
  let undrawnThrough = 1
  let topMeters = -Infinity
  let anyTop = -Infinity

  for (const { sunOcclusion, topMeters: top, drawnShare } of layers.values()) {
    if (under && top <= cameraHeightMeters) continue

    through *= 1 - sunOcclusion
    undrawnThrough *= 1 - sunOcclusion * (1 - drawnShare)
    anyTop = Math.max(anyTop, top)
    if (sunOcclusion > 1e-4) topMeters = Math.max(topMeters, top)
  }

  atmosphere.sunOcclusion = 1 - through
  atmosphere.drawnCloudShare = through < 1 ? 1 - (1 - undrawnThrough) / (1 - through) : 0
  atmosphere.overcastTopMeters = Number.isFinite(topMeters) ? topMeters : anyTop
}

/**
 * The render pass order for `layer` among the earth's cloud layers, the farthest from the camera's height first; null
 * while the camera is within `LAYER_ORDER_MARGIN_METERS` of the middle between it and another.
 *
 * @internal
 */
export const passOrderFor = (earth: Earth, layer: Clouds, cameraHeight: number): number | null => {
  const distance = (other: Clouds): number => Math.abs(cameraHeight - other.layerMiddleMeters())
  const mine = distance(layer)
  let nearer = 0

  for (const other of layersOf(earth)) {
    if (other === layer) continue

    const theirs = distance(other)

    if (theirs < mine || (theirs === mine && other.name < layer.name)) nearer++

    if (Math.abs(theirs - mine) < LAYER_ORDER_MARGIN_METERS && theirs !== mine) return null
  }

  return CLOUD_PASS_ORDER - nearer
}
