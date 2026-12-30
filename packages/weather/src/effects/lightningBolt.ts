import { compileInBackground } from '@earthkit/globe/rendering'
import { BufferAttribute, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, Vector3 } from 'three'
import { abs, attribute, cross, float, length, max, min, mix, normalize, screenSize, select, toneMappingExposure, uniform, varying, vec3 } from 'three/tsl'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'

import { LIGHTNING_CHANNEL_SEGMENT_CAPACITY, type LightningChannel } from '../lightningChannel.js'

/** The bolt's colour: a little blue-violet against daylight. */
const BOLT_COLOR = [0.8, 0.85, 1] as const
/** How much brighter, in exposed units, the channel burns where it covers its pixels: past white, so the bloom glows around it. */
const CORE_BRIGHTNESS = 8
/** How bright it burns at the least, where it covers a share of its pixels only: a far bolt stays a bright line. */
const FAR_BRIGHTNESS = 1.5
/** The fewest pixels the ribbon spans either side of the channel, so a far bolt still draws a line. */
const SMALLEST_HALF_WIDTH_PIXELS = 0.75
/** A segment's numbers: its start and end (x, y, z), width (metres) and strength. */
const SEGMENT_STRIDE = 8

/**
 * The bolt a `Lightning` effect draws while a flash strikes the ground: camera-facing ribbons along a
 * `buildLightningChannel` channel, in the strike's east-north-up frame (its anchor's), opaque and far brighter than white,
 * hidden by the terrain and the clouds in front. One quad, instanced per segment. Internal to `Lightning`.
 *
 * @internal
 */
export class LightningBolt {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  /** How bright the flash is now, 0 to 1, times the effect's intensity. */
  readonly brightness = uniform(0)
  /** The camera in the strike's frame, metres. */
  readonly cameraPosition = uniform(new Vector3())
  /** The view's height as an angle at its middle (2 over the projection's vertical scale): a pixel's angle times the target's height. */
  readonly viewHeightAngle = uniform(1)
  protected readonly segments = new InstancedInterleavedBuffer(new Float32Array(LIGHTNING_CHANNEL_SEGMENT_CAPACITY * SEGMENT_STRIDE), SEGMENT_STRIDE)
  protected segmentCount = 0

  constructor() {
    const geometry = new InstancedBufferGeometry()

    // The quad's corners: x along the segment (0 at its start, 1 at its end), y across (-1 or 1).
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3))
    geometry.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1))
    geometry.setAttribute('boltStart', new InterleavedBufferAttribute(this.segments, 3, 0))
    geometry.setAttribute('boltEnd', new InterleavedBufferAttribute(this.segments, 3, 3))
    geometry.setAttribute('boltLook', new InterleavedBufferAttribute(this.segments, 2, 6))
    geometry.instanceCount = 0
    this.mesh = new Mesh(geometry, this.createMaterial())
    this.mesh.name = 'LightningBolt'
    // Its vertices move in the shader and the channel changes with every bolt: no bounds to keep, nothing to pick.
    this.mesh.frustumCulled = false
    this.mesh.raycast = () => {}
    // Compiled in the background from the frame it is added; with no instance it draws nothing until a bolt shows.
    compileInBackground(this.mesh.material)
  }

  /** Draws `channel` from now on, while `show` is given a brightness over 0. */
  setChannel(channel: LightningChannel): void {
    const { positions, widthsMeters, strengths, segmentCount } = channel
    const values = this.segments.array as Float32Array

    for (let segment = 0; segment < segmentCount; segment++) {
      const offset = segment * SEGMENT_STRIDE

      for (let value = 0; value < 6; value++) values[offset + value] = positions[segment * 6 + value]!

      values[offset + 6] = widthsMeters[segment]!
      values[offset + 7] = strengths[segment]!
    }

    this.segments.clearUpdateRanges()
    this.segments.addUpdateRange(0, segmentCount * SEGMENT_STRIDE)
    this.segments.needsUpdate = true
    this.segmentCount = segmentCount
  }

  /** Draws the channel this bright (0 to 1, times the effect's intensity); at 0 it draws nothing. */
  show(brightness: number): void {
    this.brightness.value = brightness
    this.mesh.geometry.instanceCount = brightness > 0 ? this.segmentCount : 0
  }

  /** Draws nothing until the next `setChannel`. */
  clear(): void {
    this.segmentCount = 0
    this.mesh.geometry.instanceCount = 0
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }

  protected createMaterial(): MeshBasicNodeMaterial {
    // Opaque and in the depth buffer, so the air hazes it at its distance and the clouds in front hide its top; the
    // bloom of the screen effects draws its glow.
    const material = new MeshBasicNodeMaterial()
    const corner = attribute('position', 'vec3') as unknown as Node<'vec3'>
    const start = attribute('boltStart', 'vec3') as unknown as Node<'vec3'>
    const end = attribute('boltEnd', 'vec3') as unknown as Node<'vec3'>
    const look = attribute('boltLook', 'vec2') as unknown as Node<'vec2'>
    const point = mix(start, end, corner.x).toConst()
    const along = end.sub(start)
    const toCamera = this.cameraPosition.sub(point)
    // Across the segment as the camera sees it; a segment pointing at the camera takes any side.
    const side = cross(along, toCamera)
    const across = select(length(side).greaterThan(1e-6), normalize(side), vec3(1, 0, 0))
    // Never thinner than a pixel and a half, so a far bolt still draws a line, dimmer as its channel is then under a pixel. A
    // pixel of the target drawn into (`screenSize`): the render scale makes it larger than the canvas's.
    const pixelMeters = length(toCamera).mul(this.viewHeightAngle).div(max(screenSize.y, 1))
    const halfWidth = max(look.x.mul(0.5), pixelMeters.mul(SMALLEST_HALF_WIDTH_PIXELS)).toConst()

    material.positionNode = point.add(across.mul(corner.y.mul(halfWidth)))

    const coverage = varying(min(look.x.mul(0.5).div(halfWidth), 1))
    const offset = abs(varying(corner.y))
    // Brightest along the middle, falling to a third at the edge, so a thick channel near by is not a flat band.
    const profile = float(1).sub(offset.mul(offset).mul(2 / 3))
    const light = profile.mul(coverage.mul(CORE_BRIGHTNESS).add(FAR_BRIGHTNESS)).mul(varying(look.y)).mul(this.brightness)

    // In exposed units, as the flash's, so the bolt reads the same by day and by night.
    material.colorNode = vec3(...BOLT_COLOR).mul(light.div(toneMappingExposure as unknown as Node<'float'>))
    material.name = 'LightningBolt'

    return material
  }
}
