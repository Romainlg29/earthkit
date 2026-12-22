import type { GroundPlane } from '@earthkit/globe/nodes'
import type { GeodeticRadians } from '@earthkit/globe/geodesy'
import { DataArrayTexture, LinearFilter, RedFormat, UnsignedByteType, Vector4 } from 'three'
import { float, int, max, select, step, texture, uniform, vec2 } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import type { ScatterDensitySampler } from '../scatterTypes.js'

/** Texels along a coverage map's side. */
const COVERAGE_SIZE = 256
/** A map is read again once the camera has come this share of its half side from its centre. */
const RECENTRE_SHARE = 0.4
/** How long after a reading that failed (a style still loading) it is tried again, milliseconds. */
const RETRY_MILLISECONDS = 3000

/** One square map of the weights, centred near the camera. */
class CoverageLevel {
  /** Its layer of the maps' texture. */
  readonly data: Uint8Array
  /** Its centre on the plane (x, y) and its half sides (z, w), metres. A half side of 0: nothing read yet. */
  readonly rectangle: UniformNode<'vec4', Vector4> = uniform(new Vector4())
  /** What it covers, radians: its centre and half sides. */
  centreLongitude = 0
  centreLatitude = 0
  halfLongitude = 0
  halfLatitude = 0
  /** The reading under way, or null. */
  reading: object | null = null
  retryAt = 0
  /** Whether it was read and no grass grows anywhere on it. */
  bare = false

  constructor(
    readonly halfSizeMeters: number,
    protected readonly map: DataArrayTexture,
    protected readonly layer: number,
  ) {
    const length = COVERAGE_SIZE * COVERAGE_SIZE

    this.data = (map.image.data as Uint8Array).subarray(layer * length, (layer + 1) * length)
  }

  /** Fills the map with weights, 0 to 1. */
  write(weights: ArrayLike<number>): void {
    let highest = 0

    for (let index = 0; index < this.data.length; index++) {
      const weight = Math.round(Math.min(Math.max(weights[index] ?? 0, 0), 1) * 255)

      this.data[index] = weight
      highest = Math.max(highest, weight)
    }

    this.bare = highest === 0
    this.map.addLayerUpdate(this.layer)
    this.map.needsUpdate = true
  }

  /** The weight at a point of the plane (x), and 1 inside the map (y). */
  sample(plane: Node<'vec2'>): Node<'vec2'> {
    const { rectangle } = this
    const local = plane.sub(rectangle.xy).div(max(rectangle.zw, vec2(1e-3)))
    const inside = step(max(local.x.abs(), local.y.abs()), float(0.995)).mul(step(1e-3, rectangle.z))

    return vec2(texture(this.map, local.mul(0.5).add(0.5)).depth(int(this.layer)).level(float(0)).x, inside) as unknown as Node<'vec2'>
  }
}

const createCoverageTexture = (): DataArrayTexture => {
  const map = new DataArrayTexture(new Uint8Array(COVERAGE_SIZE * COVERAGE_SIZE * 2), COVERAGE_SIZE, COVERAGE_SIZE, 2)

  map.name = 'GrassCoverage'
  map.format = RedFormat
  map.type = UnsignedByteType
  map.minFilter = LinearFilter
  map.magFilter = LinearFilter
  map.unpackAlignment = 1
  map.needsUpdate = true

  return map
}

/** Where the camera stands, for `GrassCoverage.update`. */
export interface CoverageFrame {
  plane: GroundPlane
  position: Readonly<GeodeticRadians>
}

/**
 * Internal: where a density sampler (a density map, map features) lets the grass grow, as two maps around the camera: a
 * sharp one under the blades and a wide one under the distant meadow, read by the ground's shaders on the plane.
 * @internal
 */
export class GrassCoverage {
  /** 1 while a sampler decides where grass grows, 0 for everywhere. */
  protected readonly enabled: UniformNode<'float', number> = uniform(0)
  /** Both maps, a layer each: one texture, of the few a terrain shader may read. */
  protected readonly map = createCoverageTexture()
  protected readonly near = new CoverageLevel(300, this.map, 0)
  protected readonly far = new CoverageLevel(6000, this.map, 1)
  protected sampler: ScatterDensitySampler | null = null
  protected laidVersion = -1
  /** Counts the maps that came in: what was drawn from them is drawn again. */
  version = 0
  /** Called when a map has come in: the host draws a frame. */
  onChange: (() => void) | null = null

  /** Grows grass by a sampler's weights, or everywhere with null. */
  setSampler(sampler: ScatterDensitySampler | null): void {
    if (sampler === this.sampler) return

    this.sampler = sampler
    this.enabled.value = sampler === null ? 0 : 1
    for (const level of [this.near, this.far]) {
      level.reading = null
      level.retryAt = 0
      level.halfLongitude = 0
      level.bare = false
      level.rectangle.value.set(0, 0, 0, 0)
    }

    this.version++
  }

  /** Whether the sampler lets no grass grow anywhere around: nothing to draw, nor to keep moving. */
  get bare(): boolean {
    return this.near.bare && this.far.bare
  }

  /** True while a map is being read. */
  get reading(): boolean {
    return this.near.reading !== null || this.far.reading !== null
  }

  /** Reads the maps the camera has left, and lays them on the plane. @hot */
  update(frame: CoverageFrame): void {
    if (this.sampler === null) return

    this.updateLevel(this.near, frame)
    this.updateLevel(this.far, frame)
    if (this.laidVersion === frame.plane.version) return

    this.laidVersion = frame.plane.version
    this.layLevel(this.near, frame.plane)
    this.layLevel(this.far, frame.plane)
  }

  /** The weight at a point of the plane, 0 to 1, in any shader stage. */
  weight(plane: Node<'vec2'>): Node<'float'> {
    const near = this.near.sample(plane)
    const far = this.far.sample(plane)
    const mapped = select(near.y.greaterThan(0.5), near.x, far.x.mul(far.y))

    return select(this.enabled.greaterThan(0.5), mapped, float(1)) as unknown as Node<'float'>
  }

  dispose(): void {
    // The sampler stays: a grass installed again (StrictMode) reads on with it.
    this.near.reading = null
    this.far.reading = null
    this.map.dispose()
    // Installed again, one map read anew must not be the only one uploaded.
    this.map.addLayerUpdate(0)
    this.map.addLayerUpdate(1)
  }

  /** @hot */
  protected updateLevel(level: CoverageLevel, frame: CoverageFrame): void {
    if (level.reading !== null || performance.now() < level.retryAt) return

    const { longitude, latitude } = frame.position
    const across = Math.abs(longitude - level.centreLongitude)
    const along = Math.abs(latitude - level.centreLatitude)

    if (level.halfLongitude > 0 && across < level.halfLongitude * RECENTRE_SHARE && along < level.halfLatitude * RECENTRE_SHARE) return

    void this.read(level, frame)
  }

  /** Reads a map centred on the camera, and lays it once it has come in, unless the sampler changed meanwhile. */
  protected async read(level: CoverageLevel, { plane, position }: CoverageFrame): Promise<void> {
    const sampler = this.sampler!
    const reading = {}
    const { longitude, latitude } = position
    const corner = plane.fromGeographic(plane.longitudeRadians + 1e-5, plane.latitudeRadians + 1e-5, { x: 0, y: 0 })
    const halfLongitude = (level.halfSizeMeters * 1e-5) / corner.x
    const halfLatitude = (level.halfSizeMeters * 1e-5) / corner.y

    level.reading = reading
    try {
      const sample = await sampler.sample(
        [longitude - halfLongitude, latitude - halfLatitude, longitude + halfLongitude, latitude + halfLatitude],
        COVERAGE_SIZE,
      )

      if (level.reading !== reading) return

      const weights = sample instanceof Float32Array ? sample : sample.weights

      level.write(weights)
      Object.assign(level, { centreLongitude: longitude, centreLatitude: latitude, halfLongitude, halfLatitude })
      this.layLevel(level, plane)
      this.version++
    } catch (error) {
      if (level.reading !== reading) return

      // The scatter reads its density map again the same way: a style still loading, a tile that failed.
      if (level.retryAt === 0) console.warn(`Grass: reading where it grows failed, trying again: ${error instanceof Error ? error.message : String(error)}`)

      level.retryAt = performance.now() + RETRY_MILLISECONDS
      // An idle earth draws no frame to try again in.
      setTimeout(() => this.onChange?.(), RETRY_MILLISECONDS + 1)
    }

    level.reading = null
    this.onChange?.()
  }

  /** Lays a map on the plane, from its geographic centre. */
  protected layLevel(level: CoverageLevel, plane: GroundPlane): void {
    if (level.halfLongitude === 0) return

    const { centreLongitude, centreLatitude, halfLongitude, halfLatitude } = level
    const centre = plane.fromGeographic(centreLongitude, centreLatitude, { x: 0, y: 0 })
    const corner = plane.fromGeographic(centreLongitude + halfLongitude, centreLatitude + halfLatitude, { x: 0, y: 0 })

    level.rectangle.value.set(centre.x, centre.y, corner.x - centre.x, corner.y - centre.y)
  }
}
