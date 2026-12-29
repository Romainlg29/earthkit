import type { Node, RTTNode, TextureNode, UniformNode } from 'three/webgpu'
import { CLOUD_QUALITY_LEVELS, CLOUD_VOLUME_FADE_SHARE, type CloudState } from './cloudSettings.js'
import { HalfFloatType, type Material, type PerspectiveCamera, Vector2 } from 'three'
import { type CloudHit, type CloudVolume, DOME_TOP_LIGHT_GAIN, cloudOpacity, shellCrossing } from './cloudNodes.js'
import { findCirrus } from './cirrus.js'
import { nearLayerThen } from './cloudNearLayer.js'
import { composeCloudLayer, hideBehindUndrawn, over, stackCloudLayer, type StackedCloudLayer } from './cloudLayerStack.js'
import type { CloudFlashes } from './cloudFlashes.js'
import type { CloudLighting } from './cloudLighting.js'
import type { CloudMarch } from './cloudMarch.js'
import type { CloudPassFrame, CloudPixelRay, CloudRayAim, CloudSheetFind } from './cloudPassTypes.js'
import type { CloudPassHost } from './cloudPassHost.js'
import type { CloudShading } from './cloudShading.js'
import { CloudTemporalNode, cloudFrameJitter, cloudFrameOffset, cloudHistoryWeight, cloudRebuildFrames, type CloudSceneDistance } from './temporal.js'
import { pixelStepShare } from './pixelStepShare.js'
import { drawWithDistances, nearestCloudKilometers, NO_CLOUD_KILOMETERS } from './cloudDistances.js'
import { DEPTH_SAMPLE_OFFSET_PIXELS, depthSlackKilometers, shellPixel } from './shellPixel.js'
import { rainShafts } from './rainShafts.js'
import { Fn, If, float, isBackgroundDepth, max, min, property, rtt, saturate, screenSize, screenUV, select, uniform, vec3, vec4 } from 'three/tsl'
import { type RenderPassInputs } from '@earthkit/globe/plugin'
import { compileInBackground } from '@earthkit/globe/rendering'
import { createScreenCameraNodes, getTranslucentOnScreen, screenViewDirection, viewToWorldDirection, viewZFromDepth } from '@earthkit/globe/nodes'

/** Where the shafts' frames are reprojected, kilometres along the ray. */
const SHAFT_REPROJECTION_KILOMETERS = 4

/** Terrain past this distance and the sky behind it count as one side of an edge when the clouds are rebuilt, metres. */
const SCENE_REACH_METERS = 100_000

/** The last cloud pass registered, numbered from 1. */
let lastSequence = 0

/**
 * The clouds' render pass: the sheet or the steps through the layer's thickness, the volume near the camera,
 * drawn at a lower resolution and rebuilt from the frames before (`CloudTemporalNode`), over the stage's colour.
 *
 * @internal
 */
export class CloudPass {
  protected readonly host: CloudPassHost
  protected readonly shading: CloudShading
  protected readonly lighting: CloudLighting
  protected readonly march: CloudMarch
  /** Whether the pass draws rain shafts: from the first finite `showerVisibilityMeters` on, off by a uniform after. */
  protected showersBuilt = false
  /** Whether the volume draws flashes: from the first `Clouds.createFlash` of a layer with one on, dark by a uniform after. */
  protected flashesBuilt = false
  /** The registration's place among the cloud layers (`registered`), 0 while there is none. */
  protected sequence = 0
  /** What the last build draws at the host's resolution scale and rebuilds at full resolution: the clouds, and the rain shafts. */
  protected lowResolution: RTTNode[] = []

  constructor(host: CloudPassHost) {
    this.host = host
    this.shading = host.shading
    this.lighting = host.lighting
    this.march = host.march
  }

  /** Builds the rain shafts in from the first `state` that rains: true when the pass must be built again for them. */
  followShowers(state: CloudState): boolean {
    if (this.showersBuilt || !Number.isFinite(state.showerVisibilityMeters)) return false

    this.showersBuilt = true

    return true
  }

  /** Builds the flashes' light in from the first flash of a layer with a volume: true when the pass must be built again for it. */
  followFlashes(flashes: CloudFlashes, hasVolume: boolean): boolean {
    if (this.flashesBuilt || !hasVolume || flashes.size === 0) return false

    this.flashesBuilt = true
    this.march.volumeLighting.flashes = flashes

    return true
  }

  /** The pass is registered, again or for the first time: it is composed after every layer registered before. */
  registered(): void {
    this.sequence = ++lastSequence
  }

  /** The pass left the screen: layers built from now on are not composed with it. */
  unregistered(): void {
    this.sequence = 0
  }

  /** Draws at the host's resolution scale from the next frame on: a resize, nothing compiles. */
  followResolutionScale(): void {
    for (const target of this.lowResolution) target.setResolutionScale(this.host.resolutionScale())
  }

  /** The render pass: the clouds over the stage's colour (the scene with its sky and haze). */
  build(inputs: RenderPassInputs): Node {
    this.lowResolution = []
    const pass = this.beginPass(inputs)
    const clouds = this.cloudsNode(pass)
    // 1 once this build's pass has compiled (it compiles in the background), 0 before: one per build, so that an output
    // still showing an earlier build of this registration keeps its clouds while this one compiles.
    const layerShown = uniform(1)
    const layer = this.layerNode(pass, clouds, layerShown)
    const shafts = this.showersBuilt ? this.shaftsNode(pass) : null

    this.host.built(inputs.atmosphere)

    return this.composite(pass, layer, layerShown, shafts)
  }

  /** The build's camera nodes, quality and per-frame jitter. */
  protected beginPass(inputs: RenderPassInputs): CloudPassFrame {
    const { camera, atmosphere } = inputs
    const perspective = camera as PerspectiveCamera

    if (!perspective.isPerspectiveCamera) throw new Error('Clouds: only perspective cameras are supported.')

    const { projectionMatrixInverse, worldMatrix, near, far } = createScreenCameraNodes(camera)
    const view = this.host.createViewNodes(camera)
    // The projection's vertical scale: one over the tangent of half the field of view.
    const focal = uniform(1).onRenderUpdate(() => camera.projectionMatrix.elements[5])
    const alongRay = atmosphere?.createAerialPerspectiveAlongRay(camera) ?? null
    const { thicknessSteps, volumetricSteps } = CLOUD_QUALITY_LEVELS[this.host.quality()]
    const resolutionScale = this.host.resolutionScale()
    // Drawn at a lower resolution and rebuilt from the frames before: the rays and the steps move a little each frame.
    // More frames of offsets at the lower resolutions 'auto' steps to, read each frame: a step compiles nothing.
    const frameOffset = uniform(new Vector2()).onFrameUpdate(
      ({ frameId }, self) => void cloudFrameOffset(frameId, self.value, cloudRebuildFrames(this.host.resolutionScale())),
    )
    const frameShare = uniform(0).onFrameUpdate(({ frameId }) => cloudFrameJitter(frameId, cloudRebuildFrames(this.host.resolutionScale())))
    // Moved by a share each frame, so that the frames rebuilt together see different steps.
    const jitter = pixelStepShare(frameShare)
    // The clouds near the camera are a volume (or the near layer in its place), and the layer is only drawn beyond, where
    // they fade into it.
    const farStartKilometers = this.shading.volumeLookKilometers.mul(1 - CLOUD_VOLUME_FADE_SHARE)

    return {
      ...inputs,
      projectionMatrixInverse,
      worldMatrix,
      near,
      far,
      view,
      focal,
      alongRay,
      thicknessSteps,
      volumetricSteps,
      resolutionScale,
      frameOffset,
      jitter,
      farStartKilometers,
      cloudKilometers: property('float'),
    } as unknown as CloudPassFrame
  }

  /** The clouds alone, premultiplied: their light and their coverage. */
  protected cloudsNode(pass: CloudPassFrame): Node<'vec4'> {
    const { projectionMatrixInverse, worldMatrix, frameOffset } = pass
    const { visibility } = pass.view

    return Fn(() => {
      const rayCoordinates = screenUV.add(frameOffset.div(screenSize))
      const viewDirection = screenViewDirection(rayCoordinates, projectionMatrixInverse).toConst()
      const direction = viewToWorldDirection(viewDirection, worldMatrix).toConst()
      const result = vec4(0).toVar()

      pass.cloudKilometers.assign(NO_CLOUD_KILOMETERS)

      If(visibility.greaterThan(0).and(this.shading.coverage.greaterThan(0)), () => {
        this.drawClouds(pass, { rayCoordinates, viewDirection, direction } as unknown as CloudPixelRay, result as unknown as Node<'vec4'>)
        hideBehindUndrawn(this.shading, pass, direction as unknown as Node<'vec3'>, result as unknown as Node<'vec4'>)
      })

      return result
    })() as unknown as Node<'vec4'>
  }

  /** A pixel's clouds into `result`: the sheet or the steps through the thickness, their light and haze, then the volume. */
  protected drawClouds(pass: CloudPassFrame, ray: CloudPixelRay, result: Node<'vec4'>): void {
    const { focal } = pass
    const { scaledCamera, scaledOffset } = pass.view
    const { direction } = ray
    const sceneKilometers = this.sceneKilometers(pass, ray)
    // A pixel's width at one kilometre, kilometres.
    const pixelPerKilometer = float(2).div(focal.mul(screenSize.y)).toConst()
    // What the sheet or the steps through the thickness find: the cloud's point, its optical depth upwards and along
    // the view, how far it is lit as a top (1) or a base (0), and its distance (negative: none).
    const hit: CloudHit = {
      distanceKilometers: float(-1).toVar(),
      point: vec3(0).toVar(),
      opticalDepth: float(0).toVar(),
      viewOpticalDepth: float(0).toVar(),
      fromAbove: float(0).toVar(),
      normal: vec3(0).toVar(),
      ...(this.shading.drawsNearLayer ? { volumeLook: float(0).toVar() } : {}),
    }
    // How many pixels the layer's thickness spans where it must be stepped through; 0 where one sample does.
    const marchPixels = float(0).toVar()
    // The ray against the mid-height shell, scaled to a unit sphere: |o' + t d'|² = 1.
    const sheet = shellCrossing(scaledCamera, scaledOffset, direction.mul(this.shading.inverseRadii))
    const pixel: CloudPixelRay = { ...ray, sceneKilometers, pixelPerKilometer } as CloudPixelRay

    const drawLayer = nearLayerThen(this.shading, { pass, pixel, hit }, frame => this.findLayer(frame, pixel, { sheet, hit, marchPixels } as CloudSheetFind))

    If(this.shading.streaks.greaterThan(0.5), () => findCirrus(this.shading, pass, { ...pixel, depthOffsetPixels: this.depthOffsetPixels() }, hit)).Else(
      drawLayer,
    )

    this.shadeHit(pass, pixel, hit, result)
    this.addVolume(pass, pixel, result)
  }

  /** The layer into `found.hit`: its sheet, or the steps through its thickness where that shows. */
  protected findLayer(pass: CloudPassFrame, pixel: CloudPixelRay, found: CloudSheetFind): void {
    const { view, thicknessSteps, farStartKilometers, jitter } = pass
    const { direction, sceneKilometers, pixelPerKilometer } = pixel
    const { sheet, hit, marchPixels } = found

    this.findSheet(pass, pixel, found)
    // Above the layer, a ray can pass over the mid-height shell and still cross the top of the layer, at the limb.
    If(sheet.hits.not().and(view.scaledOffsetTop.greaterThan(0)), () => {
      marchPixels.assign(1e6)
    })
    // One march in the shader, for both cases: it is the costly part to compile.
    If(marchPixels.greaterThan(0), () => {
      this.march.marchThickness(
        view,
        {
          direction,
          startKilometers: farStartKilometers,
          farJitter: jitter,
          sceneKilometers,
          pixelPerKilometer,
          thicknessPixels: marchPixels,
          maximumSteps: thicknessSteps,
        },
        hit,
      )
    })
  }

  /** How far the scene is along a pixel's ray, kilometres (1e9 for the sky). */
  protected sceneKilometers(pass: CloudPassFrame, { rayCoordinates, viewDirection }: CloudRayAim): Node<'float'> {
    const { depth, near, far } = pass
    // At a lower resolution, the scene's depth is read where this pixel's ray goes: as given, it would be read by the
    // low-resolution pixel's coordinates, from the wrong place in the full-resolution depth.
    const depthTexture = depth as unknown as Partial<TextureNode>
    const sceneDepth = (typeof depthTexture.sample === 'function' ? depthTexture.sample(rayCoordinates).x : depth).toConst() as unknown as Node<'float'>
    const viewZ = viewZFromDepth(sceneDepth, near, far)

    return select(isBackgroundDepth(sceneDepth), float(1e9), viewZ.div(viewDirection.z).div(1000)).toConst() as unknown as Node<'float'>
  }

  /** The scene's distance along the view for the rebuild, metres, the same for all past `SCENE_REACH_METERS`. */
  protected sceneDistance({ depth, near, far }: CloudPassFrame): CloudSceneDistance | null {
    const depthTexture = depth as unknown as Partial<TextureNode>

    if (typeof depthTexture.sample !== 'function') return null

    return coordinates => {
      const sceneDepth = depthTexture.sample!(coordinates).x.toConst() as unknown as Node<'float'>
      const meters = min(viewZFromDepth(sceneDepth, near, far).negate(), SCENE_REACH_METERS)

      return select(isBackgroundDepth(sceneDepth), float(SCENE_REACH_METERS), meters) as unknown as Node<'float'>
    }
  }

  /**
   * The rain shafts under the layer, premultiplied, in their own pass: drawn and rebuilt as the clouds are, but composed
   * over the terrain in front of the layer too, where the clouds' pass draws nothing.
   */
  protected shaftsNode(pass: CloudPassFrame): Node<'vec4'> {
    const { camera, disposeOnRebuild, resolutionScale, frameOffset, projectionMatrixInverse, worldMatrix, view, jitter, atmosphere, alongRay } = pass
    const shafts = Fn(() => {
      const rayCoordinates = screenUV.add(frameOffset.div(screenSize))
      const viewDirection = screenViewDirection(rayCoordinates, projectionMatrixInverse).toConst()
      const direction = viewToWorldDirection(viewDirection, worldMatrix).toConst()
      const sceneKilometers = this.sceneKilometers(pass, { rayCoordinates, viewDirection } as unknown as CloudPixelRay)

      return rainShafts(this.shading, { view, direction, sceneKilometers, jitter, atmosphere, alongRay })
    })() as unknown as Node<'vec4'>

    const lowResolution = rtt(shafts, null, null, { resolutionScale, type: HalfFloatType, depthBuffer: false })
    const shown = uniform(1)

    this.lowResolution.push(lowResolution as unknown as RTTNode)

    disposeOnRebuild(lowResolution as unknown as { dispose(): void })
    // Compiled in the background as the clouds' pass is, hidden until then. Reads three r187's RTTNode `_quadMesh`.
    const material = (lowResolution as unknown as { _quadMesh?: { material?: Material } })._quadMesh?.material

    if (material !== undefined) {
      shown.value = 0
      compileInBackground(material, {
        onReady: () => {
          shown.value = 1
          this.host.showersCompiled()
        },
      })
    }

    // Reprojected a few kilometres out, where most of the shafts' light comes from.
    const rebuilt = new CloudTemporalNode(lowResolution as unknown as TextureNode, camera, frameOffset as unknown as Node<'vec2'>, {
      reprojectionDistance: () => float(SHAFT_REPROJECTION_KILOMETERS),
      sceneDistance: this.sceneDistance(pass),
      historyWeight: () => cloudHistoryWeight(cloudRebuildFrames(this.host.resolutionScale())),
    })

    disposeOnRebuild(rebuilt)

    // Rendered only while it rains under the base: dry, or above it, neither pass draws. The passes read this a frame
    // late (before the frame's uniforms), so the output is read from the second raining frame on, never stale.
    let rainedBefore = false
    const drawing = uniform(0).onFrameUpdate(() => {
      const raining = this.shading.showerExtinction.value > 0 && view.scaledOffsetBase.value < 0
      const drawn = raining && rainedBefore

      lowResolution.autoUpdate = raining
      rebuilt.active = raining

      rainedBefore = raining

      return drawn ? shown.value : 0
    })

    return vec4(rebuilt as unknown as Node<'vec4'>).mul(drawing) as unknown as Node<'vec4'>
  }

  /**
   * How far the scene's depth may be read from the ray, in pixels of the target drawn. At a lower resolution, the depth
   * is the nearest full-resolution pixel's: at the highest scale, as `'auto'` may lower it without building again.
   */
  protected depthOffsetPixels(): number {
    return CLOUD_QUALITY_LEVELS[this.host.quality()].resolutionScale * (Math.SQRT1_2 + DEPTH_SAMPLE_OFFSET_PIXELS)
  }

  /** Where the ray meets the mid-height shell: the sheet's cloud into `hit`, or how many pixels to step through the thickness. */
  protected findSheet(pass: CloudPassFrame, pixel: CloudPixelRay, found: CloudSheetFind): void {
    const { jitter } = pass
    const { cameraKilometers, scaledOffset } = pass.view
    const { direction, sceneKilometers, pixelPerKilometer } = pixel
    const { sheet, hit, marchPixels } = found

    If(sheet.hits, () => {
      const outside = scaledOffset.greaterThan(0)
      // Above the shell its top (the near hit), under it its base (the far hit).
      const distanceKilometers = select(outside, sheet.near, sheet.far).toConst()

      If(distanceKilometers.greaterThan(0), () => {
        const seen = shellPixel({ cameraKilometers, direction, distanceKilometers, pixelPerKilometer }, this.shading.inverseSquaredRadii)
        const { point, up, incidence, slant, footprintKilometers } = seen
        const sceneLimitKilometers = sceneKilometers.add(depthSlackKilometers(seen, outside, this.depthOffsetPixels())).toConst()
        // The far layer takes over from the volume pixel by pixel across the fade band, so a cloud it
        // finds there never hides the clouds behind it from the pixels where the volume still counts.
        const drawn = distanceKilometers.lessThan(sceneLimitKilometers).and(this.shading.farWeight(distanceKilometers).greaterThan(jitter))
        // Past the near layer's last read, where it hands over (`nearLayerThen`); before that the far weight alone holds it back.
        const inFront = this.shading.drawsNearLayer ? drawn.and(distanceKilometers.greaterThanEqual(pass.farStartKilometers)) : drawn
        const sampleSheet = (): void => {
          const density = this.shading.density(point, footprintKilometers, false).toConst()

          If(density.greaterThan(0), () => {
            hit.distanceKilometers.assign(distanceKilometers)
            hit.point.assign(point)
            hit.opticalDepth.assign(density.mul(this.shading.maximumOpticalDepth))
            hit.viewOpticalDepth.assign(hit.opticalDepth.div(incidence))
            // Lit as the steps light a cloud's dome where its slopes fade out, so the two meet without a seam.
            hit.fromAbove.assign(select(outside, saturate(density.mul(DOME_TOP_LIGHT_GAIN)), float(0)))
            hit.normal.assign(up)
          })
        }

        // How far apart on the screen the layer's base and top are along this pixel, in pixels: its thickness only
        // shows at a slant, close enough.
        const thicknessPixels = this.shading.thicknessKilometers.mul(slant).div(incidence).div(footprintKilometers)

        // Terrain in front of the mid-height shell may still stand in the layer (a mountain): clouds can hide its slopes.
        If(inFront.and(thicknessPixels.lessThan(2)), sampleSheet).Else(() => {
          marchPixels.assign(max(thicknessPixels, 2))
        })
      })
    })
  }

  /** The hit's light, hazed by the air in front of it, into `result`. */
  protected shadeHit(pass: CloudPassFrame, pixel: CloudPixelRay, hit: CloudHit, result: Node<'vec4'>): void {
    const { atmosphere, alongRay } = pass
    const { visibility } = pass.view
    const { direction } = pixel

    const alpha = float(0).toVar()
    const light = vec3(0).toVar()

    If(hit.distanceKilometers.greaterThanEqual(0), () => {
      alpha.assign(cloudOpacity(hit.viewOpticalDepth).mul(visibility))
      const up = hit.point.mul(this.shading.inverseSquaredRadii).normalize()

      light.assign(this.lighting.light(atmosphere, { ...hit, up, direction, alpha, visibility }))
    })

    If(alpha.greaterThan(0), () => {
      const hazed = vec3(light).toVar()

      if (alongRay !== null) {
        const air = alongRay(hit.distanceKilometers.mul(1000), direction)

        hazed.assign(light.mul(air.transmittance).add(air.radiance.mul(alpha)))
      }

      result.assign(vec4(hazed, alpha))
      pass.cloudKilometers.assign(hit.distanceKilometers)
    })
  }

  /** The volume in front of the far layer over `result`. */
  protected addVolume(pass: CloudPassFrame, pixel: CloudPixelRay, result: Node<'vec4'>): void {
    const { atmosphere, view, alongRay, volumetricSteps, jitter } = pass
    const { visibility } = pass.view
    const { direction, sceneKilometers, pixelPerKilometer } = pixel
    // The volume in front of the far layer: its light, and the share of what is behind it that it lets through.
    const volume: CloudVolume = {
      radiance: vec3(0).toVar(),
      transmittance: float(1).toVar(),
      distanceKilometers: float(0).toVar(),
      seenKilometers: float(0).toVar(),
    }

    If(this.shading.volumeRangeKilometers.greaterThan(0), () => {
      const slab = this.shading.slabSegment(view, direction)

      If(slab.hits, () => {
        this.march.marchVolume(
          view,
          { direction, enter: slab.enter, leave: min(slab.leave, sceneKilometers), pixelPerKilometer, atmosphere, maximumSteps: volumetricSteps, jitter },
          volume,
        )
      })
    })
    If(volume.transmittance.lessThan(1), () => {
      const volumeAlpha = float(1).sub(volume.transmittance).mul(visibility).toConst()
      const hazed = volume.radiance.mul(visibility).toVar()

      if (alongRay !== null) {
        const air = alongRay(volume.distanceKilometers.mul(1000), direction)

        hazed.assign(hazed.mul(air.transmittance).add(air.radiance.mul(volumeAlpha)))
      }

      const behindAlpha = volume.transmittance.mul(result.a)

      pass.cloudKilometers.assign(select(volumeAlpha.greaterThanEqual(behindAlpha), volume.seenKilometers, pass.cloudKilometers))
      result.assign(vec4(result.rgb.mul(float(1).sub(volumeAlpha)).add(hazed), result.a.add(volumeAlpha.mul(float(1).sub(result.a)))))
    })
  }

  /** The clouds as the pass shows them: rebuilt from the frames before. */
  protected layerNode(pass: CloudPassFrame, clouds: Node<'vec4'>, layerShown: UniformNode<'float', number>): Node<'vec4'> {
    const { camera, disposeOnRebuild, resolutionScale, frameOffset } = pass
    const { lowResolution, distances } = drawWithDistances(clouds, pass.cloudKilometers, resolutionScale)

    this.lowResolution.push(lowResolution)
    disposeOnRebuild(lowResolution as unknown as { dispose(): void })
    // The clouds' shader is the largest of the frame (seconds for the driver to compile, tens on WebGL 2): it compiles
    // in the background, and the layer stays clear until it is ready instead of freezing the frame. Reads three r187's
    // RTTNode `_quadMesh`.
    const quad = (lowResolution as unknown as { _quadMesh?: { material?: Material } })._quadMesh

    if (quad?.material !== undefined) {
      const material = quad.material

      this.host.compiling(material)
      layerShown.value = 0
      compileInBackground(material, {
        onReady: () => {
          layerShown.value = 1
          this.host.compiled(material)
        },
      })
    }

    const rebuilt = new CloudTemporalNode(lowResolution as unknown as TextureNode, camera, frameOffset as unknown as Node<'vec2'>, {
      reprojectionDistance: rays => nearestCloudKilometers(distances, rays),
      sceneDistance: this.sceneDistance(pass),
      historyWeight: () => cloudHistoryWeight(cloudRebuildFrames(this.host.resolutionScale())),
    })

    disposeOnRebuild(rebuilt)

    // No cloud anywhere (a clear preset's second layer): once compiled, neither pass draws. They read this a frame late, so
    // the output is read from the second clouded frame on, never stale.
    let wasDrawn = true
    const drawing = uniform(1).onFrameUpdate(() => {
      const drawn = layerShown.value === 0 || this.shading.coverage.value > 0
      const shown = drawn && wasDrawn

      lowResolution.autoUpdate = drawn
      rebuilt.active = drawn
      wasDrawn = drawn

      return shown ? 1 : 0
    })

    return vec4(rebuilt as unknown as Node<'vec4'>).mul(drawing) as unknown as Node<'vec4'>
  }

  /**
   * The clouds over the stage's colour, among the other layers' (`composeCloudLayer`), with their rain shafts, which hang
   * under them, in front.
   */
  protected composite(pass: CloudPassFrame, layer: Node<'vec4'>, layerShown: UniformNode<'float', number>, shafts: Node<'vec4'> | null): Node {
    const { color, depth, camera } = pass
    const masked = this.maskedLayer(pass, layer, layerShown)
    const { sequence } = this
    const stacked: StackedCloudLayer = {
      sequence,
      clouds: shafts === null ? masked : over(vec4(shafts).toVar() as unknown as Node<'vec4'>, masked),
      drawn: property('vec4') as unknown as Node<'vec4'>,
      baseMeters: () => this.host.baseMeters(),
      startKilometers: () => this.startKilometers(pass),
      drawnStartKilometers: property('float') as unknown as Node<'float'>,
      isRegistered: () => this.sequence === sequence,
    }
    const earlier = stackCloudLayer(depth, this, stacked)

    return composeCloudLayer(color, stacked, { earlier, translucent: getTranslucentOnScreen(depth), camera })
  }

  /** How far along a pixel's ray the layer starts, kilometres: 0 inside it, past everything where the ray misses it. */
  protected startKilometers({ view, projectionMatrixInverse, worldMatrix }: CloudPassFrame): Node<'float'> {
    const direction = viewToWorldDirection(screenViewDirection(screenUV, projectionMatrixInverse), worldMatrix)
    const slab = this.shading.slabSegment(view, direction)

    return select(slab.hits, slab.enter, float(1e9)) as unknown as Node<'float'>
  }

  /** The clouds once their pass has compiled; none in front of terrain before the layer. */
  protected maskedLayer(pass: CloudPassFrame, layer: Node<'vec4'>, layerShown: UniformNode<'float', number>): Node<'vec4'> {
    const { depth, projectionMatrixInverse, worldMatrix, near, far, view, focal } = pass

    return Fn(() => {
      // Until the low-resolution pass has compiled its target holds the renderer's clear colour, not clouds.
      const cloud = vec4(layer).mul(layerShown).toVar()

      // The low-resolution clouds spill a pixel over the edges of terrain in front of them: none in front of the layer.
      const viewDirection = screenViewDirection(screenUV, projectionMatrixInverse).toConst()
      const direction = viewToWorldDirection(viewDirection, worldMatrix).toConst()

      If(isBackgroundDepth(depth).not(), () => {
        const viewZ = viewZFromDepth(depth, near, far)
        const sceneKilometers = viewZ.div(viewDirection.z).div(1000)
        const slab = this.shading.slabSegment(view, direction)
        const pixelPerKilometer = float(2).div(focal.mul(screenSize.y))
        const ray = { cameraKilometers: view.cameraKilometers, direction, distanceKilometers: slab.enter, pixelPerKilometer }
        const seen = shellPixel(ray, this.shading.inverseSquaredRadii)
        const slackKilometers = depthSlackKilometers(seen, view.scaledOffsetTop.greaterThan(0), DEPTH_SAMPLE_OFFSET_PIXELS)

        If(slab.hits.not().or(sceneKilometers.add(slackKilometers).lessThan(slab.enter)), () => {
          cloud.assign(vec4(0))
        })
      })

      return cloud
    })() as unknown as Node<'vec4'>
  }
}
