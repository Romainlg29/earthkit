import { Vector3, type Camera, type Matrix4 } from 'three'

/** Most cascades the object shadows draw (the layers of their texture, and the reads in every lit shader). */
export const OBJECT_SHADOW_MAXIMUM_CASCADES = 3
/** How many times farther each cascade reaches than the one before. */
const CASCADE_RATIO = 5
/** A cascade starts at this share of where the one before ends, so the two overlap where one fades into the other. */
const CASCADE_OVERLAP = 0.85
/** How much wider than the view's slice a cascade is drawn: the camera then moves and turns a little without a new draw. */
const COVERAGE_MARGIN = 1.2
/** A cascade wider than this many times what the view needs is drawn again, narrower. */
const COVERAGE_MAXIMUM = 1.6
/** How many times the distance to the nearest caster the shadows reach past it, on top of the distance asked for. */
const REACH_PER_CASTER_DISTANCE = 3

/** The part of the view a cascade shades: a sphere around it, by its centre's depth in front of the camera. */
export interface CascadeSlice {
  centerDepthMeters: number
  radiusMeters: number
}

/** What every cascade's range follows from. */
export interface CascadeReach {
  /** How many cascades share the reach. */
  count: number
  /** Depth of the nearest caster. */
  startMeters: number
  /** `ObjectShadowOptions.distanceMeters`. */
  distanceMeters: number
}

/** The depths between which a cascade shades. */
export interface CascadeRange {
  nearMeters: number
  farMeters: number
}

/**
 * The depths a cascade shades. They start at the nearest caster, so a city seen from 2 km up and a plane 30 m from the
 * camera both get the finest cascade, and reach `distanceMeters` past it, farther from high up.
 *
 * @internal
 * @hot
 */
export const cascadeRange = (index: number, { count, startMeters, distanceMeters }: CascadeReach, target: CascadeRange): CascadeRange => {
  const reach = distanceMeters + startMeters * REACH_PER_CASTER_DISTANCE
  const near = index === 0 ? 0 : reach * CASCADE_RATIO ** (index - count) * CASCADE_OVERLAP

  target.nearMeters = startMeters + near
  target.farMeters = startMeters + reach * CASCADE_RATIO ** (index + 1 - count)

  return target
}

/**
 * The smallest sphere around the view between two depths, centred on the camera's axis: its size does not change as the
 * camera turns.
 *
 * @internal
 * @hot
 */
export const cascadeSlice = (projection: Matrix4, { nearMeters, farMeters }: CascadeRange, target: CascadeSlice): CascadeSlice => {
  const elements = projection.elements
  const halfWidth = 1 / elements[0]!
  const halfHeight = 1 / elements[5]!
  const spread = halfWidth * halfWidth + halfHeight * halfHeight
  const middle = (nearMeters + farMeters) / 2

  // An orthographic projection: the view is a box.
  if (elements[15] === 1) {
    target.centerDepthMeters = middle
    target.radiusMeters = Math.sqrt(spread + ((farMeters - nearMeters) / 2) ** 2)

    return target
  }

  const center = Math.min(middle * (1 + spread), farMeters)

  target.centerDepthMeters = center
  target.radiusMeters = Math.sqrt((farMeters - center) ** 2 + farMeters * farMeters * spread)

  return target
}

/** The cosine between the view's axis and its corners: a point in view at some distance is at least this deep. @internal @hot */
export const viewCornerCosine = (projection: Matrix4): number => {
  const elements = projection.elements

  return elements[15] === 1 ? 0 : 1 / Math.sqrt(1 + 1 / elements[0]! ** 2 + 1 / elements[5]! ** 2)
}

const forwardScratch = /*#__PURE__*/ new Vector3()
const referenceScratch = /*#__PURE__*/ new Vector3()

/** Where a cascade is drawn: a square across the sun's rays. World (ECEF) metres. */
export class CascadePlacement {
  /** Towards the sun, unit; zero until placed. */
  readonly light = new Vector3()
  readonly axisU = new Vector3()
  readonly axisV = new Vector3()
  centerU = 0
  centerV = 0
  /** Of the sphere it covers, along the sun's direction. */
  centerAlong = 0
  /** Half the square's side; 0 until placed. */
  extent = 0

  /** Whether the square still holds a sphere, without being much too wide for it. @hot */
  covers(center: Vector3, radius: number): boolean {
    const { axisU, axisV, extent } = this

    return (
      extent > 0 &&
      extent <= radius * COVERAGE_MARGIN * COVERAGE_MAXIMUM &&
      Math.abs(center.dot(axisU) - this.centerU) + radius <= extent &&
      Math.abs(center.dot(axisV) - this.centerV) + radius <= extent
    )
  }

  /**
   * Places the square around a sphere, across the sun. It keeps its size while that fits, and its centre lies on whole
   * texels, so shadow edges do not crawl as the camera moves.
   *
   * @hot
   */
  place(center: Vector3, radius: number, light: Vector3, mapSize: number): void {
    const { axisU, axisV } = this
    const keepsSize = this.extent >= radius * ((1 + COVERAGE_MARGIN) / 2) && this.extent <= radius * COVERAGE_MARGIN * COVERAGE_MAXIMUM

    this.light.copy(light)
    referenceScratch.set(0, 0, 1)
    if (Math.abs(light.z) > 0.9) referenceScratch.set(1, 0, 0)

    axisU.crossVectors(referenceScratch, light).normalize()
    axisV.crossVectors(light, axisU)
    if (!keepsSize) this.extent = radius * COVERAGE_MARGIN

    const texel = (2 * this.extent) / mapSize

    this.centerU = Math.round(center.dot(axisU) / texel) * texel
    this.centerV = Math.round(center.dot(axisV) / texel) * texel
    this.centerAlong = center.dot(light)
  }

  /** Whether a sphere's shadow can fall inside the square: beside it or entirely behind it, it cannot. @hot */
  reaches(center: Vector3, radius: number): boolean {
    return (
      Math.abs(center.dot(this.axisU) - this.centerU) < this.extent + radius &&
      Math.abs(center.dot(this.axisV) - this.centerV) < this.extent + radius &&
      center.dot(this.light) + radius > this.centerAlong - this.extent
    )
  }
}

/** The point at a depth on the camera's axis. @internal @hot */
export const pointOnViewAxis = (camera: Camera, depthMeters: number, target: Vector3): Vector3 => {
  forwardScratch.setFromMatrixColumn(camera.matrixWorld, 2)

  return target.setFromMatrixPosition(camera.matrixWorld).addScaledVector(forwardScratch, -depthMeters)
}
