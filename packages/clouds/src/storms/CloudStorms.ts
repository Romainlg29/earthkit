import { Vector3, Vector4 } from 'three'
import { uniform, uniformArray } from 'three/tsl'

import { ANVIL_REACH, FLANKING_TOWERS, MOST_BILLOW_KILOMETERS, SHOULDER, TOWERS_REACH } from './stormShapes.js'
import { EARTH_RADIUS_KILOMETERS } from '../cloudNodes.js'
import { WGS84_EQUATORIAL_RADIUS_METERS, WGS84_POLAR_RADIUS_METERS } from '../shell.js'
import { CloudStorm } from './CloudStorm.js'

/** The most storms a layer draws at once: past them, the nearest the camera. */
export const MOST_CLOUD_STORMS = 8

/** The vectors of one storm in `values`: see `pack`. */
export const VALUES_PER_STORM = 5

/** The squared distance of a storm drawn already counts this much: another must be a tenth nearer to take its place. */
const KEPT_DISTANCE_SHARE = 0.8

const EQUATORIAL_SCALE = 1 / WGS84_EQUATORIAL_RADIUS_METERS ** 2
const POLAR_SCALE = 1 / WGS84_POLAR_RADIUS_METERS ** 2

const scratchUp = new Vector3()
const scratchFoot = new Vector3()
const scratchDownwind = new Vector3()
const scratchCrosswind = new Vector3()
const scratchAcross = new Vector3()
const scratchPacked = new Vector4()

/**
 * The storms of one layer and the uniforms its shaders read them from.
 *
 * @internal
 */
export class CloudStorms {
  protected readonly storms = new Set<CloudStorm>()
  /** The storms drawn in the last frame: they keep their place against one hardly nearer. */
  protected readonly kept = new Set<CloudStorm>()
  protected readonly drawn: (CloudStorm | null)[] = Array.from({ length: MOST_CLOUD_STORMS }, () => null)
  /**
   * Each storm drawn, in kilometres: the up at its foot and the tower's radius; its foot, at the layer's base, and the
   * tower's height; the way downwind and the anvil's drift; the anvil's radius, top and thickness and the rain's drift;
   * its strength, its rain, where in the noise its billows are and its reach from the foot.
   */
  protected readonly values = Array.from({ length: MOST_CLOUD_STORMS * VALUES_PER_STORM }, () => new Vector4())
  readonly nodes = uniformArray(this.values, 'vec4')
  readonly count = uniform(0, 'int')
  /** How far what is drawn has changed since the clouds were made: it only grows. */
  changes = 0
  protected created = 0

  create(): CloudStorm {
    // Kilometres along the noise, which repeats over 11 and 5 km: storms made one after the other are read far apart in it.
    const storm = new CloudStorm((this.created++ % 64) * 37.2, disposed => this.storms.delete(disposed))

    this.storms.add(storm)

    return storm
  }

  /** Takes in the storms as they are now, over a base at `baseMeters`; whether anything drawn changed. @hot */
  update(baseMeters: number, camera: Vector3): boolean {
    const before = this.changes
    const count = this.choose(camera)

    if (count !== this.count.value) this.changes++

    this.count.value = count
    this.kept.clear()
    for (let index = 0; index < count; index++) {
      const storm = this.drawn[index]!

      this.kept.add(storm)
      this.pack(storm, index * VALUES_PER_STORM, baseMeters)
    }

    return this.changes !== before
  }

  /** The share of the sky the storms cover over a point, 0 to 1: from their middles out to their edges. @hot */
  coverAt(point: Vector3): number {
    let cover = 0

    for (let index = 0; index < this.count.value; index++) {
      const first = index * VALUES_PER_STORM
      const { x, y, z, w: radius } = this.values[first]!
      const foot = this.values[first + 1]!
      const downwind = this.values[first + 2]!
      const anvil = this.values[first + 3]!
      const state = this.values[first + 4]!

      scratchFoot.set(point.x / 1000 - foot.x, point.y / 1000 - foot.y, point.z / 1000 - foot.z)
      scratchFoot.addScaledVector(scratchUp.set(x, y, z), -scratchFoot.dot(scratchUp))
      const tower = towerCover(downwind, radius, state, anvil.w)

      scratchFoot.addScaledVector(scratchDownwind.set(downwind.x, downwind.y, downwind.z), -downwind.w)
      const rim = anvil.x > 0 ? scratchFoot.lengthSq() / (anvil.x * anvil.x) : 1
      const spread = (1 - rim * rim) * Math.min(anvil.z, 1)

      cover = Math.max(cover, Math.min(2 * tower, 1), spread)
    }

    return cover
  }

  /** The storms to draw into `drawn`: all of them, or the nearest. @hot */
  protected choose(camera: Vector3): number {
    let count = 0

    for (const storm of this.storms) {
      if (!isShown(storm)) continue

      const slot = count < MOST_CLOUD_STORMS ? count++ : this.farthest(camera, this.squaredDistance(storm, camera))

      if (slot >= 0) this.drawn[slot] = storm
    }

    for (let index = count; index < MOST_CLOUD_STORMS; index++) this.drawn[index] = null

    return count
  }

  /** The squared distance to a storm, less for one drawn already, so that storms equally far do not take turns. @hot */
  protected squaredDistance(storm: CloudStorm, camera: Vector3): number {
    return storm.position.distanceToSquared(camera) * (this.kept.has(storm) ? KEPT_DISTANCE_SHARE : 1)
  }

  /** The slot of the farthest storm drawn, if farther than `squaredMeters`; -1 otherwise. @hot */
  protected farthest(camera: Vector3, squaredMeters: number): number {
    let slot = -1
    let most = squaredMeters

    for (let index = 0; index < MOST_CLOUD_STORMS; index++) {
      const distance = this.squaredDistance(this.drawn[index]!, camera)

      if (distance > most) {
        most = distance
        slot = index
      }
    }

    return slot
  }

  /** Writes a storm's vectors from `first` on. @hot */
  protected pack(storm: CloudStorm, first: number, baseMeters: number): void {
    const { position } = storm
    const base = baseMeters / 1000
    const radius = Math.max(storm.radiusMeters, 1) / 1000
    const anvilRadius = Math.max(storm.anvilRadiusMeters, 0) / 1000
    const anvilDrift = storm.anvilDriftMeters / 1000
    const rainDrift = storm.rainDriftMeters / 1000
    // Down to the ellipsoid along the radius, then up its normal to the layer's base.
    const shrink = 1 / Math.sqrt((position.x * position.x + position.y * position.y) * EQUATORIAL_SCALE + position.z * position.z * POLAR_SCALE)

    scratchFoot.copy(position).multiplyScalar(shrink)
    scratchUp.set(scratchFoot.x * EQUATORIAL_SCALE, scratchFoot.y * EQUATORIAL_SCALE, scratchFoot.z * POLAR_SCALE).normalize()
    scratchFoot.multiplyScalar(1e-3).addScaledVector(scratchUp, base)
    this.aimDownwind(storm.windDirectionDegrees)
    const reach = Math.max(
      radius * TOWERS_REACH + MOST_BILLOW_KILOMETERS,
      radius * 2 + Math.abs(rainDrift) + MOST_BILLOW_KILOMETERS,
      anvilRadius * ANVIL_REACH + Math.abs(anvilDrift),
    )

    this.write(first, scratchPacked.set(scratchUp.x, scratchUp.y, scratchUp.z, radius))
    this.write(first + 1, scratchPacked.set(scratchFoot.x, scratchFoot.y, scratchFoot.z, Math.max(storm.topMeters / 1000 - base, 0.01)))
    this.write(first + 2, scratchPacked.set(scratchDownwind.x, scratchDownwind.y, scratchDownwind.z, anvilDrift))
    this.write(first + 3, scratchPacked.set(anvilRadius, storm.anvilTopMeters / 1000 - base, Math.max(storm.anvilThicknessMeters, 0) / 1000, rainDrift))
    this.write(
      first + 4,
      scratchPacked.set(clampShare(storm.strength), clampShare(storm.rain), storm.billowRiseMeters / 1000 + storm.seed, reach + reachMargin(reach)),
    )
  }

  /** Points `scratchDownwind` away from where the wind blows, level at `scratchUp`. @hot */
  protected aimDownwind(fromDegrees: number): void {
    const direction = (fromDegrees * Math.PI) / 180

    // East; at a pole, any way is.
    scratchAcross.set(-scratchUp.y, scratchUp.x, 0)
    if (scratchAcross.lengthSq() < 1e-12) scratchAcross.set(0, 1, 0)

    scratchAcross.normalize()
    scratchDownwind.crossVectors(scratchUp, scratchAcross).multiplyScalar(-Math.cos(direction)).addScaledVector(scratchAcross, -Math.sin(direction))
  }

  /** Sets a vector, and counts the change. @hot */
  protected write(index: number, next: Vector4): void {
    const value = this.values[index]!

    if (value.equals(next)) return

    this.changes += Math.abs(value.x - next.x) + Math.abs(value.y - next.y) + Math.abs(value.z - next.z) + Math.abs(value.w - next.w)
    value.copy(next)
  }
}

/** Whether there is anything to draw: placed, with something left of it and no field that is not a number. @hot */
const isShown = (storm: CloudStorm): boolean => {
  const { strength, rain, anvilRadiusMeters, anvilThicknessMeters } = storm

  return (strength > 0 || rain > 0 || (anvilRadiusMeters > 0 && anvilThicknessMeters > 0)) && storm.position.lengthSq() > 1 && isFiniteStorm(storm)
}

/** One value that is not finite would stay in the count of changes for good. @hot */
const isFiniteStorm = (storm: CloudStorm): boolean =>
  Number.isFinite(
    storm.position.lengthSq() +
      storm.radiusMeters +
      storm.topMeters +
      storm.strength +
      storm.anvilRadiusMeters +
      storm.anvilTopMeters +
      storm.anvilThicknessMeters +
      storm.anvilDriftMeters +
      storm.rain +
      storm.rainDriftMeters +
      storm.windDirectionDegrees +
      storm.billowRiseMeters,
  )

/** @hot */
const clampShare = (share: number): number => Math.min(Math.max(share, 0), 1)

/** How much of the sky the towers cover over a point `scratchFoot` from their foot, level, past 1 in their middle. @hot */
const towerCover = (downwind: Vector4, radius: number, { x: strength, y: rain }: Vector4, rainDrift: number): number => {
  if (radius <= 0) return 0

  const along = scratchFoot.dot(scratchDownwind.set(downwind.x, downwind.y, downwind.z)) / radius
  const across = scratchFoot.dot(scratchCrosswind.crossVectors(scratchUp, scratchDownwind)) / radius
  let cover = coverOf(along * along + across * across, radius, strength)

  for (let index = 0; index < FLANKING_TOWERS.length; index++) {
    const flank = FLANKING_TOWERS[index]!

    cover = Math.max(cover, coverOf(squaredShareOf(along - flank.downwind, across - flank.across, flank.radius), radius * flank.radius, strength))
  }

  const shoulder = squaredShareOf(along - Math.max(rainDrift / radius, SHOULDER.downwind), across - SHOULDER.across, SHOULDER.radius)

  return Math.max(cover, coverOf(shoulder, radius * SHOULDER.radius, Math.max(rain, 0.9 * strength)))
}

/** The squared distance to a tower's middle, over its radius. @hot */
const squaredShareOf = (along: number, across: number, radius: number): number => (along * along + across * across) / (radius * radius)

/** As `heapedDepth` at the base, over half the tower's radius. @hot */
const coverOf = (squaredShare: number, radius: number, left: number): number =>
  1 - squaredShare - (1 - left) * (1 - left) * (1 + (2 * MOST_BILLOW_KILOMETERS) / radius)

/** How much wider than itself a storm is looked for, kilometres: the up leans that much from its foot to its rim, 20 km high. @hot */
const reachMargin = (reachKilometers: number): number => 0.1 + (20 * reachKilometers) / EARTH_RADIUS_KILOMETERS
