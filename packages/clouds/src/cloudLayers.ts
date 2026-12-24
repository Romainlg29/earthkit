import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import { OVERCAST_DIFFUSE_TRANSMITTANCE } from '@earthkit/globe/atmosphere'
import { MathUtils, type Vector3 } from 'three'
import { CLOUD_MAXIMUM_OPTICAL_DEPTH, CLOUD_TYPE_HEAPING, cloudSunOcclusion, type CloudState, typeDensityScale, drawnThicknessMeters } from './cloudSettings.js'
import type { Clouds } from './Clouds.js'
import { diffuseTransmittanceShare, heapedTopShare, OVERCAST_FADE_END_METERS, OVERCAST_FADE_START_METERS } from './cloudNodes.js'

/**
 * The render passes' order among the radiance passes, for every cloud layer: which one is in front is a uniform (`composeCloudLayer`).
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
  baseMeters: number
  topMeters: number
  cameraHeightMeters: number
  drawnShare: number
  /** The light of the layer's underside against the atmosphere's own deck. */
  brightness: number
  /** The layer's uniform for the share of it that the clouds between the camera and it, not drawn, hide. */
  readonly undrawnInFront: { value: number }
  /** Its uniform for how high those stand over the camera, kilometres. */
  readonly undrawnHeightKilometers: { value: number }
}

/** @internal */
export const createOvercastRequest = ({
  undrawnInFront,
  undrawnHeightKilometers,
}: Pick<CloudOvercastRequest, 'undrawnInFront' | 'undrawnHeightKilometers'>): CloudOvercastRequest => ({
  undrawnInFront,
  undrawnHeightKilometers,
  sunOcclusion: 0,
  baseMeters: 0,
  topMeters: 0,
  cameraHeightMeters: 0,
  drawnShare: 0,
  brightness: 1,
})

/**
 * Fills in what a layer with this state, covering `cover` of the sky over the camera, asks for (all but `drawnShare`).
 *
 * @internal
 * @hot
 */
export const fillOvercastRequest = (request: CloudOvercastRequest, state: CloudState, cover: number, cameraPositionMeters: Vector3): void => {
  const { densityScale, altitudeMeters, cloudType } = state
  // A set type's clouds stop at its top; varied ones may reach the layer's, and cirrus fills it.
  const topMeters =
    altitudeMeters + drawnThicknessMeters(state) * (cloudType === 'varied' || cloudType === 'cirrus' ? 1 : heapedTopShare(CLOUD_TYPE_HEAPING[cloudType]))
  // The cover over the camera says little of the ground seen from space: it fades out on the way there.
  const metersAboveTop = cameraPositionMeters.lengthSq() === 0 ? 0 : getHeightAboveEllipsoidMeters(cameraPositionMeters) - topMeters
  const nearness = 1 - MathUtils.smoothstep(metersAboveTop, OVERCAST_FADE_START_METERS, OVERCAST_FADE_END_METERS)

  request.sunOcclusion = cloudSunOcclusion(cover, typeDensityScale(densityScale, cloudType)) * nearness
  request.baseMeters = altitudeMeters
  request.topMeters = topMeters
  request.cameraHeightMeters = metersAboveTop + topMeters
  // The more of the sky the clouds cover, the more of them are as thick as they get.
  const opticalDepth = CLOUD_MAXIMUM_OPTICAL_DEPTH * typeDensityScale(densityScale, cloudType) * (0.5 + 0.5 * cover)

  request.brightness = Math.min(diffuseTransmittanceShare(opticalDepth) / OVERCAST_DIFFUSE_TRANSMITTANCE, 1)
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
  before: { sunOcclusion: number; overcastTopMeters: number; drawnCloudShare: number; undrawnDeckBrightness: number }
  layers: Map<Clouds, CloudOvercastRequest>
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
  const occlusionBefore = atmosphere.sunOcclusion
  const drawnBefore = atmosphere.drawnCloudShare
  let entry = overcastByAtmosphere.get(atmosphere)

  if (entry === undefined) {
    entry = {
      before: {
        sunOcclusion: atmosphere.sunOcclusion,
        overcastTopMeters: atmosphere.overcastTopMeters,
        drawnCloudShare: atmosphere.drawnCloudShare,
        undrawnDeckBrightness: atmosphere.context.undrawnDeckBrightness.value,
      },
      layers: new Map(),
      cameraHeightMeters: request.cameraHeightMeters,
    }
    overcastByAtmosphere.set(atmosphere, entry)
  }

  entry.cameraHeightMeters = request.cameraHeightMeters
  // Each layer's own object, which it fills in place every frame.
  entry.layers.set(layer, request)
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
  const request = entry?.layers.get(layer)

  if (entry === undefined || request === undefined) return

  entry.layers.delete(layer)
  request.undrawnInFront.value = 0

  if (entry.layers.size > 0) {
    applyOvercast(atmosphere, entry)

    return
  }

  atmosphere.sunOcclusion = entry.before.sunOcclusion
  atmosphere.overcastTopMeters = entry.before.overcastTopMeters
  atmosphere.drawnCloudShare = entry.before.drawnCloudShare
  atmosphere.context.undrawnDeckBrightness.value = entry.before.undrawnDeckBrightness
  overcastByAtmosphere.delete(atmosphere)
}

/** Heights over which a layer's shade leaves the sky of a camera climbing past its top, metres: as the atmosphere's own does. */
const SHADE_FADE_METERS = 500
/**
 * The cover from which a layer counts as one over the others, reached in two halves: first the shade of the layers under it
 * leaves a camera between them, then the overcast rises to its top. Together, that camera's clear sky would turn grey on the way.
 */
const FULL_LAYER_COVER = 0.05

/**
 * How much of a layer is still over the camera: 1 under it, fading out over the last of its thickness.
 *
 * @internal
 * @hot
 */
const shareOverCamera = ({ baseMeters, topMeters }: CloudOvercastRequest, cameraHeightMeters: number): number =>
  1 - MathUtils.smoothstep(cameraHeightMeters, Math.max(topMeters - SHADE_FADE_METERS, baseMeters), topMeters)

/**
 * The top of the layers that cover the sky, metres: it moves from one layer's to the next as their cover comes and goes.
 *
 * @internal
 * @hot
 */
const coveringTopMeters = (layers: OvercastEntry['layers']): number => {
  let lowest = Infinity

  for (const { topMeters } of layers.values()) lowest = Math.min(lowest, topMeters)

  let covering = lowest

  for (const { sunOcclusion, topMeters } of layers.values()) {
    covering = Math.max(covering, lowest + (topMeters - lowest) * MathUtils.smoothstep(sunOcclusion, FULL_LAYER_COVER / 2, FULL_LAYER_COVER))
  }

  return covering
}

/**
 * How much of a layer shades the sky of the camera. The atmosphere fades the highest one itself, by `overcastTopMeters`.
 *
 * @internal
 * @hot
 */
const shadeShare = (layer: CloudOvercastRequest, { layers, cameraHeightMeters }: OvercastEntry): number => {
  let underAnother = 0

  for (const { sunOcclusion, topMeters } of layers.values()) {
    if (topMeters > layer.topMeters) underAnother = Math.max(underAnother, MathUtils.smoothstep(sunOcclusion, 0, FULL_LAYER_COVER / 2))
  }

  return 1 - underAnother * (1 - shareOverCamera(layer, cameraHeightMeters))
}

/**
 * Sets how much of a layer the lower ones that do not show would hide from the camera, and how high they stand.
 *
 * @internal
 * @hot
 */
const setUndrawnInFront = (layer: CloudOvercastRequest, { layers, cameraHeightMeters }: OvercastEntry): void => {
  let seenThrough = 1
  let hidden = 0
  let hiddenHeights = 0

  for (const lower of layers.values()) {
    if (lower.baseMeters >= layer.baseMeters) continue

    const share = lower.sunOcclusion * shareOverCamera(lower, cameraHeightMeters) * (1 - lower.drawnShare)

    seenThrough *= 1 - share
    hidden += share
    hiddenHeights += share * Math.max(lower.baseMeters - cameraHeightMeters, 0)
  }

  layer.undrawnInFront.value = 1 - seenThrough
  layer.undrawnHeightKilometers.value = hidden > 0 ? hiddenHeights / hidden / 1000 : 0
}

/**
 * Under the highest layer's top, only the layers over the camera shade its sky (one between two decks sees the upper
 * one's grey, not the lower one's); above them all, every layer does, for the ground below. A layer passed on the way up
 * fades out over the last of its thickness: dropped at its top, the haze and the sky changed in a single frame.
 *
 * @internal
 * @hot
 */
const applyOvercast = (atmosphere: Atmosphere, entry: OvercastEntry): void => {
  const topMeters = coveringTopMeters(entry.layers)
  const above = MathUtils.smoothstep(entry.cameraHeightMeters, topMeters, topMeters + SHADE_FADE_METERS)
  let through = 1
  // What the clouds that do not show (faded near the camera, still compiling) would let through on their own.
  let undrawnThrough = 1
  let undrawnShade = 0
  let undrawnLight = 0

  for (const layer of entry.layers.values()) {
    const shade = layer.sunOcclusion * Math.max(shadeShare(layer, entry), above)
    const undrawn = shade * (1 - layer.drawnShare)

    through *= 1 - shade
    undrawnThrough *= 1 - undrawn
    undrawnShade += undrawn
    undrawnLight += undrawn * layer.brightness
    setUndrawnInFront(layer, entry)
  }

  atmosphere.sunOcclusion = 1 - through
  atmosphere.drawnCloudShare = through < 1 ? 1 - (1 - undrawnThrough) / (1 - through) : 0
  atmosphere.context.undrawnDeckBrightness.value = undrawnShade > 0 ? undrawnLight / undrawnShade : 1
  atmosphere.overcastTopMeters = topMeters
}
