import { getHeightAboveEllipsoidMeters, type TranslucentOnScreen } from '@earthkit/globe/nodes'
import { type Camera, Vector3 } from 'three'
import type { Node, UniformNode } from 'three/webgpu'
import { Fn, If, exp, float, max, min, mix, uniform, varying, vec3, vec4 } from 'three/tsl'
import type { CloudPassFrame } from './cloudPassTypes.js'
import type { CloudShading } from './cloudShading.js'

/**
 * A cloud layer in one build of a render pipeline: what it draws, premultiplied, and where it stands.
 *
 * @internal
 */
export interface StackedCloudLayer {
  /** The layer's registration number: a layer registered later is composed later (`CloudPass`). */
  readonly sequence: number
  readonly clouds: Node<'vec4'>
  /**
   * `clouds` once this layer is composed, for the layers composed after it. A bare shader variable: read outside the
   * branch a pass is drawn in, any other node would be drawn again. It stays 0 while the pass is hidden or drawn in another shader.
   */
  readonly drawn: Node<'vec4'>
  readonly baseMeters: () => number
  /** How far along the pixel's ray the layer starts, kilometres, built in the shader that reads it, and that once composed (as `drawn`). */
  readonly startKilometers: () => Node<'float'>
  readonly drawnStartKilometers: Node<'float'>
  /** False once the layer's pass has left the screen or was registered again. */
  readonly isRegistered: () => boolean
}

/** How far into a layer a see-through object is still mostly in front of its clouds, kilometres: the ones around it hide it little by little. */
const TRANSLUCENT_FADE_KILOMETERS = 0.3

/** Where a layer stands among the others. */
type LayerPlace = Pick<StackedCloudLayer, 'sequence' | 'baseMeters'>

/** The cloud layers built into each pipeline's output, by the scene depth it reads (one per pipeline), then by layer. */
const layersByDepth = new WeakMap<object, Map<object, StackedCloudLayer>>()
const scratchPosition = new Vector3()

/**
 * Puts `layer` (of the clouds `key`) among the ones built over the same scene depth, and returns those composed before it.
 *
 * @internal
 */
export const stackCloudLayer = (depth: object, key: object, layer: StackedCloudLayer): StackedCloudLayer[] => {
  let layers = layersByDepth.get(depth)

  if (layers === undefined) layersByDepth.set(depth, (layers = new Map<object, StackedCloudLayer>()))

  layers.set(key, layer)
  for (const [otherKey, other] of layers) if (!other.isRegistered()) layers.delete(otherKey)

  return [...layers.values()].filter(other => other.sequence < layer.sequence)
}

/**
 * Whether a layer is seen in front of another by a camera at this height: the lower one is, until the camera is over
 * the upper one's base. (A ray up never meets a layer below the camera, and one down leaves through those above it last.)
 *
 * @internal
 * @hot
 */
export const isLayerInFront = (layer: LayerPlace, other: LayerPlace, cameraHeightMeters: number): boolean => {
  const base = layer.baseMeters()
  const otherBase = other.baseMeters()

  if (base === otherBase) return layer.sequence < other.sequence

  return cameraHeightMeters > Math.max(base, otherBase) ? base > otherBase : base < otherBase
}

/** 1 while `layer` is in front of `other` for the camera, else 0: a uniform, so that passing a layer rebuilds nothing. */
const inFrontUniform = (layer: StackedCloudLayer, other: StackedCloudLayer, camera: Camera): UniformNode<'float', number> =>
  uniform(0).onRenderUpdate(() => {
    const cameraHeightMeters = getHeightAboveEllipsoidMeters(scratchPosition.setFromMatrixPosition(camera.matrixWorld))

    return isLayerInFront(layer, other, cameraHeightMeters) ? 1 : 0
  })

/** Something composed before a layer, premultiplied: another layer, or the see-through objects. */
interface ComposedBefore {
  readonly drawn: Node<'vec4'>
  /** The layer it is, null for the see-through objects. */
  readonly layer: StackedCloudLayer | null
}

/** How much of the see-through objects is in front of a layer at the pixel, 0 to 1: all where it starts past them. */
const translucentShareInFront = ({ distanceMeters }: TranslucentOnScreen, layer: StackedCloudLayer): Node<'float'> =>
  exp(max(distanceMeters.div(1000).sub(layer.drawnStartKilometers), 0).div(-TRANSLUCENT_FADE_KILOMETERS)) as unknown as Node<'float'>

/**
 * `layer` over the stage's colour, which already holds the layers in `earlier` and the see-through objects: behind those in
 * front of it for the camera, over the others. Their light is taken off the colour and put back over this layer's, which
 * holds as long as no other pass changes the colour between two layers.
 *
 * @internal
 */
export const composeCloudLayer = (
  color: Node<'vec4'>,
  layer: StackedCloudLayer,
  { earlier, translucent, camera }: { earlier: readonly StackedCloudLayer[]; translucent: TranslucentOnScreen | null; camera: Camera },
): Node<'vec4'> =>
  Fn(() => {
    // The colour first: it draws the earlier layers, which leave their clouds in `drawn`.
    const composed = vec4(color).toVar()
    const clouds = vec4(layer.clouds).toVar()

    layer.drawn.assign(clouds)
    const before: ComposedBefore[] = earlier.map(other => ({ drawn: other.drawn, layer: other }))

    if (translucent !== null) {
      layer.drawnStartKilometers.assign(layer.startKilometers())
      before.push({ drawn: translucent.color, layer: null })
    }

    /** How much of `first` is in front of `second`, 0 to 1; a null layer is the see-through objects, of which there is one. */
    const shareInFront = (first: StackedCloudLayer | null, second: StackedCloudLayer | null): Node<'float'> => {
      if (first !== null && second !== null) return inFrontUniform(first, second, camera)

      if (second !== null) return translucentShareInFront(translucent!, second)

      return float(1).sub(translucentShareInFront(translucent!, first!)) as unknown as Node<'float'>
    }

    // What those in front of this layer add to the colour, and the share they let through.
    const frontLight = vec3(0).toVar()
    const frontThrough = float(1).toVar()

    for (const other of before) {
      const front = shareInFront(other.layer, layer)
      let through: Node<'float'> = float(1)

      for (const nearer of before) {
        if (nearer !== other) through = through.mul(float(1).sub(nearer.drawn.a.mul(shareInFront(nearer.layer, other.layer)))) as unknown as Node<'float'>
      }

      frontLight.addAssign(other.drawn.rgb.mul(through).mul(front))
      frontThrough.mulAssign(float(1).sub(other.drawn.a.mul(front)))
    }

    const through = float(1).sub(clouds.a)
    const behind = before.length === 0 ? composed.rgb : max(composed.rgb.sub(frontLight), 0)

    return vec4(
      behind.mul(through).add(clouds.rgb.mul(frontThrough)).add(frontLight),
      composed.a.add(clouds.a.mul(float(1).sub(composed.a))),
    ) as unknown as Node<'vec4'>
  })() as unknown as Node<'vec4'>

/**
 * Premultiplied `front` over `back`.
 *
 * @internal
 */
export const over = (front: Node<'vec4'>, back: Node<'vec4'>): Node<'vec4'> => front.add(back.mul(float(1).sub(front.a))) as unknown as Node<'vec4'>

/**
 * Turns `clouds` (premultiplied) towards the grey of the nearer clouds that do not show, by the share of them those hide:
 * a bright upper deck would otherwise shine through a low one that is no longer drawn. They are hazed
 * by the air up to them, so they meet the haze of the ground at the horizon.
 *
 * @internal
 */
export const hideBehindUndrawn = (
  { undrawnInFront, undrawnHeightKilometers }: CloudShading,
  pass: CloudPassFrame,
  direction: Node<'vec3'>,
  clouds: Node<'vec4'>,
): void => {
  const { atmosphere, view, alongRay } = pass

  if (atmosphere === null || alongRay === null) return

  const { context } = atmosphere
  // The same over the whole screen: per vertex, as the atmosphere's own.
  const deck = varying(context.getOvercastRadiance(view.cameraKilometers)) as unknown as Node<'vec3'>

  If(undrawnInFront.greaterThan(0).and(clouds.a.greaterThan(0)), () => {
    const climb = view.cameraKilometers.normalize().dot(direction).max(1e-3)
    const air = alongRay(min(undrawnHeightKilometers.div(climb), pass.cloudKilometers).mul(1000), direction)
    const hazed = deck.mul(context.undrawnDeckBrightness).mul(air.transmittance).add(air.radiance)

    clouds.rgb.assign(mix(clouds.rgb, hazed.mul(clouds.a), undrawnInFront))
  })
}
