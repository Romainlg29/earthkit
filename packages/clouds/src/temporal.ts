import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection, type ScreenCameraNodes } from '@earthkit/globe/nodes'
import { HalfFloatType, LinearFilter, Matrix3, Matrix4, RenderTarget, Vector2, Vector3, type Camera, type PerspectiveCamera } from 'three'
import { bool, dot, exp, float, Fn, int, getScreenPosition, If, max, min, mix, screenUV, texture, uniform, vec2, vec4 } from 'three/tsl'
import { Node, NodeMaterial, NodeUpdateType, QuadMesh, RendererUtils, type NodeBuilder, type NodeFrame, type TextureNode } from 'three/webgpu'
import { fractional } from './cloudNodes.js'

/** This frame's low-resolution rays by a pixel: where on the screen they are read, and one's size. */
export interface CloudRaysRead {
  readonly aligned: Node<'vec2'>
  readonly texel: Node<'vec2'>
}

/** Where a pixel's clouds are, for reprojecting them into the previous frame: kilometres along its ray, built in the shader that reads it. */
export type CloudReprojectionDistance = (rays: CloudRaysRead) => Node<'float'>

/** How far the scene is at a place on the screen (0 to 1), in any unit, built in the shader that reads it. */
export type CloudSceneDistance = (coordinates: Node<'vec2'>) => Node<'float'>

/** The distances the rebuild reads. */
export interface CloudRebuildDistances {
  /** Where a pixel's clouds are. */
  readonly reprojectionDistance: CloudReprojectionDistance
  /** Where the scene is, which keeps an object's silhouette free of a fringe; null when its depth cannot be sampled. */
  readonly sceneDistance: CloudSceneDistance | null
  /** The share of the history kept each frame where it is valid (`cloudHistoryWeight`), read each frame. */
  readonly historyWeight: () => number
}

/**
 * How much the coverage must change around a pixel before the scene's depth is read there: flat cloud and clear sky go without.
 * At 0.06, a thin sunlit veil left lines on a dark object in a turn.
 */
const EDGE_COVERAGE_CHANGE = 0.01
/** Two pixels see the same thing when the nearer is at least this share of the other's distance. */
const SAME_SCENE_SHARE = 0.7
const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
] as const

/** The directions of the rays at the corners around a pixel. */
export const CORNERS = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
] as const

/** A pixel's low-resolution clouds: at it, and the least and the most around it. */
interface CloudsAround {
  current: Node<'vec4'>
  lowest: Node<'vec4'>
  highest: Node<'vec4'>
}

/** The low-resolution pixels around a pixel: the nearest's centre, the pixel from it (in their pixels), and their size. */
interface RaysAround {
  nearest: Node<'vec2'>
  offset: Node<'vec2'>
  texel: Node<'vec2'>
}

const drawingBufferSize = new Vector2()
const scratchPosition = new Vector3()

/**
 * The clouds drawn at a lower resolution (`lowResolution`, premultiplied colour and coverage), rebuilt at full
 * resolution from the frames before: each frame's rays are offset a little, and each pixel blends them with the previous
 * frame's (reprojected at `reprojectionDistance`), clamped to this frame's colours around it so nothing trails
 * (Schneider 2015, as takram's). Its value is the rebuilt clouds, premultiplied: composite them over the scene. It owns
 * two render targets the size of the drawing buffer: dispose it with the pass. Internal.
 *
 * @example
 * // no-check
 * // Usage sketch: const rebuilt = new CloudTemporalNode(lowResolutionTexture, camera, frameOffsetNode, { reprojectionDistance, sceneDistance })
 */
export class CloudTemporalNode extends Node {
  static get type(): string {
    return 'CloudTemporalNode'
  }

  readonly lowResolution: TextureNode
  readonly camera: Camera
  /** This frame's offset of the low-resolution rays within their pixel, from -0.5 to 0.5 (`cloudFrameOffset`). */
  protected readonly frameOffset: Node<'vec2'>
  protected readonly reprojectionDistance: CloudReprojectionDistance
  protected readonly sceneDistance: CloudSceneDistance | null
  protected readonly keptShare: () => number
  protected readonly targets: [RenderTarget, RenderTarget]
  /** The target written last: the output. */
  protected current = 0
  protected readonly quad: QuadMesh
  protected readonly material: NodeMaterial
  protected readonly historyTexture: TextureNode
  protected readonly outputTexture: TextureNode
  /** 0 for a frame after the history became invalid (resized, first frame): the clouds start from this frame alone. */
  protected readonly historyWeight = uniform(0)
  /** The previous frame's camera: from it to this one, kilometres, and its view rotation and projection. */
  protected readonly cameraMotionKilometers = uniform(new Vector3())
  protected readonly previousViewRotation = uniform(new Matrix3())
  protected readonly previousProjection = uniform(new Matrix4())
  protected readonly screenCamera: ScreenCameraNodes
  protected readonly previousPositionMeters = new Vector3()
  protected readonly previousMatrixWorldInverse = new Matrix4()
  protected readonly previousProjectionMatrix = new Matrix4()
  protected hasPrevious = false
  /** Whether it renders each frame; off, it keeps no history, and its output is stale until it is back on. */
  active = true
  protected rendererState: ReturnType<typeof RendererUtils.saveRendererState> = {} as ReturnType<typeof RendererUtils.saveRendererState>
  protected lastFrame = -1

  constructor(
    lowResolution: TextureNode,
    camera: Camera,
    frameOffset: Node<'vec2'>,
    { reprojectionDistance, sceneDistance, historyWeight }: CloudRebuildDistances,
  ) {
    super('vec4')
    this.lowResolution = lowResolution
    this.camera = camera
    this.frameOffset = frameOffset
    this.reprojectionDistance = reprojectionDistance
    this.sceneDistance = sceneDistance
    this.keptShare = historyWeight
    this.screenCamera = createScreenCameraNodes(camera)
    const createTarget = (): RenderTarget => {
      const target = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false })

      target.texture.minFilter = LinearFilter
      target.texture.magFilter = LinearFilter

      return target
    }

    this.targets = [createTarget(), createTarget()]
    this.historyTexture = texture(this.targets[1].texture)
    this.outputTexture = texture(this.targets[0].texture)
    this.material = new NodeMaterial()
    this.material.name = 'CloudTemporalResolve'
    this.material.fragmentNode = this.resolve()
    this.quad = new QuadMesh(this.material)
    this.quad.name = 'Clouds [ temporal ]'
    this.updateBeforeType = NodeUpdateType.FRAME
  }

  override setup(_builder: NodeBuilder): Node<'vec4'> {
    return this.outputTexture.sample(screenUV) as unknown as Node<'vec4'>
  }

  /** The resolve shader: this frame's low-resolution clouds at the pixel, blended with the reprojected history. */
  protected resolve(): Node<'vec4'> {
    return Fn(() => {
      const coordinates = screenUV.toConst()
      const low = this.lowResolution
      // Its size is read from the node itself, which also makes this shader draw it: a sampled copy does not.
      const texel = vec2(1)
        .div(vec2(low.size(int(0)) as Node<'ivec2'>))
        .toConst()
      // This frame's rays were offset within their low-resolution pixel: read it where its ray met this pixel's.
      const aligned = coordinates.sub(this.frameOffset.mul(texel)).toConst()
      const current = vec4(low.sample(aligned)).toVar()
      // The colours around the pixel in this frame: the history is clamped to them.
      const lowest = vec4(current).toVar()
      const highest = vec4(current).toVar()

      for (const [x, y] of NEIGHBOURS) {
        const neighbour = low.sample(aligned.add(texel.mul(vec2(x, y))))

        lowest.assign(min(lowest, neighbour))
        highest.assign(max(highest, neighbour))
      }

      this.keepToOneSide(coordinates, aligned, texel, { current, lowest, highest })
      const result = vec4(current).toVar()

      If(this.historyWeight.greaterThan(0), () => {
        const { projectionMatrixInverse, worldMatrix } = this.screenCamera
        const direction = viewToWorldDirection(screenViewDirection(coordinates, projectionMatrixInverse), worldMatrix).toConst()
        // The cloud's point, from the previous camera, in its view axes: then where it was on the screen.
        const fromPrevious = this.cameraMotionKilometers.add(direction.mul(this.reprojectionDistance({ aligned, texel } as unknown as CloudRaysRead)))
        const previousView = this.previousViewRotation.mul(fromPrevious).toConst()
        const previous = getScreenPosition(previousView, this.previousProjection).toConst()
        const inside = previous.x
          .greaterThanEqual(0)
          .and(previous.x.lessThanEqual(1))
          .and(previous.y.greaterThanEqual(0))
          .and(previous.y.lessThanEqual(1))
          .and(previousView.z.lessThan(0))

        If(inside, () => {
          const history = this.historyTexture.sample(previous).toConst()
          const clamped = max(min(history, highest), lowest)

          result.assign(mix(current, clamped, this.historyWeight))
        })
      })

      return result
    })() as unknown as Node<'vec4'>
  }

  /**
   * At an object's silhouette, the low-resolution clouds around the pixel from its own side alone: blended across it,
   * the sky lost its clouds in an outline around the object, and the object gained some.
   */
  protected keepToOneSide(coordinates: Node<'vec2'>, aligned: Node<'vec2'>, texel: Node<'vec2'>, around: CloudsAround): void {
    const { sceneDistance } = this

    if (sceneDistance === null) return

    If(around.highest.a.sub(around.lowest.a).greaterThan(EDGE_COVERAGE_CHANGE), () => {
      const here = sceneDistance(coordinates).toConst()
      const nearest = aligned.div(texel).floor().add(0.5).toConst()
      // Whether the ray of the low-resolution pixel at `center` met this frame what the pixel sees.
      const isSameSide = (center: Node<'vec2'>): Node<'bool'> => {
        const there = sceneDistance(center.add(this.frameOffset).mul(texel) as unknown as Node<'vec2'>).toConst()

        return min(here, there).greaterThan(max(here, there).mul(SAME_SCENE_SHARE)).toConst() as unknown as Node<'bool'>
      }

      const offset = aligned.div(texel).sub(nearest).toConst()
      // The colours around were read between rays, up to two away on the side the pixel is off the nearest: an edge there
      // counts too, or a turn leaves dots of cloud on an object. The next rays on that side weigh most: a thin object hides there.
      const side = offset.sign().toConst()
      const reached = [vec2(0), vec2(side.x, 0), vec2(0, side.y), ...CORNERS.map(([x, y]) => side.mul(0.5).add(vec2(x, y).mul(1.5)))]
      let edge: Node<'bool'> = bool(false)

      for (const ray of reached) edge = edge.or(isSameSide(nearest.add(ray) as unknown as Node<'vec2'>).not()) as unknown as Node<'bool'>

      // Most clouds' own edges end here, with no object by them.
      If(edge, () => {
        this.blendOwnSide({ nearest, offset, texel } as unknown as RaysAround, isSameSide, around)
      })
    })
  }

  /** The clouds of the rays on the pixel's own side into `around`; left as they are when there is none (a sliver). */
  protected blendOwnSide({ nearest, offset, texel }: RaysAround, isSameSide: (center: Node<'vec2'>) => Node<'bool'>, around: CloudsAround): void {
    const { current, lowest, highest } = around
    const sum = vec4(0).toVar()
    const weights = float(0).toVar()
    const ownLowest = vec4(highest).toVar()
    const ownHighest = vec4(lowest).toVar()

    for (const [x, y] of [[0, 0], ...NEIGHBOURS] as const) {
      const center = nearest.add(vec2(x, y)).toConst()

      If(isSameSide(center as unknown as Node<'vec2'>), () => {
        const clouds = this.lowResolution.sample(center.mul(texel)).toConst()
        const away = offset.sub(vec2(x, y)).toConst()
        const weight = exp(dot(away, away).mul(-2)).toConst()

        sum.addAssign(clouds.mul(weight))
        weights.addAssign(weight)
        ownLowest.assign(min(ownLowest, clouds))
        ownHighest.assign(max(ownHighest, clouds))
      })
    }

    If(weights.greaterThan(0), () => {
      current.assign(sum.div(weights))
      lowest.assign(min(ownLowest, current))
      highest.assign(max(ownHighest, current))
    })
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const { renderer } = frame

    if (renderer === null || frame.frameId === this.lastFrame) return undefined

    if (!this.active) {
      this.hasPrevious = false

      return undefined
    }

    this.lastFrame = frame.frameId
    const camera = this.camera as PerspectiveCamera

    renderer.getDrawingBufferSize(drawingBufferSize)
    const width = Math.max(1, drawingBufferSize.width)
    const height = Math.max(1, drawingBufferSize.height)
    let valid = this.hasPrevious

    for (const target of this.targets) {
      if (target.width !== width || target.height !== height) {
        target.setSize(width, height)
        valid = false
      }
    }

    camera.updateMatrixWorld()
    const position = scratchPosition.setFromMatrixPosition(camera.matrixWorld)

    // In double precision on the CPU: the cameras are thousands of kilometres from the origin.
    this.cameraMotionKilometers.value.subVectors(position, this.previousPositionMeters).divideScalar(1000)
    this.previousViewRotation.value.setFromMatrix4(this.previousMatrixWorldInverse)
    this.previousProjection.value.copy(this.previousProjectionMatrix)
    this.historyWeight.value = valid ? this.keptShare() : 0

    const write = 1 - this.current

    this.historyTexture.value = this.targets[this.current]!.texture
    // As three's RTTNode: a clean renderer state for the quad, then the frame's state back. The clear colour stays: the
    // scene's pass may render inside, when the low-resolution clouds read its depth before the frame did, and its
    // cleared alpha tells the sky where nothing was drawn.
    RendererUtils.resetRendererState(renderer, this.rendererState)
    renderer.setClearColor(this.rendererState.clearColor, this.rendererState.clearAlpha)
    renderer.setRenderTarget(this.targets[write]!)
    this.quad.render(renderer)
    RendererUtils.restoreRendererState(renderer, this.rendererState)
    this.current = write
    this.outputTexture.value = this.targets[write]!.texture

    this.previousPositionMeters.copy(position)
    this.previousMatrixWorldInverse.copy(camera.matrixWorldInverse)
    this.previousProjectionMatrix.copy(camera.projectionMatrix)
    this.hasPrevious = true

    return undefined
  }

  override dispose(): void {
    for (const target of this.targets) target.dispose()

    this.material.dispose()
    super.dispose()
  }
}

/**
 * Internal: how many frames of offset rays the clouds are rebuilt from at `resolutionScale`: 8, or 16 under
 * `MANY_FRAMES_BELOW_SCALE`, where a low-resolution pixel covers more of the screen's and takes more offsets to fill.
 *
 * @example
 * // no-check
 * // Usage sketch: const frames = cloudRebuildFrames(clouds.resolutionScale)
 */
export const cloudRebuildFrames = (resolutionScale: number): number => (resolutionScale < MANY_FRAMES_BELOW_SCALE ? 16 : 8)

/** Under this resolution scale the clouds are rebuilt from 16 frames of offsets. */
const MANY_FRAMES_BELOW_SCALE = 0.3

/**
 * Internal: the share of the history kept each frame, for a rebuild from `frames` frames of offsets: about that many count.
 *
 * @example
 * // no-check
 * // Usage sketch: const weight = cloudHistoryWeight(8)
 */
export const cloudHistoryWeight = (frames: number): number => 1 - 1 / (frames + 2)

/**
 * Internal: the low-resolution rays' offset within their pixel for a frame, from -0.5 to 0.5: Halton (2, 3), `frames` long.
 *
 * @example
 * // no-check
 * // Usage sketch: const offset = cloudFrameOffset(frameNumber)
 */
export const cloudFrameOffset = (frame: number, target = new Vector2(), frames = 8): Vector2 => {
  const index = (frame % frames) + 1

  return target.set(halton(index, 2) - 0.5, halton(index, 3) - 0.5)
}

/**
 * Internal: how far into a step the clouds' march starts in a frame, from 0 to 1, on top of each pixel's own share. The rays'
 * offset comes back every `frames` frames: over those it must move on by the golden ratio's share, or each offset would keep
 * about the same start and draw a grid of dots.
 *
 * @example
 * // no-check
 * // Usage sketch: const start = cloudFrameJitter(frameNumber)
 */
export const cloudFrameJitter = (frame: number, frames = 8): number => fractional((frame % 1024) * ((frames / 2 + 0.618034) / frames))

const halton = (index: number, base: number): number => {
  let result = 0
  let fraction = 1
  let rest = index

  while (rest > 0) {
    fraction /= base
    result += fraction * (rest % base)
    rest = Math.floor(rest / base)
  }

  return result
}
