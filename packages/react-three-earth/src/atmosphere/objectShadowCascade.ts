import { Matrix4, OrthographicCamera, Vector3, type DepthTexture } from 'three'
import { floor, int, texture, uniform, vec2 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { DrawnValues } from './DrawnValues.js'
import { CascadePlacement } from './shadowCascades.js'

/** One cascade: where it is, what it holds, and what the shaders read it with. */
export interface Cascade {
  placement: CascadePlacement
  camera: OrthographicCamera
  /** World to the cascade: x and y from -1 to 1 across, z the depth its texture stores. */
  worldToMap: Matrix4
  /** The rendered camera's view to the cascade, in 64 bits up to the upload: the shaders never see a position from the Earth's centre. */
  viewToMap: UniformNode<'mat4', Matrix4>
  /** How far off its surface a point is tested, metres; 0 while the cascade holds nothing. */
  normalOffsetMeters: UniformNode<'float', number>
  drawnFrom: DrawnValues
  /** Whether a caster in it may have moved without a trace: it is drawn again every frame there is. */
  animated: boolean
  /** The sphere around the part of this frame's view it shades, world metres. */
  viewCenter: Vector3
  viewRadius: number
  /** Frames since it was found out of date, to draw the longest waiting first. */
  waitingFrames: number
}

/** A cascade that holds nothing yet. */
export const createCascade = (): Cascade => {
  const worldToMap = new Matrix4()
  const viewToMap = uniform(new Matrix4())

  viewToMap.onRenderUpdate((frame, self) => {
    if (frame.camera !== null) self.value.multiplyMatrices(worldToMap, frame.camera.matrixWorld)
  })
  const camera = new OrthographicCamera()

  camera.matrixAutoUpdate = false

  return {
    placement: new CascadePlacement(),
    camera,
    worldToMap,
    viewToMap,
    normalOffsetMeters: uniform(0),
    drawnFrom: new DrawnValues(Infinity),
    animated: false,
    viewCenter: new Vector3(),
    viewRadius: 0,
    waitingFrames: 0,
  }
}

/** One cascade's layer of the object shadows' depth maps. */
export interface ShadowLayer {
  map: DepthTexture
  /** Texels across. */
  texels: Node<'float'>
  layer: number
}

/**
 * The share of a texel's neighbourhood that is lit at a depth: a 3 by 3 tent from four bilinear comparisons (Castaño,
 * "Shadow mapping summary", 2013).
 */
export const sampleShadow = ({ map, texels, layer }: ShadowLayer, uv: Node<'vec2'>, depth: Node<'float'>): Node<'float'> => {
  const scaled = uv.mul(texels).add(0.5).toConst()
  const base = floor(scaled).toConst()
  const fraction = scaled.sub(base).toConst()
  const corner = base.sub(0.5)
  const nearWeight = vec2(3).sub(fraction.mul(2)).toConst()
  const farWeight = fraction.mul(2).add(1).toConst()
  const near = corner.add(vec2(2).sub(fraction).div(nearWeight).sub(1)).div(texels).toConst()
  const far = corner.add(fraction.div(farWeight).add(1)).div(texels).toConst()
  const read = (horizontal: Node<'float'>, vertical: Node<'float'>): Node<'float'> =>
    texture(map, vec2(horizontal, vertical)).depth(int(layer)).compare(depth) as unknown as Node<'float'>

  return read(near.x, near.y)
    .mul(nearWeight.x.mul(nearWeight.y))
    .add(read(far.x, near.y).mul(farWeight.x.mul(nearWeight.y)))
    .add(read(near.x, far.y).mul(nearWeight.x.mul(farWeight.y)))
    .add(read(far.x, far.y).mul(farWeight.x.mul(farWeight.y)))
    .div(16) as unknown as Node<'float'>
}
