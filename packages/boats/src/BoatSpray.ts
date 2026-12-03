import type { Earth, GeographicAnchor } from '@earthkit/globe'
import { DynamicDrawUsage, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh } from 'three'
import { instancedDynamicBufferAttribute } from 'three/tsl'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'

import { geographicOffsetMeters, type HullShape } from './hull.js'
import { BOAT_SPRAY_CAPACITY, BOAT_SPRAY_LAUNCH_ELEVATION_DEGREES, bowSheetSpeed, bowSprayRate, seededRandom, slamSprayRate, SprayParticles, type SprayLaunch } from './spray.js'

/** How far a boat may go from where its spray's frame was laid before it is laid again under it, metres. */
export const BOAT_SPRAY_FRAME_REACH_METERS = 300
/** The fastest bow descent a slam is thrown for, m/s (a free fall from about 3 m). */
export const BOAT_SPRAY_MAXIMUM_DESCENT_METERS_PER_SECOND = 8
/** How far a boat may be put from its spray's frame and keep its clumps where they are, metres; farther, they are dropped. */
export const BOAT_SPRAY_FRAME_KEPT_METERS = 2000
/** How long a clump takes to fade out, seconds (it is gone sooner if it falls back into the sea). */
export const BOAT_SPRAY_FADE_SECONDS = 2.5
/** How much a clump grows a second as its drops spread, as a share of its size when thrown. */
export const BOAT_SPRAY_GROWTH_PER_SECOND = 1.5

/** What the spray reads of its boat each frame. */
export interface BoatSprayInput {
  longitudeDegrees: number
  latitudeDegrees: number
  headingDegrees: number
  speedMetersPerSecond: number
  /** The keel's height above the ellipsoid, metres. */
  heightMeters: number
  pitchRadians: number
  /** False until the sea under the boat was read: no spray before. */
  floating: boolean
  shape: Required<HullShape>
  /** The wind the drops drift in: where it blows from (degrees clockwise from north) and its speed, m/s. */
  windDirectionDegrees: number
  windSpeedMetersPerSecond: number
}

const launch: SprayLaunch = { east: 0, north: 0, up: 0, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0 }

/**
 * A boat's spray: a sheet off each bow once its bow wave breaks, and a burst sideways when the bow slams down into a
 * wave, as white clumps of drops thrown ballistically, slowed by the air towards the wind and gone when they fall back
 * into the sea (`SprayParticles`, on the CPU). Drawn in one instanced draw, lit by the sun like the boat, in an
 * east-north-up frame laid near the boat (`GeographicAnchor`) and laid again under it when it has gone far.
 */
export class BoatSpray {
  readonly particles: SprayParticles
  readonly mesh: InstancedMesh<IcosahedronGeometry, MeshStandardNodeMaterial>
  protected readonly opacities: InstancedBufferAttribute
  protected readonly random: () => number
  protected anchor: GeographicAnchor | null = null
  protected reference: { longitudeDegrees: number; latitudeDegrees: number; heightMeters: number } | null = null
  /** Clumps owed by the rates but not yet thrown (a fraction of one). */
  protected owed = 0
  /** The bow's height last frame, metres, for its descent; null before the boat floated. */
  protected previousBowHeight: number | null = null

  constructor(capacity = BOAT_SPRAY_CAPACITY, seed = 1) {
    this.particles = new SprayParticles(capacity)
    this.random = seededRandom(seed)
    this.opacities = new InstancedBufferAttribute(new Float32Array(capacity), 1)
    const material = new MeshStandardNodeMaterial({ color: '#f2f6f8', roughness: 0.6, transparent: true, depthWrite: false })
    material.opacityNode = instancedDynamicBufferAttribute(this.opacities, 'float') as unknown as Node<'float'>
    this.mesh = new InstancedMesh(new IcosahedronGeometry(0.5, 0), material, capacity)
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.mesh.name = 'BoatSpray'
    this.mesh.count = 0
    this.mesh.visible = false
    // The clumps move every frame anywhere around the boat: no bounds to keep.
    this.mesh.frustumCulled = false
  }

  /** Lays its frame on `earth` and adds it under the earth; returns the anchor to add as the plugin's object. */
  install(earth: Earth, input: BoatSprayInput): GeographicAnchor {
    const anchor = earth.createGeographicAnchor({ longitudeDegrees: input.longitudeDegrees, latitudeDegrees: input.latitudeDegrees, heightMeters: input.heightMeters })
    anchor.name = 'BoatSprayFrame'
    anchor.add(this.mesh)
    this.anchor = anchor
    this.reference = null
    this.previousBowHeight = null
    this.particles.clear()
    return anchor
  }

  /**
   * Throws, moves and draws the spray for a frame of `deltaSeconds` in the waves' time. `frameSeconds` is the frame's
   * real length, over which the hull heaved and pitched (the sea's buoyancy follows real time): the bow's descent is
   * taken over it.
   */
  update(deltaSeconds: number, input: BoatSprayInput, earth: Earth | null, frameSeconds = deltaSeconds): void {
    const anchor = this.anchor
    if (anchor === null) return
    const step = Math.max(deltaSeconds, 0)
    const { shape } = input
    const waterline = input.heightMeters + shape.draftMeters
    this.layFrame(anchor, input, waterline)
    const reference = this.reference!
    const { eastMeters, northMeters } = geographicOffsetMeters(reference.longitudeDegrees, reference.latitudeDegrees, input.longitudeDegrees, input.latitudeDegrees)
    const waterUp = waterline - reference.heightMeters
    if (input.floating && step > 0) this.emit(step, Math.max(frameSeconds, step), input, eastMeters, northMeters, waterUp)
    const windFrom = (input.windDirectionDegrees * Math.PI) / 180
    this.particles.step(step, waterUp - 0.2, -input.windSpeedMetersPerSecond * Math.sin(windFrom), -input.windSpeedMetersPerSecond * Math.cos(windFrom))
    this.draw()
    if (this.particles.count > 0 && earth !== null) {
      anchor.update(earth.view)
      earth.requestFrame()
    }
  }

  /** Forgets the bow's last height, so a boat put somewhere else does not seem to slam. */
  forgetBow(): void {
    this.previousBowHeight = null
  }

  /** Removes its frame; it can be installed again. */
  uninstall(): void {
    if (this.anchor === null) return
    this.anchor.remove(this.mesh)
    this.anchor.removeFromParent()
    this.anchor.dispose()
    this.anchor = null
    this.particles.clear()
    this.draw()
  }

  dispose(): void {
    this.uninstall()
    this.opacities.dispose()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }

  /** Lays the frame at the boat the first time, and again when the boat has gone `BOAT_SPRAY_FRAME_REACH_METERS` from it. */
  protected layFrame(anchor: GeographicAnchor, input: BoatSprayInput, waterline: number): void {
    const reference = this.reference
    if (reference !== null) {
      const { eastMeters, northMeters } = geographicOffsetMeters(reference.longitudeDegrees, reference.latitudeDegrees, input.longitudeDegrees, input.latitudeDegrees)
      const distance = Math.hypot(eastMeters, northMeters)
      if (distance < BOAT_SPRAY_FRAME_REACH_METERS) return
      // The clumps stay where they are on Earth: in the new frame, they lie back by the boat's offset. A boat put
      // kilometres away (the flat frame no longer holds) leaves them behind.
      if (distance > BOAT_SPRAY_FRAME_KEPT_METERS) this.particles.clear()
      else this.particles.shift(-eastMeters, -northMeters, reference.heightMeters - waterline)
    }
    this.reference = { longitudeDegrees: input.longitudeDegrees, latitudeDegrees: input.latitudeDegrees, heightMeters: waterline }
    anchor.setPosition(this.reference, 0)
  }

  /** Throws the clumps the bow's breaking and its slamming owe over the step. */
  protected emit(step: number, frameSeconds: number, input: BoatSprayInput, boatEast: number, boatNorth: number, waterUp: number): void {
    const { shape, speedMetersPerSecond } = input
    const speed = Math.abs(speedMetersPerSecond)
    const heading = (input.headingDegrees * Math.PI) / 180
    const direction = Math.sign(speedMetersPerSecond) || 1
    // Forward and starboard in the frame (east, north).
    const forwardEast = Math.sin(heading)
    const forwardNorth = Math.cos(heading)
    const starboardEast = Math.cos(heading)
    const starboardNorth = -Math.sin(heading)
    // At the waterline: a new draft moves the keel, not the bow's height on the sea.
    const bowHeight = input.heightMeters + shape.draftMeters + Math.sin(input.pitchRadians) * (shape.lengthMeters / 2)
    // At most a free fall's speed from a few metres: a jump in the sea's level is no slam.
    const descent = this.previousBowHeight === null ? 0 : Math.min((this.previousBowHeight - bowHeight) / frameSeconds, BOAT_SPRAY_MAXIMUM_DESCENT_METERS_PER_SECOND)
    this.previousBowHeight = bowHeight
    const sheetRate = bowSprayRate(shape, speedMetersPerSecond)
    const slamRate = speed > 1 ? slamSprayRate(shape, descent) : 0
    this.owed += (sheetRate + slamRate) * step
    const slamShare = sheetRate + slamRate > 0 ? slamRate / (sheetRate + slamRate) : 0
    const sheetSpeed = bowSheetSpeed(shape, speed)
    const elevation = (BOAT_SPRAY_LAUNCH_ELEVATION_DEGREES * Math.PI) / 180
    const random = this.random
    // At most a full buffer a frame: a long stall must not throw thousands at once.
    this.owed = Math.min(this.owed, this.particles.capacity)
    while (this.owed >= 1) {
      this.owed -= 1
      const side = random() < 0.5 ? -1 : 1
      const slam = random() < slamShare
      // From the bow's shoulders (the sheet) or along the forward half (a slam), at the waterline.
      const forward = direction * shape.lengthMeters * (slam ? 0.1 + 0.35 * random() : 0.3 + 0.12 * random())
      const out = side * (shape.beamMeters / 2) * (0.85 + 0.15 * random())
      const jitter = 0.8 + 0.4 * random()
      // A slam throws low and wide, the sheet higher and swept with the hull.
      const outward = slam ? (2 * Math.max(descent, 0) + 0.3 * speed) * jitter : sheetSpeed * Math.cos(elevation) * jitter
      const upward = slam ? outward * Math.tan((20 * Math.PI) / 180) : sheetSpeed * Math.sin(elevation) * jitter
      const along = speedMetersPerSecond * (slam ? 0.5 : 0.25) * jitter
      launch.east = boatEast + forward * forwardEast + out * starboardEast
      launch.north = boatNorth + forward * forwardNorth + out * starboardNorth
      launch.up = waterUp + 0.1
      launch.velocityEast = along * forwardEast + side * outward * starboardEast
      launch.velocityNorth = along * forwardNorth + side * outward * starboardNorth
      launch.velocityUp = upward
      launch.sizeMeters = Math.min(shape.beamMeters / 10, 0.8) * (slam ? 1.4 : 1) * (0.6 + 0.8 * random())
      this.particles.emit(launch)
    }
  }

  /** Writes the live clumps into the instanced draw: placed, grown and faded with age. */
  protected draw(): void {
    const { particles, mesh } = this
    const matrices = mesh.instanceMatrix.array as Float32Array
    const opacities = this.opacities.array as Float32Array
    for (let index = 0; index < particles.count; index++) {
      const age = particles.ages[index]!
      const size = particles.sizes[index]! * (1 + BOAT_SPRAY_GROWTH_PER_SECOND * age)
      const offset = index * 16
      matrices.fill(0, offset, offset + 16)
      matrices[offset] = size
      matrices[offset + 5] = size
      matrices[offset + 10] = size
      matrices[offset + 12] = particles.positions[index * 3]!
      matrices[offset + 13] = particles.positions[index * 3 + 1]!
      matrices[offset + 14] = particles.positions[index * 3 + 2]!
      matrices[offset + 15] = 1
      opacities[index] = 0.85 * Math.max(1 - age / BOAT_SPRAY_FADE_SECONDS, 0)
    }
    mesh.count = particles.count
    mesh.visible = particles.count > 0
    // Only the live clumps go to the GPU.
    mesh.instanceMatrix.clearUpdateRanges()
    mesh.instanceMatrix.addUpdateRange(0, particles.count * 16)
    mesh.instanceMatrix.needsUpdate = true
    this.opacities.clearUpdateRanges()
    this.opacities.addUpdateRange(0, particles.count)
    this.opacities.needsUpdate = true
  }
}
