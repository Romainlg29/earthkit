import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection, type ScreenCameraNodes } from '@earthkit/globe/nodes'
import { HalfFloatType, LinearFilter, Matrix3, Matrix4, RenderTarget, Vector2, Vector3, type Camera, type PerspectiveCamera } from 'three'
import { Fn, int, getScreenPosition, If, max, min, mix, screenUV, texture, uniform, vec2, vec4 } from 'three/tsl'
import { Node, NodeMaterial, NodeUpdateType, QuadMesh, RendererUtils, type NodeBuilder, type NodeFrame, type TextureNode } from 'three/webgpu'

/** The share of the history kept each frame where it is valid: about the last ten frames count. */
const CLOUD_HISTORY_WEIGHT = 0.9

/**
 * Where a pixel's clouds are, for reprojecting them into the previous frame: kilometres along its ray (world axes, unit),
 * built in the shader that reads it.
 */
export type CloudReprojectionDistance = (direction: Node<'vec3'>) => Node<'float'>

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
 * // Usage sketch: const rebuilt = new CloudTemporalNode(lowResolutionTexture, camera, frameOffsetNode, distanceOf)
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

  constructor(lowResolution: TextureNode, camera: Camera, frameOffset: Node<'vec2'>, reprojectionDistance: CloudReprojectionDistance) {
    super('vec4')
    this.lowResolution = lowResolution
    this.camera = camera
    this.frameOffset = frameOffset
    this.reprojectionDistance = reprojectionDistance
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
      const current = low.sample(aligned).toConst()
      // The colours around the pixel in this frame: the history is clamped to them.
      const lowest = vec4(current).toVar()
      const highest = vec4(current).toVar()

      for (const [x, y] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ] as const) {
        const neighbour = low.sample(aligned.add(texel.mul(vec2(x, y))))

        lowest.assign(min(lowest, neighbour))
        highest.assign(max(highest, neighbour))
      }

      const result = vec4(current).toVar()

      If(this.historyWeight.greaterThan(0), () => {
        const { projectionMatrixInverse, worldMatrix } = this.screenCamera
        const direction = viewToWorldDirection(screenViewDirection(coordinates, projectionMatrixInverse), worldMatrix).toConst()
        // The cloud's point, from the previous camera, in its view axes: then where it was on the screen.
        const fromPrevious = this.cameraMotionKilometers.add(direction.mul(this.reprojectionDistance(direction)))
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
    this.historyWeight.value = valid ? CLOUD_HISTORY_WEIGHT : 0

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
 * Internal: the low-resolution rays' offset within their pixel for a frame, from -0.5 to 0.5: Halton (2, 3), eight frames long.
 *
 * @example
 * // no-check
 * // Usage sketch: const offset = cloudFrameOffset(frameNumber)
 */
export const cloudFrameOffset = (frame: number, target = new Vector2()): Vector2 => {
  const index = (frame % 8) + 1

  return target.set(halton(index, 2) - 0.5, halton(index, 3) - 0.5)
}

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
