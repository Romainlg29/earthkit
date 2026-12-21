import { compileInBackground } from '@earthkit/globe/rendering'
import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three'
import { abs, attribute, cross, Discard, float, Fn, If, length, max, min, mix, normalize, select, toneMappingExposure, uniform, varying, vec3 } from 'three/tsl'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'

import { type LightningChannel } from '../lightningChannel.js'

/** The bolt's colour: a little blue-violet against daylight. */
const BOLT_COLOR = [0.8, 0.85, 1] as const
/** How bright the channel burns where it covers its pixels, in exposed units: past white, so the bloom glows around it. */
const CORE_BRIGHTNESS = 8
/** How bright it still burns where it covers a share of its pixels only: a far bolt stays a bright line. */
const FAR_BRIGHTNESS = 1.5
/** The fewest pixels the ribbon spans either side of the channel, so a far bolt still draws a line. */
const SMALLEST_HALF_WIDTH_PIXELS = 0.75
const SEGMENT_CAPACITY = 352

/**
 * The bolt a `Lightning` effect draws while a flash strikes the ground: camera-facing ribbons along a
 * `buildLightningChannel` channel, in the strike's east-north-up frame (its anchor's), opaque and far brighter than white,
 * hidden by the terrain and the clouds in front. Internal to `Lightning`.
 *
 * @internal
 */
export class LightningBolt {
  readonly mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  /** How bright the flash is now, 0 to 1, times the effect's intensity. */
  readonly brightness = uniform(0)
  /** The camera in the strike's frame, metres. */
  readonly cameraPosition = uniform(new Vector3())
  /** A pixel's angle at the screen's middle, radians. */
  readonly pixelAngle = uniform(0.001)
  protected readonly starts = new Float32Array(SEGMENT_CAPACITY * 4 * 3)
  protected readonly ends = new Float32Array(SEGMENT_CAPACITY * 4 * 3)
  protected readonly corners = new Float32Array(SEGMENT_CAPACITY * 4 * 2)
  protected readonly widths = new Float32Array(SEGMENT_CAPACITY * 4 * 2)

  constructor() {
    const geometry = new BufferGeometry()
    const indices = new Uint16Array(SEGMENT_CAPACITY * 6)

    for (let segment = 0; segment < SEGMENT_CAPACITY; segment++) {
      const first = segment * 4

      indices.set([first, first + 1, first + 2, first + 2, first + 1, first + 3], segment * 6)

      for (let corner = 0; corner < 4; corner++) {
        // x: along the segment (0 at its start, 1 at its end); y: across (-1 or 1).
        this.corners[(first + corner) * 2] = corner >> 1
        this.corners[(first + corner) * 2 + 1] = (corner & 1) * 2 - 1
      }
    }

    geometry.setIndex(new BufferAttribute(indices, 1))
    geometry.setAttribute('position', new BufferAttribute(this.starts, 3))
    geometry.setAttribute('boltEnd', new BufferAttribute(this.ends, 3))
    geometry.setAttribute('boltCorner', new BufferAttribute(this.corners, 2))
    geometry.setAttribute('boltLook', new BufferAttribute(this.widths, 2))
    geometry.setDrawRange(0, 0)
    this.mesh = new Mesh(geometry, this.createMaterial())
    this.mesh.name = 'LightningBolt'
    // Its vertices move in the shader and the channel changes with every bolt: no bounds to keep, nothing to pick.
    this.mesh.frustumCulled = false
    this.mesh.raycast = () => {}
    // Compiled in the background from the frame it is added, drawn with no segment until the first bolt.
    compileInBackground(this.mesh.material)
  }

  /** Draws `channel` from now on. */
  setChannel(channel: LightningChannel): void {
    const { positions, widthsMeters, strengths, segmentCount } = channel

    for (let segment = 0; segment < segmentCount; segment++) {
      for (let corner = 0; corner < 4; corner++) {
        const vertex = segment * 4 + corner

        this.starts.set(positions.subarray(segment * 6, segment * 6 + 3), vertex * 3)
        this.ends.set(positions.subarray(segment * 6 + 3, segment * 6 + 6), vertex * 3)
        this.widths[vertex * 2] = widthsMeters[segment]!
        this.widths[vertex * 2 + 1] = strengths[segment]!
      }
    }

    const geometry = this.mesh.geometry

    for (const name of ['position', 'boltEnd', 'boltLook'] as const) geometry.getAttribute(name).needsUpdate = true

    geometry.setDrawRange(0, segmentCount * 6)
  }

  /** Draws nothing until the next `setChannel`. */
  clear(): void {
    this.mesh.geometry.setDrawRange(0, 0)
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }

  protected createMaterial(): MeshBasicNodeMaterial {
    // Opaque and in the depth buffer, so the air hazes it at its distance and the clouds in front hide its top; the
    // bloom of the screen effects draws its glow.
    const material = new MeshBasicNodeMaterial()
    const start = attribute('position', 'vec3') as unknown as Node<'vec3'>
    const end = attribute('boltEnd', 'vec3') as unknown as Node<'vec3'>
    const corner = attribute('boltCorner', 'vec2') as unknown as Node<'vec2'>
    const look = attribute('boltLook', 'vec2') as unknown as Node<'vec2'>
    const point = mix(start, end, corner.x).toConst()
    const along = end.sub(start)
    const toCamera = this.cameraPosition.sub(point)
    // Across the segment as the camera sees it; a segment pointing at the camera takes any side.
    const side = cross(along, toCamera)
    const across = select(length(side).greaterThan(1e-6), normalize(side), vec3(1, 0, 0))
    // Never thinner than a few pixels, so a far bolt still draws a line, dimmer as its channel is then under a pixel.
    const pixelMeters = length(toCamera).mul(this.pixelAngle)
    const halfWidth = max(look.x.mul(0.5), pixelMeters.mul(SMALLEST_HALF_WIDTH_PIXELS)).toConst()

    material.positionNode = point.add(across.mul(corner.y.mul(halfWidth)))

    const coverage = varying(min(look.x.mul(0.5).div(halfWidth), 1))
    const offset = abs(varying(corner.y))
    // Brightest along the middle, falling to a third at the edge, so a thick channel near by is not a flat band.
    const profile = float(1).sub(offset.mul(offset).mul(2 / 3))
    const light = profile.mul(coverage.mul(CORE_BRIGHTNESS).add(FAR_BRIGHTNESS)).mul(varying(look.y)).mul(this.brightness)

    // Drawn only while it strikes: elsewhere the fragments are dropped and the bolt costs its vertices alone.
    material.colorNode = Fn(() => {
      If(this.brightness.lessThanEqual(0), () => Discard())

      // In exposed units, as the flash's, so the bolt reads the same by day and by night.
      return vec3(...BOLT_COLOR).mul(light.div(toneMappingExposure as unknown as Node<'float'>))
    })()
    material.name = 'LightningBolt'

    return material
  }
}
