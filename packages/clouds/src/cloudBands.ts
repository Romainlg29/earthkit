import { Vector3, Vector4 } from 'three'
import { abs, asin, clamp, dot, float, If, Loop, max, mix, normalize, saturate, smoothstep, uniform, uniformArray, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { EARTH_RADIUS_KILOMETERS } from './cloudNodes.js'

/** The most bands a layer draws: past them, the first ones made. */
export const MOST_CLOUD_BANDS = 4
/** Even where the cover is 0 the noise's peaks make a few clouds: where a band clears the sky it takes this much less, from this small a cover down. */
const CLEAR_MARGIN = 0.5
const NEARLY_CLEAR_COVERAGE = 0.1
/** The vectors of one band in `values`: see `pack`. */
const VALUES_PER_BAND = 4
/** The narrowest an edge fades over, kilometres. */
const SHARPEST_EDGE_KILOMETERS = 0.1
/** A layer whose settings leave the sky clear is still drawn, for its bands: at the least cover it draws whole. */
const LEAST_DRAWN_COVERAGE = 0.02
/** A quarter of the way around: past it, the ground is on the far side of the globe from a band. */
const QUARTER_KILOMETERS = (EARTH_RADIUS_KILOMETERS * Math.PI) / 2
/** Fades every band out over the last 6 degrees before the far side: off its axes neither of its ends is near there. */
const FAR_SIDE_FADE = 10
const NORTH_POLE = new Vector3(0, 0, 1)

const scratchUp = new Vector3()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()
const scratchAhead = new Vector3()
const scratchPacked = new Vector4()

/** What a `CloudBand` is shaped by. */
export interface CloudBandShape {
  /** The way ahead, square to the line, degrees clockwise from north. Default: 90, east. */
  headingDegrees: number
  /** Where it starts, metres ahead of the line, negative behind it. Default: 0. */
  startMeters: number
  /** Where it ends, metres ahead of the line; Infinity for all the way. Default: 200 000. */
  endMeters: number
  /** How far before its start it fades in. Default: 50 000. */
  startFadeMeters: number
  /** How far past its end it fades out. Default: 50 000. */
  endFadeMeters: number
  /** How far it runs along the line on either side of `position`, fading over the last fifth. Default: Infinity, a quarter of the way around the globe. */
  halfLengthMeters: number
  /** The share of the sky covered in it, 0 (clear) to 1 (overcast), in place of the layer's own. Default: 1. */
  coverage: number
  /** How much of it is there, 0 to 1: bring it in and out with this. Default: 1. */
  strength: number
}

/** The shape of a `CloudBand` as it is made. @internal */
export const CLOUD_BAND_DEFAULTS: Readonly<CloudBandShape> = {
  headingDegrees: 90,
  startMeters: 0,
  endMeters: 200_000,
  startFadeMeters: 50_000,
  endFadeMeters: 50_000,
  halfLengthMeters: Infinity,
  coverage: 1,
  strength: 1,
}

/**
 * A strip of the globe where a cloud layer has a cover of its own, along a line: the cloud of a front, or the clearing
 * behind one. Make it with `clouds.createBand()` and set its fields whenever they change, then ask for a frame.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 *
 * declare const clouds: Clouds
 *
 * const band = clouds.createBand()
 *
 * band.position.set(4_200_000, 170_000, 4_780_000)
 * band.headingDegrees = 90 // the line runs north and south, and the band lies east of it
 * band.endMeters = 300_000
 * band.coverage = 0.9
 */
export class CloudBand implements CloudBandShape {
  /** A point of the line it lies along, in the globe's world axes (Earth-centred, metres), at any height. It is not drawn until set. */
  readonly position = new Vector3()
  headingDegrees: number = CLOUD_BAND_DEFAULTS.headingDegrees
  startMeters: number = CLOUD_BAND_DEFAULTS.startMeters
  endMeters: number = CLOUD_BAND_DEFAULTS.endMeters
  startFadeMeters: number = CLOUD_BAND_DEFAULTS.startFadeMeters
  endFadeMeters: number = CLOUD_BAND_DEFAULTS.endFadeMeters
  halfLengthMeters: number = CLOUD_BAND_DEFAULTS.halfLengthMeters
  coverage: number = CLOUD_BAND_DEFAULTS.coverage
  strength: number = CLOUD_BAND_DEFAULTS.strength
  protected readonly onDispose: (band: CloudBand) => void

  /** @internal */
  constructor(onDispose: (band: CloudBand) => void) {
    this.onDispose = onDispose
  }

  /** Gives the layer its own cover back. */
  dispose(): void {
    this.onDispose(this)
  }
}

/**
 * The bands of one cloud layer, and the uniforms its shaders read them from.
 *
 * @internal
 */
export class CloudBands {
  protected readonly bands = new Set<CloudBand>()
  protected hasWarned = false
  /**
   * Each band drawn, in kilometres: the way ahead and where it starts; the way along and where it ends; the up at its
   * position and half its length; its cover, its strength and one over its fades.
   */
  protected readonly values = Array.from({ length: MOST_CLOUD_BANDS * VALUES_PER_BAND }, () => new Vector4())
  protected readonly nodes = uniformArray(this.values, 'vec4')
  protected readonly count = uniform(0, 'int')
  /** 1 for a layer with no cover of its own, drawn for its bands alone: it stays clear around them. */
  protected readonly isBare = uniform(0)
  /** How far what is drawn has changed since the layer was made, kilometres: it only grows. */
  changes = 0

  create(): CloudBand {
    const band = new CloudBand(disposed => this.bands.delete(disposed))

    this.bands.add(band)

    return band
  }

  /** Takes in the bands as they are now; whether anything drawn changed. @hot */
  update(): boolean {
    const before = this.changes
    let count = 0

    for (const band of this.bands) {
      if (!isShown(band)) continue

      if (count < MOST_CLOUD_BANDS) this.pack(band, count++ * VALUES_PER_BAND)
      else this.warnOfMore()
    }

    if (count !== this.count.value) this.changes++

    this.count.value = count

    return this.changes !== before
  }

  /** Sets the shaders up for the layer's `coverage`, and returns the one to draw it with: when a band has cloud, enough to be drawn. @hot */
  drawnCoverage(coverage: number): number {
    this.isBare.value = 1 - Math.min(coverage / LEAST_DRAWN_COVERAGE, 1)
    for (let index = 0; index < this.count.value; index++) {
      if (this.values[index * VALUES_PER_BAND + 3]!.x > 0) return Math.max(coverage, LEAST_DRAWN_COVERAGE)
    }

    return coverage
  }

  /** The cover at a point, metres, where the layer's own is `coverage`. @hot */
  coverAt(point: Vector3, coverage: number): number {
    let cover = coverage
    const length = point.length()

    for (let index = 0; index < this.count.value; index++) {
      const first = index * VALUES_PER_BAND
      const ahead = this.values[first]!
      const along = this.values[first + 1]!
      const up = this.values[first + 2]!
      const edges = this.values[first + 3]!

      const near = eased(((point.x * up.x + point.y * up.y + point.z * up.z) / length) * FAR_SIDE_FADE)

      if (near === 0) continue

      const distance = EARTH_RADIUS_KILOMETERS * Math.asin(Math.min(Math.max((point.x * ahead.x + point.y * ahead.y + point.z * ahead.z) / length, -1), 1))
      const aside = EARTH_RADIUS_KILOMETERS * Math.asin(Math.min(Math.max((point.x * along.x + point.y * along.y + point.z * along.z) / length, -1), 1))
      const entered = eased((distance - ahead.w) * edges.z + 1)
      const left = eased((distance - along.w) * edges.w)
      const within = eased((1 - Math.abs(aside) / up.w) * 5)

      cover += (edges.x - cover) * entered * (1 - left) * within * near * edges.y
    }

    return cover
  }

  /** `coverage`, the layer's own at a point (kilometres), or the bands' where one lies. */
  over(point: Node<'vec3'>, coverage: Node<'float'>): Node<'float'> {
    const cover = float(coverage).toVar()

    If(this.count.greaterThan(0), () => {
      // Where a band has its say, 0 is to mean no cloud; elsewhere the layer keeps its own few.
      const cleared = float(this.isBare).toVar()
      const direction = normalize(point).toConst()
      const vector = (index: Node<'int'>, offset: number): Node<'vec4'> =>
        vec4(this.nodes.element(index.mul(VALUES_PER_BAND).add(offset)) as unknown as Node<'vec4'>).toConst() as unknown as Node<'vec4'>

      Loop(this.count, ({ i }) => {
        const index = i as unknown as Node<'int'>
        const up = vector(index, 2)
        const near = easedNode(dot(direction, up.xyz).mul(FAR_SIDE_FADE) as unknown as Node<'float'>).toConst()

        // The line runs on around the globe: only the half on its position's side.
        If(near.greaterThan(0), () => {
          const ahead = vector(index, 0)
          const along = vector(index, 1)
          const edges = vector(index, 3)
          const distance = kilometersAlong(direction, ahead.xyz as unknown as Node<'vec3'>)
          const aside = kilometersAlong(direction, along.xyz as unknown as Node<'vec3'>)
          const entered = easedNode(distance.sub(ahead.w).mul(edges.z).add(1) as unknown as Node<'float'>)
          const left = easedNode(distance.sub(along.w).mul(edges.w) as unknown as Node<'float'>)
          const within = easedNode(float(1).sub(abs(aside).div(up.w)).mul(5) as unknown as Node<'float'>)

          const weight = entered.mul(float(1).sub(left)).mul(within).mul(near).mul(edges.y).toConst()

          cover.assign(mix(cover, edges.x, weight))
          cleared.assign(max(cleared, weight))
        })
      })
      cover.subAssign(
        saturate(float(1).sub(cover.div(NEARLY_CLEAR_COVERAGE)))
          .mul(cleared)
          .mul(CLEAR_MARGIN),
      )
    })

    return cover as unknown as Node<'float'>
  }

  protected warnOfMore(): void {
    if (this.hasWarned) return

    this.hasWarned = true
    console.warn(`Clouds: a layer draws ${MOST_CLOUD_BANDS} cloud bands and has more: dispose of some, or put them in another layer (a cold front takes 2).`)
  }

  /** Writes a band's vectors from `first` on. @hot */
  protected pack(band: CloudBand, first: number): void {
    const heading = (band.headingDegrees * Math.PI) / 180

    scratchUp.copy(band.position).normalize()
    scratchEast.crossVectors(NORTH_POLE, scratchUp)
    // At a pole, any east will do.
    if (scratchEast.lengthSq() < 1e-12) scratchEast.set(0, 1, 0)

    scratchEast.normalize()
    scratchNorth.crossVectors(scratchUp, scratchEast)
    const east = Math.sin(heading)
    const north = Math.cos(heading)
    // Faded out before the far side of the globe, where a band is cut off.
    const start = Math.min(
      Math.max(band.startMeters / 1000, fadeOf(band.startFadeMeters) - QUARTER_KILOMETERS),
      QUARTER_KILOMETERS + fadeOf(band.startFadeMeters),
    )
    const end = Math.max(Math.min(band.endMeters / 1000, QUARTER_KILOMETERS - fadeOf(band.endFadeMeters)), start)

    scratchAhead.copy(scratchEast).multiplyScalar(east).addScaledVector(scratchNorth, north)
    this.write(first, scratchPacked.set(scratchAhead.x, scratchAhead.y, scratchAhead.z, start))
    scratchAhead.copy(scratchEast).multiplyScalar(north).addScaledVector(scratchNorth, -east)
    this.write(first + 1, scratchPacked.set(scratchAhead.x, scratchAhead.y, scratchAhead.z, end))
    this.write(first + 2, scratchPacked.set(scratchUp.x, scratchUp.y, scratchUp.z, Math.min(Math.max(band.halfLengthMeters / 1000, 1e-3), QUARTER_KILOMETERS)))
    this.write(
      first + 3,
      scratchPacked.set(clampShare(band.coverage), clampShare(band.strength), 1 / fadeOf(band.startFadeMeters), 1 / fadeOf(band.endFadeMeters)),
    )
  }

  /** Writes one vector, adding to `changes` about how far it moved, kilometres. @hot */
  protected write(index: number, { x, y, z, w }: Vector4): void {
    const value = this.values[index]!
    // Unit vectors turn by a share of the Earth's radius; the last vector's shares are worth a few kilometres.
    const isShares = index % VALUES_PER_BAND === 3
    const first = Math.abs(value.x - x) + Math.abs(value.y - y)

    // One over a fade is small: it counts by how far the fade itself changed.
    if (isShares) this.changes += first * 10 + fadeChange(value.z, z) + fadeChange(value.w, w)
    else this.changes += (first + Math.abs(value.z - z)) * EARTH_RADIUS_KILOMETERS + Math.abs(value.w - w)

    value.set(x, y, z, w)
  }
}

/** Whether it is placed, holds no field that is not a number, and covers anything. @hot */
const isShown = (band: CloudBand): boolean =>
  band.strength > 0 &&
  band.halfLengthMeters > 0 &&
  band.position.lengthSq() > 0 &&
  Number.isFinite(band.position.x + band.position.y + band.position.z + band.headingDegrees + band.coverage) &&
  !Number.isNaN(band.startMeters) &&
  !Number.isNaN(band.endMeters) &&
  !Number.isNaN(band.startFadeMeters + band.endFadeMeters)

/** From one over a fade to another, kilometres; from none, before the band was first drawn, any will do. @hot */
const fadeChange = (before: number, after: number): number => (before === after ? 0 : before === 0 ? 1 : Math.abs(1 / before - 1 / after))

/** @hot */
const clampShare = (value: number): number => Math.min(Math.max(value, 0), 1)

/** A fade in kilometres, neither a step nor longer than half a quarter of the globe. @hot */
const fadeOf = (meters: number): number => Math.min(Math.max(meters / 1000, SHARPEST_EDGE_KILOMETERS), QUARTER_KILOMETERS / 2)

/** @hot */
const eased = (value: number): number => {
  const share = clampShare(value)

  return share * share * (3 - 2 * share)
}

const easedNode = (value: Node<'float'>): Node<'float'> => smoothstep(0, 1, value) as unknown as Node<'float'>

/** How far a direction from the Earth's centre lies along a unit vector square to the band's up, kilometres on the ground. */
const kilometersAlong = (direction: Node<'vec3'>, along: Node<'vec3'>): Node<'float'> =>
  asin(clamp(dot(direction, along), -1, 1))
    .mul(EARTH_RADIUS_KILOMETERS)
    .toConst() as unknown as Node<'float'>
