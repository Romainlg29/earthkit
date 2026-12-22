import {
  DepthTexture,
  DoubleSide,
  FloatType,
  GreaterEqualCompare,
  LessEqualCompare,
  LinearFilter,
  NoBlending,
  RenderTarget,
  Scene,
  Vector3,
  WebGLCoordinateSystem,
  type Camera,
  type Object3D,
} from 'three'
import { clamp, float, Fn, If, max, mix, uniform, vec2, vec4 } from 'three/tsl'
import { NodeMaterial, RendererUtils, type ArrayCamera, type Node, type NodeFrame, type Renderer, type UniformNode } from 'three/webgpu'

import { backgroundDrawsSkipped, compileInBackground } from '../core/backgroundCompilation.js'
import { createCascade, sampleShadow, type Cascade } from './objectShadowCascade.js'
import {
  cascadeRange,
  cascadeSlice,
  OBJECT_SHADOW_MAXIMUM_CASCADES,
  pointOnViewAxis,
  viewCornerCosine,
  type CascadeRange,
  type CascadeReach,
  type CascadeSlice,
} from './shadowCascades.js'
import { castsObjectShadow, followCaster, ShadowCasterList, type ShadowCaster } from './shadowCasters.js'

/** What `ObjectShadowMap.set` and `AtmosphereOptions.objectShadows` take. */
export interface ObjectShadowOptions {
  /** Whether the shadows are on. Default: true. */
  enabled?: boolean
  /**
   * How far past the nearest object the shadows reach, in metres, farther from high up (three more times the distance to
   * that object). Nearer is sharper: the same texels cover less ground. Default: 1500.
   */
  distanceMeters?: number
  /** Texels across each cascade: 2048 for crisper edges on a desktop GPU, at four times the memory (4 bytes each). Default: 1024. */
  mapSize?: number
  /** How many maps, from the camera outwards, share the distance: 1 to 3, each five times as wide as the one before. Default: 3. */
  cascades?: number
}

/** What the object shadows did in the last frame they were on (`ObjectShadowMap.inspect`). */
export interface ObjectShadowInspection {
  /** Visible meshes with `castShadow`, the map style's buildings included. */
  casters: number
  /** Cascades drawn again in the last frame; 0 while nothing changed. */
  cascadesDrawn: number
  /** Cascades drawn since the shadows were turned on. */
  cascadesDrawnTotal: number
  /** Main-thread time of the last frame's update, the draws included, in milliseconds. */
  updateMilliseconds: number
}

const DEFAULT_DISTANCE_METERS = 1500
const DEFAULT_MAP_SIZE = 1024
/** How far the sun may turn before a cascade is drawn again, radians: about once a second and a half in real time. */
const SUN_TURN_RADIANS = 1e-4
/** Below this sine of the sun's elevation at the camera there is no sunlight to shade. */
const LOWEST_SUN_SINE = -0.06
/** The share of each cascade, at its edge, over which it fades into the next one, or into the sun. */
const EDGE_FADE = 0.1
/** How far off its surface a point is tested, in texels: a surface at a slant to the sun would shade itself in stripes. */
const NORMAL_OFFSET_TEXELS = 1.5
/** The same along the sun's direction. */
const DEPTH_BIAS_TEXELS = 0.75
/** How far a caster moves before its shadow is drawn again, in texels: less does not show in a map read over three of them. */
const MOVE_TEXELS = 0.25

const slice: CascadeSlice = { centerDepthMeters: 0, radiusMeters: 0 }
const range: CascadeRange = { nearMeters: 0, farMeters: 0 }
const cameraUpScratch = /*#__PURE__*/ new Vector3()

/**
 * Shadows that objects cast from the sun: every visible mesh with `castShadow` (models, three's flag) and the map style's
 * 3D buildings, onto everything the atmosphere's light shades (`receiveShadow` is not read). One to three depth maps
 * follow the camera, and one is drawn again only when it no longer covers the view, a caster in it moved enough to show,
 * or the sun turned. Its settings change at any time and recompile nothing. Off by default. Details: docs/spike/SPIKE.md, "Object shadows".
 *
 * @example
 * ```ts
 * import { Atmosphere, type Earth } from '@earthkit/globe'
 * import type { Mesh } from 'three'
 *
 * declare const earth: Earth
 * declare const tower: Mesh
 *
 * const atmosphere = new Atmosphere()
 * earth.setAtmosphere(atmosphere)
 * tower.castShadow = true
 * atmosphere.objectShadows.set({ distanceMeters: 1000 })
 * ```
 */
export class ObjectShadowMap {
  /** How much of the shadows shows: 0 while off, at night or on the flat map (the shaders then skip them). */
  readonly strength: UniformNode<'float', number> = uniform(0)
  /** Called after the shadows are turned on or off, so an owner can mirror `enabled`. */
  onChange: (() => void) | null = null
  /** Called when the shadows on screen are older than the scene and another frame would bring them up to date. The earth sets it. */
  requestFrame: (() => void) | null = null

  protected enabledValue = false
  protected distanceMetersValue = DEFAULT_DISTANCE_METERS
  protected mapSizeValue = DEFAULT_MAP_SIZE
  protected cascadeCount = OBJECT_SHADOW_MAXIMUM_CASCADES
  protected readonly depthTexture: DepthTexture
  protected readonly target: RenderTarget
  protected readonly maps: Cascade[] = []
  protected readonly casters = new ShadowCasterList()
  /** The casters of the cascade being drawn, as its children without being their parent. */
  protected readonly scene = new Scene()
  protected readonly material: NodeMaterial
  protected renderer: Renderer | null = null
  /** Skips what hangs under a caster without casting itself. */
  // oxlint-disable-next-line max-params -- three's render object function is given these nine, all forwarded
  protected readonly drawCaster: RenderObjectFunction = (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
    if (!castsObjectShadow(object)) return

    const { shadowSide } = material

    // three draws the faces turned from the sun by default: light then leaks in along the foot of a wall. All of them, the
    // nearest to the sun wins.
    material.shadowSide = shadowSide ?? DoubleSide
    this.renderer!.renderObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId)
    material.shadowSide = shadowSide
  }

  /** Filled by each draw, to put the renderer back as it was. */
  protected readonly rendererState: Partial<RendererState> = {}
  protected lastFrameId = -1
  protected readonly reach: CascadeReach = { count: 0, startMeters: 0, distanceMeters: 0 }
  protected waiting = false
  /** The atmosphere's opacity in the last update: below 1 while the globe unrolls into the flat map. */
  protected opacity = 1
  protected readonly statistics: ObjectShadowInspection = { casters: 0, cascadesDrawn: 0, cascadesDrawnTotal: 0, updateMilliseconds: 0 }

  constructor() {
    // Two layers at least: with one it is no array texture, and the shaders are built for one.
    this.depthTexture = new DepthTexture(1, 1, FloatType, undefined, undefined, undefined, LinearFilter, LinearFilter, undefined, undefined, 2)
    this.depthTexture.name = 'objectShadowMap'
    this.depthTexture.compareFunction = LessEqualCompare
    this.target = new RenderTarget(1, 1, { count: 0, depth: 2, depthTexture: this.depthTexture })

    for (let index = 0; index < OBJECT_SHADOW_MAXIMUM_CASCADES; index++) this.maps.push(createCascade())

    const material = new NodeMaterial()

    material.name = 'ObjectShadow'
    // Not `fragmentNode`, which would skip the alpha test of cut-out leaves and fences.
    material.colorNode = vec4(0, 0, 0, 1)
    material.blending = NoBlending
    material.fog = false
    material.forceSinglePass = true
    // three then takes each caster's own position node, alpha and `shadowSide`.
    ;(material as NodeMaterial & { isShadowPassMaterial: boolean }).isShadowPassMaterial = true
    this.material = material
    // A new kind of caster shows without its shadow for a few frames instead of stalling one.
    compileInBackground(material)
    this.scene.name = 'Object shadows'
    this.scene.overrideMaterial = material
    this.scene.matrixWorldAutoUpdate = false
  }

  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    if (this.enabledValue === value) return

    this.enabledValue = value
    this.strength.value = 0
    this.resize()
    if (!value) {
      this.casters.clear()
      this.statistics.casters = 0
      this.statistics.cascadesDrawn = 0
    }

    this.onChange?.()
  }

  get distanceMeters(): number {
    return this.distanceMetersValue
  }

  set distanceMeters(value: number) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`Object shadows: distanceMeters must be a positive number of metres, got ${String(value)}.`)

    if (this.distanceMetersValue === value) return

    this.distanceMetersValue = value
    this.requestFrame?.()
  }

  get mapSize(): number {
    return this.mapSizeValue
  }

  set mapSize(value: number) {
    if (!Number.isInteger(value) || value < 16 || value > 8192) {
      throw new Error(`Object shadows: mapSize must be a whole number of texels from 16 to 8192, got ${String(value)}.`)
    }

    if (this.mapSizeValue === value) return

    this.mapSizeValue = value
    this.resize()
  }

  get cascades(): number {
    return this.cascadeCount
  }

  set cascades(value: number) {
    if (!Number.isInteger(value) || value < 1 || value > OBJECT_SHADOW_MAXIMUM_CASCADES) {
      throw new Error(`Object shadows: cascades must be 1, 2 or ${OBJECT_SHADOW_MAXIMUM_CASCADES}, got ${String(value)}.`)
    }

    if (this.cascadeCount === value) return

    this.cascadeCount = value
    this.resize()
  }

  /** Whether a cascade still shows an older state than the scene's: `requestFrame` was called for it. */
  get needsFrame(): boolean {
    return this.enabledValue && this.waiting
  }

  /** Sets every field, the missing ones to their defaults: `set()` turns the shadows on, `set({ enabled: false })` off. */
  set({
    enabled = true,
    distanceMeters = DEFAULT_DISTANCE_METERS,
    mapSize = DEFAULT_MAP_SIZE,
    cascades = OBJECT_SHADOW_MAXIMUM_CASCADES,
  }: ObjectShadowOptions = {}): void {
    this.distanceMeters = distanceMeters
    this.mapSize = mapSize
    this.cascades = cascades
    this.enabled = enabled
  }

  /**
   * Draws every cascade again in the next frame, for a change the shadows cannot see by themselves: a uniform behind an
   * `opacityNode`, or vertices written straight into a GPU buffer. Then ask for a frame (`earth.requestFrame()`) when rendering on demand.
   */
  invalidate(): void {
    for (const cascade of this.maps) {
      cascade.placement.extent = 0
      cascade.normalOffsetMeters.value = 0
    }

    this.waiting = this.enabledValue
  }

  inspect(): ObjectShadowInspection {
    return { ...this.statistics }
  }

  /**
   * Draws the cascades that are out of date, for the camera and sun of this frame. The atmosphere's light calls it from
   * within the scene's render, once the scene's matrices are this frame's; only the first camera of a frame counts.
   *
   * @internal
   * @hot
   */
  update({ renderer, scene, camera, frameId }: NodeFrame, sunDirection: Vector3, opacity: number): void {
    if (!this.enabledValue || renderer === null || scene === null || camera === null || frameId === this.lastFrameId) return

    this.lastFrameId = frameId
    this.depthTexture.compareFunction = renderer.reversedDepthBuffer ? GreaterEqualCompare : LessEqualCompare
    const start = performance.now()
    // One view of a multi-view camera: they are a few centimetres apart.
    const viewer = (camera as ArrayCamera).isArrayCamera ? ((camera as ArrayCamera).cameras[0] ?? camera) : camera

    this.statistics.cascadesDrawn = 0
    this.setOpacity(opacity)
    this.waiting = false
    this.strength.value = cameraUpScratch.setFromMatrixPosition(viewer.matrixWorld).normalize().dot(sunDirection) > LOWEST_SUN_SINE ? opacity : 0
    if (this.strength.value === 0) {
      this.casters.clear()
      this.statistics.casters = 0

      return
    }

    this.casters.collect(scene, viewer)
    this.statistics.casters = this.casters.length
    if (this.casters.length === 0) this.strength.value = 0
    else this.drawCascades(renderer, viewer, sunDirection)

    this.statistics.updateMilliseconds = performance.now() - start
    if (this.waiting) this.requestFrame?.()
  }

  /**
   * The share of the direct sunlight that reaches the fragment past the objects, 1 without shadows. Built once per
   * material: a uniform branch skips it while the shadows are off.
   *
   * @param positionInView The fragment, in the rendered camera's frame (three's `positionView`), metres.
   * @param normalInView Its unit normal, in the same frame.
   */
  transmittance(positionInView: Node<'vec3'>, normalInView: Node<'vec3'>): Node<'float'> {
    return Fn(() => {
      const result = float(1).toVar()

      If(this.strength.greaterThan(0), () => {
        const lit = float(0).toVar()
        // The share of the answer still to come from wider cascades.
        const remaining = float(1).toVar()

        for (const [index, cascade] of this.maps.entries()) {
          If(remaining.greaterThan(0).and(cascade.normalOffsetMeters.greaterThan(0)), () => {
            const point = cascade.viewToMap.mul(vec4(positionInView.add(normalInView.mul(cascade.normalOffsetMeters)), 1)).xyz.toConst()
            const weight = clamp(float(1).sub(max(point.x.abs(), point.y.abs())).div(EDGE_FADE), 0, 1).toConst()

            If(weight.greaterThan(0), () => {
              const uv = vec2(point.x.mul(0.5).add(0.5), float(0.5).sub(point.y.mul(0.5)))

              lit.addAssign(
                sampleShadow({ map: this.depthTexture, texels: this.texels, layer: index }, uv, clamp(point.z, 0, 1))
                  .mul(weight)
                  .mul(remaining),
              )
              remaining.mulAssign(float(1).sub(weight))
            })
          })
        }

        result.assign(mix(float(1), lit.add(remaining), this.strength))
      })

      return result
    })() as unknown as Node<'float'>
  }

  /** Frees the GPU memory and lets go of the scene's objects. The settings stay: a render afterwards draws the shadows again. */
  dispose(): void {
    this.strength.value = 0
    this.invalidate()
    this.casters.clear()
    this.renderer = null
    this.scene.children.length = 0
    this.target.dispose()
    this.depthTexture.dispose()
    this.material.dispose()
  }

  protected readonly texels: UniformNode<'float', number> = uniform(1)

  /** Sizes the texture for the settings (a texel while off) and forgets what it held. */
  protected resize(): void {
    const size = this.enabledValue ? this.mapSizeValue : 1
    const image = this.depthTexture.image as { width: number; height: number; depth: number }

    this.invalidate()
    this.statistics.cascadesDrawnTotal = 0
    this.requestFrame?.()
    const layers = this.enabledValue ? Math.max(this.cascadeCount, 2) : 2

    if (image.width === size && image.depth === layers) return

    this.target.setSize(size, size, layers)
    image.width = size
    image.height = size
    image.depth = layers
    this.depthTexture.needsUpdate = true
    this.texels.value = size
  }

  /**
   * Draws the cascades out of date: at once where the view is no longer covered and for the nearest, one a frame for the
   * others, so moving objects cost two draws a frame at most.
   *
   * @hot
   */
  protected drawCascades(renderer: Renderer, camera: Camera, sunDirection: Vector3): void {
    this.reach.startMeters = this.nearestCasterDepth(camera)
    this.reach.count = this.cascadeCount
    this.reach.distanceMeters = this.distanceMetersValue
    let longestWaiting = -1
    let changedCount = 0
    let longestWaitingChanged = false

    for (let index = 0; index < this.cascadeCount; index++) {
      const cascade = this.maps[index]!

      cascadeSlice(camera.projectionMatrix, cascadeRange(index, this.reach, range), slice)
      pointOnViewAxis(camera, slice.centerDepthMeters, cascade.viewCenter)
      cascade.viewRadius = slice.radiusMeters
      const covered = cascade.placement.covers(cascade.viewCenter, cascade.viewRadius)
      const changed = covered && this.changed(cascade, sunDirection)

      if (!covered || ((changed || cascade.animated) && index === 0)) {
        this.draw(renderer, camera, index, sunDirection)
        continue
      }

      if (!changed && !cascade.animated) continue

      cascade.waitingFrames++
      if (changed) changedCount++

      if (longestWaiting !== -1 && cascade.waitingFrames <= this.maps[longestWaiting]!.waitingFrames) continue

      longestWaiting = index
      longestWaitingChanged = changed
    }

    // Only for changes that were seen: a mesh that may be animated would keep an app that renders on demand awake.
    this.waiting = changedCount > (longestWaitingChanged ? 1 : 0)
    if (longestWaiting !== -1) this.draw(renderer, camera, longestWaiting, sunDirection)
  }

  /** A depth before which nothing in view is shaded: what is in view is at least this deep at the nearest caster's distance. @hot */
  protected nearestCasterDepth(camera: Camera): number {
    let nearest = Infinity

    for (let index = 0; index < this.casters.length; index++) nearest = Math.min(nearest, this.casters.at(index).distanceMeters)

    return nearest * viewCornerCosine(camera.projectionMatrix)
  }

  /** Drawn while the flat map still rolled up, a building's shadow is that of its bent shape: all again once it is whole. @hot */
  protected setOpacity(opacity: number): void {
    if (opacity === 1 && this.opacity < 1) this.invalidate()

    this.opacity = opacity
  }

  /** Whether the caster can shade something in the cascade. @hot */
  protected reaches({ placement }: Cascade, caster: ShadowCaster): boolean {
    return caster.unbounded || placement.reaches(caster.sphere.center, caster.sphere.radius)
  }

  /** Whether the sun, or the casters that reach the cascade, differ from what it holds. Notes whether one may be animated. @hot */
  protected changed(cascade: Cascade, sunDirection: Vector3): boolean {
    const { drawnFrom, placement } = cascade
    const texelMeters = (2 * placement.extent) / this.mapSizeValue

    cascade.animated = false
    drawnFrom.begin()
    for (let index = 0; index < this.casters.length; index++) {
      const caster = this.casters.at(index)

      if (!this.reaches(cascade, caster)) continue

      // One smaller than a texel leaves no shape to see move.
      cascade.animated ||= caster.animated && (caster.unbounded || caster.sphere.radius * 2 > texelMeters)
      followCaster(caster, drawnFrom, texelMeters * MOVE_TEXELS)
    }

    // Ends the list with what is no mesh's id, so that one caster fewer shows.
    drawnFrom.follow(-1)

    return drawnFrom.stale || placement.light.distanceTo(sunDirection) > SUN_TURN_RADIANS
  }

  /** Draws the casters that reach one cascade into its layer, placed anew around the view. @hot */
  protected draw(renderer: Renderer, camera: Camera, layer: number, sunDirection: Vector3): void {
    const cascade = this.maps[layer]!

    cascade.placement.place(cascade.viewCenter, cascade.viewRadius, sunDirection, this.mapSizeValue)
    this.changed(cascade, sunDirection)
    this.aim(cascade, this.gather(cascade))
    cascade.camera.layers.mask = camera.layers.mask
    const skipped = backgroundDrawsSkipped()
    const state = RendererUtils.resetRendererState(renderer, this.rendererState as RendererState)

    try {
      renderer.setRenderTarget(this.target, layer)
      this.renderer = renderer
      renderer.setRenderObjectFunction(this.drawCaster)
      renderer.render(this.scene, cascade.camera)
    } finally {
      RendererUtils.restoreRendererState(renderer, state)
      this.scene.children.length = 0
    }

    this.show(cascade, renderer)
    cascade.waitingFrames = 0
    this.statistics.cascadesDrawn++
    this.statistics.cascadesDrawnTotal++
    // A caster whose shader still compiles is missing: the earth asks for a frame once it is ready.
    if (backgroundDrawsSkipped() === skipped) cascade.drawnFrom.drawn()
    else cascade.drawnFrom.invalidate()
  }

  /** Puts the casters that reach the cascade in the scene to draw. Returns how far towards the sun they stand, metres. @hot */
  protected gather(cascade: Cascade): number {
    const { placement } = cascade
    const { children } = this.scene
    let previousRoot: Object3D | null = null
    let top = placement.centerAlong + placement.extent

    children.length = 0
    for (let index = 0; index < this.casters.length; index++) {
      const caster = this.casters.at(index)

      if (!this.reaches(cascade, caster)) continue

      // Not for a mesh that is never culled and stands elsewhere: the depth would span the way to it, too coarse for the rest.
      if (placement.reaches(caster.sphere.center, caster.sphere.radius)) {
        top = Math.max(top, caster.sphere.center.dot(placement.light) + caster.sphere.radius)
      }

      // Its root's children come with it, and follow each other in the list.
      if (caster.root === previousRoot) continue

      previousRoot = caster.root
      children[children.length] = caster.root
    }

    return top
  }

  /** Points the cascade's camera down the sun's rays, from the top of its casters to the bottom of its sphere. @hot */
  protected aim({ placement, camera }: Cascade, top: number): void {
    const { axisU, axisV, light, centerU, centerV, centerAlong, extent } = placement

    camera.matrix.makeBasis(axisU, axisV, light)
    camera.matrix.setPosition(
      axisU.x * centerU + axisV.x * centerV + light.x * top,
      axisU.y * centerU + axisV.y * centerV + light.y * top,
      axisU.z * centerU + axisV.z * centerV + light.z * top,
    )
    camera.matrixWorldNeedsUpdate = true
    camera.updateMatrixWorld()
    camera.left = -extent
    camera.right = extent
    camera.bottom = -extent
    camera.top = extent
    camera.near = 0
    camera.far = top - centerAlong + extent
    camera.updateProjectionMatrix()
  }

  /** Makes the shaders read the cascade as just drawn. @hot */
  protected show({ camera, placement, worldToMap, normalOffsetMeters }: Cascade, renderer: Renderer): void {
    const texel = (2 * placement.extent) / this.mapSizeValue
    const reversed = renderer.reversedDepthBuffer
    const bias = (DEPTH_BIAS_TEXELS * texel) / camera.far

    // Depth as the texture stores it: WebGL's clip space runs from -1 to 1, unless reversed.
    if (renderer.coordinateSystem === WebGLCoordinateSystem && !reversed) worldToMap.makeScale(1, 1, 0.5).setPosition(0, 0, 0.5 - bias)
    else worldToMap.makeTranslation(0, 0, reversed ? bias : -bias)

    worldToMap.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse)
    normalOffsetMeters.value = NORMAL_OFFSET_TEXELS * texel
  }
}

type RenderObjectFunction = NonNullable<Parameters<Renderer['setRenderObjectFunction']>[0]>
type RendererState = ReturnType<typeof RendererUtils.saveRendererState>
