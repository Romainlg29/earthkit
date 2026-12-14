import { compileInBackground } from '@earthkit/globe/rendering'
import { type Earth, type Anchor } from '@earthkit/globe'
import { earthCenteredFromGeographic } from '@earthkit/water/nodes'
import { DynamicDrawUsage, InstancedBufferAttribute, Mesh, PlaneGeometry, Vector3 } from 'three'
import {
  clamp,
  dot,
  float,
  instancedDynamicBufferAttribute,
  max,
  modelViewMatrix,
  mx_noise_float,
  positionGeometry,
  positionViewDirection,
  pow,
  smoothstep,
  sqrt,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'

import { geographicOffsetMeters, type HullShape } from './hull/hullModel.js'
import {
  BOAT_SPRAY_CAPACITY,
  BOAT_SPRAY_LAUNCH_ELEVATION_DEGREES,
  bowSheetSpeed,
  bowSprayRate,
  seededRandom,
  slamSprayRate,
  SprayParticles,
  type SprayLaunch,
} from './spray.js'
import { waterlineFromShape, waterlineHalfWidthAt, type HullWaterline } from './waterline.js'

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

/**
 * How strongly the drops scatter light forward (the Henyey-Greenstein asymmetry): water drops send most of the sun on
 * ahead, so spray between the camera and the sun glows, as it does over a bright sea.
 */
export const BOAT_SPRAY_FORWARD_SCATTERING = 0.75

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
  /**
   * The hull's waterline, which the spray is thrown from: the stem and the bow's sides. `Boat` measures its model's.
   * Default: `waterlineFromShape(shape)`, a pointed bow over the front quarter.
   */
  waterline?: HullWaterline
  /** The wind the drops drift in: where it blows from (degrees clockwise from north) and its speed, m/s. */
  windDirectionDegrees: number
  windSpeedMetersPerSecond: number
  /** The sea's cloud cover, 0 to 1: the share of the sun the drops' glow loses, as the sea's own light does. */
  cloudCover: number
}

const scratchPosition = new Vector3()
const scratchIlluminance = { sun: new Vector3(), sky: new Vector3(), skyAvailable: false }
const launch: SprayLaunch = { east: 0, north: 0, up: 0, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0 }

/** Where the boat lies in the spray's frame, metres east, north and up (its waterline). */
interface SprayOrigin {
  east: number
  north: number
  up: number
}

/** What one step's clumps are thrown from: the boat in the frame, its axes, speed and waterline, and the slam's share. */
interface SprayThrows {
  origin: Readonly<SprayOrigin>
  speedMetersPerSecond: number
  speed: number
  /** 1 going ahead, -1 astern. */
  direction: number
  forwardEast: number
  forwardNorth: number
  starboardEast: number
  starboardNorth: number
  /** How fast the bow falls, metres per second (negative: rising). */
  descent: number
  slamShare: number
  sheetSpeed: number
  elevation: number
  size: number
}

const sprayOrigin: SprayOrigin = { east: 0, north: 0, up: 0 }
const sprayThrows: SprayThrows = {
  origin: sprayOrigin,
  speedMetersPerSecond: 0,
  speed: 0,
  direction: 1,
  forwardEast: 0,
  forwardNorth: 0,
  starboardEast: 0,
  starboardNorth: 0,
  descent: 0,
  slamShare: 0,
  sheetSpeed: 0,
  elevation: 0,
  size: 0,
}

/**
 * A boat's spray: a sheet off each bow once its bow wave breaks, and a burst sideways when the bow slams into a wave,
 * as white clumps thrown ballistically, slowed by the air and gone when they fall back (`SprayParticles`, on the CPU).
 * Drawn in one instanced draw of sphere impostors, lit round by the sun, soft-edged and glowing with the sunlight the
 * drops scatter forward (`BOAT_SPRAY_FORWARD_SCATTERING`), in an east-north-up frame laid near the boat (`Anchor`).
 *
 * @example
 * import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
 * import { BoatSpray, type BoatSprayInput } from '@earthkit/boats'
 *
 * // A `Boat` makes its own spray; build one directly to draw spray without a boat.
 * const input: BoatSprayInput = {
 *   longitudeDegrees: 0.19,
 *   latitudeDegrees: 49.7,
 *   headingDegrees: 90,
 *   speedMetersPerSecond: 8,
 *   heightMeters: 0,
 *   pitchRadians: 0,
 *   floating: true,
 *   shape: { lengthMeters: 12, beamMeters: 4, draftMeters: 0.6, blockCoefficient: 0.5 },
 *   windDirectionDegrees: 270,
 *   windSpeedMetersPerSecond: 6,
 *   cloudCover: 0.2,
 * }
 * const spray = new BoatSpray(256, 7)
 * const plugin: EarthPlugin = {
 *   name: 'spray',
 *   apiVersion: PLUGIN_API_VERSION,
 *   install: context => {
 *     context.addObject(spray.install(context.earth, input))
 *     context.onUpdate(({ deltaSeconds }) => {
 *       spray.update(deltaSeconds, input, context.earth)
 *       return spray.particles.count > 0
 *     })
 *   },
 * }
 * earth.addPlugin(plugin)
 */
export class BoatSpray {
  readonly particles: SprayParticles
  /** The clumps' impostors, one instance each (`mesh.count` live). */
  readonly mesh: Mesh<PlaneGeometry, MeshStandardNodeMaterial>
  /** Each clump's centre in the frame, metres east, north and up. */
  protected readonly centres: InstancedBufferAttribute
  /** Each clump's diameter (metres), opacity and seed (`SprayParticles.seeds`). */
  protected readonly looks: InstancedBufferAttribute
  /** The direction to the sun in the frame (east, north, up), and its light at the boat; 0 without an atmosphere. */
  protected readonly sunInFrame = uniform(new Vector3(0, 0, 1))
  protected readonly sunIlluminance = uniform(new Vector3())
  protected readonly random: () => number
  protected anchor: Anchor | null = null
  /** Handed to `Anchor.setPosition` every frame, so the frame allocates nothing. */
  protected readonly anchorPosition: [number, number, number] = [0, 0, 0]
  protected reference: { longitudeDegrees: number; latitudeDegrees: number; heightMeters: number } | null = null
  /** Clumps owed by the rates but not yet thrown (a fraction of one). */
  protected owed = 0
  /** The bow's height last frame, metres, for its descent; null before the boat floated. */
  protected previousBowHeight: number | null = null
  /** The waterline a shape gives, for an input without one, kept until the shape's size changes. */
  protected shapeWaterline: { lengthMeters: number; beamMeters: number; waterline: HullWaterline } | null = null
  /** Whether its pipeline compiled: until then it is drawn with no clump, to compile it before the first spray. */
  protected pipelineReady = false

  constructor(capacity = BOAT_SPRAY_CAPACITY, seed = 1) {
    this.particles = new SprayParticles(capacity)
    this.random = seededRandom(seed)
    this.centres = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.centres.setUsage(DynamicDrawUsage)
    this.looks = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.looks.setUsage(DynamicDrawUsage)
    this.mesh = new Mesh(
      new PlaneGeometry(1, 1),
      createImpostorMaterial(this.centres, this.looks, this.sunInFrame as unknown as Node<'vec3'>, this.sunIlluminance as unknown as Node<'vec3'>),
    )
    this.mesh.name = 'BoatSpray'
    this.mesh.material.name = 'BoatSpray'
    // Its shader compiles in the background, from the frame the boat is added (drawn with no clump, so it is ready by
    // the first spray): no GPU compile stalls the frame when a boat first throws spray.
    compileInBackground(this.mesh.material, {
      onReady: () => {
        this.pipelineReady = true
        // Hidden again while idle: a drawn mesh with no clump still costs a little every frame.
        if (this.particles.count === 0) this.mesh.visible = false
      },
    })
    this.mesh.count = 0
    // The clumps move every frame anywhere around the boat: no bounds to keep.
    this.mesh.frustumCulled = false
    // Its square lies at the frame's origin whatever the clumps do: nothing to pick.
    this.mesh.raycast = () => {}
  }

  /** Lays its frame on `earth` and adds it under the earth; returns the anchor to add as the plugin's object. */
  install(earth: Earth, input: BoatSprayInput): Anchor {
    const anchor = earth.createAnchor([input.longitudeDegrees, input.latitudeDegrees, input.heightMeters])

    anchor.name = 'BoatSprayFrame'
    anchor.add(this.mesh)
    this.anchor = anchor
    this.reference = null
    this.previousBowHeight = null
    this.particles.clear()
    // Drawn with no clump until the first, which compiles its shader ahead (`draw` hides it once a spray has ended).
    this.mesh.count = 0
    this.mesh.visible = !this.pipelineReady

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
    const { eastMeters, northMeters } = geographicOffsetMeters(
      reference.longitudeDegrees,
      reference.latitudeDegrees,
      input.longitudeDegrees,
      input.latitudeDegrees,
    )
    const waterUp = waterline - reference.heightMeters

    if (input.floating && step > 0) {
      sprayOrigin.east = eastMeters
      sprayOrigin.north = northMeters
      sprayOrigin.up = waterUp
      this.emit(step, Math.max(frameSeconds, step), input, sprayOrigin)
    }

    const windFrom = (input.windDirectionDegrees * Math.PI) / 180

    this.particles.step(step, waterUp - 0.2, -input.windSpeedMetersPerSecond * Math.sin(windFrom), -input.windSpeedMetersPerSecond * Math.cos(windFrom))
    this.draw()
    if (this.particles.count > 0 && earth !== null) {
      this.followSun(earth, reference, input.cloudCover)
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
    this.centres.dispose()
    this.looks.dispose()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }

  /** Lays the frame at the boat the first time, and again when the boat has gone `BOAT_SPRAY_FRAME_REACH_METERS` from it. */
  protected layFrame(anchor: Anchor, input: BoatSprayInput, waterline: number): void {
    const reference = this.reference

    if (reference !== null) {
      const { eastMeters, northMeters } = geographicOffsetMeters(
        reference.longitudeDegrees,
        reference.latitudeDegrees,
        input.longitudeDegrees,
        input.latitudeDegrees,
      )
      const distance = Math.hypot(eastMeters, northMeters)

      if (distance < BOAT_SPRAY_FRAME_REACH_METERS) return

      // The clumps stay where they are on Earth: in the new frame, they lie back by the boat's offset. A boat put
      // kilometres away (the flat frame no longer holds) leaves them behind.
      if (distance > BOAT_SPRAY_FRAME_KEPT_METERS) this.particles.clear()
      else this.particles.shift(-eastMeters, -northMeters, reference.heightMeters - waterline)
    }

    this.reference = { longitudeDegrees: input.longitudeDegrees, latitudeDegrees: input.latitudeDegrees, heightMeters: waterline }
    const position = this.anchorPosition

    position[0] = input.longitudeDegrees
    position[1] = input.latitudeDegrees
    position[2] = waterline
    anchor.setPosition(position, 0)
  }

  /**
   * Throws the clumps the bow's breaking and its slamming owe over the step, from the boat at `origin` in the frame.
   *
   * @hot
   */
  protected emit(step: number, frameSeconds: number, input: BoatSprayInput, origin: Readonly<SprayOrigin>): void {
    const { shape, speedMetersPerSecond } = input
    const speed = Math.abs(speedMetersPerSecond)
    const heading = (input.headingDegrees * Math.PI) / 180
    // At the waterline: a new draft moves the keel, not the bow's height on the sea.
    const bowHeight = input.heightMeters + shape.draftMeters + Math.sin(input.pitchRadians) * (shape.lengthMeters / 2)
    // At most a free fall's speed from a few metres: a jump in the sea's level is no slam.
    const descent =
      this.previousBowHeight === null ? 0 : Math.min((this.previousBowHeight - bowHeight) / frameSeconds, BOAT_SPRAY_MAXIMUM_DESCENT_METERS_PER_SECOND)

    this.previousBowHeight = bowHeight
    const sheetRate = bowSprayRate(shape, speedMetersPerSecond)
    const slamRate = speed > 1 ? slamSprayRate(shape, descent) : 0

    const owedThisStep = (sheetRate + slamRate) * step

    this.owed += owedThisStep
    const waterline = input.waterline ?? this.waterlineOf(shape)
    const throws = sprayThrows

    throws.origin = origin
    throws.speedMetersPerSecond = speedMetersPerSecond
    throws.speed = speed
    throws.direction = Math.sign(speedMetersPerSecond) || 1
    // Forward and starboard in the frame (east, north).
    throws.forwardEast = Math.sin(heading)
    throws.forwardNorth = Math.cos(heading)
    throws.starboardEast = Math.cos(heading)
    throws.starboardNorth = -Math.sin(heading)
    throws.descent = descent
    throws.slamShare = sheetRate + slamRate > 0 ? slamRate / (sheetRate + slamRate) : 0
    throws.sheetSpeed = bowSheetSpeed(shape, speed, waterline)
    throws.elevation = (BOAT_SPRAY_LAUNCH_ELEVATION_DEGREES * Math.PI) / 180
    throws.size = Math.min(shape.beamMeters / 10, 0.8)
    // At most a full buffer a frame: a long stall must not throw thousands at once.
    this.owed = Math.min(this.owed, this.particles.capacity)
    while (this.owed >= 1) {
      this.owed -= 1
      this.throwClump(throws, waterline)
    }
  }

  /**
   * Throws one clump, off the bow's sheet or its slam, as this step's `throws` say, along `waterline`.
   *
   * @hot
   */
  protected throwClump(throws: Readonly<SprayThrows>, waterline: HullWaterline): void {
    const random = this.random
    const { origin, speed, descent, sheetSpeed, elevation, forwardEast, forwardNorth, starboardEast, starboardNorth } = throws
    const { sternForwardMeters: stern, stemForwardMeters: stem } = waterline
    const side = random() < 0.5 ? -1 : 1
    const slam = random() < throws.slamShare
    // How far aft of the end meeting the water (the stem, or the stern going astern): the sheet rises along the bow's
    // entrance, most of it near the stem where the bow wave stands highest; a slam along the forward half.
    const share = random()
    const fromEnd = slam ? (stem - stern) * (0.05 + 0.4 * share) : (stem - waterline.shoulderForwardMeters) * share * share
    const forward = throws.direction > 0 ? stem - fromEnd : stern + fromEnd
    const sizeMeters = throws.size * (slam ? 1.4 : 1) * (0.6 + 0.8 * random())
    // On the hull's side at the waterline there, the clump just clear of it.
    const out = side * (waterlineHalfWidthAt(waterline, forward) + sizeMeters * (0.2 + 0.2 * random()))
    const jitter = 0.8 + 0.4 * random()
    // A slam throws low and wide, the sheet higher and swept with the hull.
    const outward = slam ? (2 * Math.max(descent, 0) + 0.3 * speed) * jitter : sheetSpeed * Math.cos(elevation) * jitter
    const upward = slam ? outward * Math.tan((20 * Math.PI) / 180) : sheetSpeed * Math.sin(elevation) * jitter
    const along = throws.speedMetersPerSecond * (slam ? 0.5 : 0.25) * jitter

    launch.east = origin.east + forward * forwardEast + out * starboardEast
    launch.north = origin.north + forward * forwardNorth + out * starboardNorth
    launch.up = origin.up + 0.1
    launch.velocityEast = along * forwardEast + side * outward * starboardEast
    launch.velocityNorth = along * forwardNorth + side * outward * starboardNorth
    launch.velocityUp = upward
    launch.sizeMeters = sizeMeters
    this.particles.emit(launch)
  }

  /** The waterline a shape gives without a model's, made again only when its size changes. */
  protected waterlineOf(shape: Required<HullShape>): HullWaterline {
    const cached = this.shapeWaterline

    if (cached !== null && cached.lengthMeters === shape.lengthMeters && cached.beamMeters === shape.beamMeters) return cached.waterline

    const waterline = waterlineFromShape(shape)

    this.shapeWaterline = { lengthMeters: shape.lengthMeters, beamMeters: shape.beamMeters, waterline }

    return waterline
  }

  /** Points the drops' forward scattering at the atmosphere's sun, with its light at the frame's origin through the clouds. */
  protected followSun(earth: Earth, reference: { longitudeDegrees: number; latitudeDegrees: number; heightMeters: number }, cloudCover: number): void {
    const { atmosphere } = earth

    if (atmosphere === null) {
      this.sunIlluminance.value.set(0, 0, 0)

      return
    }

    const sun = atmosphere.sunDirectionECEF
    const longitude = (reference.longitudeDegrees * Math.PI) / 180
    const latitude = (reference.latitudeDegrees * Math.PI) / 180
    const east = -Math.sin(longitude) * sun.x + Math.cos(longitude) * sun.y
    const north = -Math.sin(latitude) * Math.cos(longitude) * sun.x - Math.sin(latitude) * Math.sin(longitude) * sun.y + Math.cos(latitude) * sun.z
    const up = Math.cos(latitude) * Math.cos(longitude) * sun.x + Math.cos(latitude) * Math.sin(longitude) * sun.y + Math.sin(latitude) * sun.z

    this.sunInFrame.value.set(east, north, up)
    const position = earthCenteredFromGeographic(reference.longitudeDegrees, reference.latitudeDegrees, reference.heightMeters, scratchPosition)

    this.sunIlluminance.value.copy(atmosphere.getSunAndSkyIlluminance(position, scratchIlluminance).sun).multiplyScalar(atmosphere.opacity * (1 - cloudCover))
  }

  /** Writes the live clumps into the instanced draw: placed, grown and faded with age. */
  protected draw(): void {
    const { particles, mesh } = this

    // An idle boat has nothing drawn and nothing to send.
    if (particles.count === 0 && mesh.count === 0) return

    const centres = this.centres.array as Float32Array
    const looks = this.looks.array as Float32Array

    centres.set(particles.positions.subarray(0, particles.count * 3))
    for (let index = 0; index < particles.count; index++) {
      const age = particles.ages[index]!

      looks[index * 3] = particles.sizes[index]! * (1 + BOAT_SPRAY_GROWTH_PER_SECOND * age)
      looks[index * 3 + 1] = 0.85 * Math.max(1 - age / BOAT_SPRAY_FADE_SECONDS, 0)
      looks[index * 3 + 2] = particles.seeds[index]!
    }

    mesh.count = particles.count
    mesh.visible = particles.count > 0
    // Only the live clumps go to the GPU.
    this.centres.clearUpdateRanges()
    this.centres.addUpdateRange(0, particles.count * 3)
    this.centres.needsUpdate = true
    this.looks.clearUpdateRanges()
    this.looks.addUpdateRange(0, particles.count * 3)
    this.looks.needsUpdate = true
  }
}

/**
 * The clumps' material: a unit square turned to the camera and sized per clump, whose pixels within the circle take the
 * normal of a sphere (from their distance to the centre) and fade at its edge, thinned into drops by noise seeded per clump.
 */
const createImpostorMaterial = (
  centres: InstancedBufferAttribute,
  looks: InstancedBufferAttribute,
  sunInFrame: Node<'vec3'>,
  sunIlluminance: Node<'vec3'>,
): MeshStandardNodeMaterial => {
  const material = new MeshStandardNodeMaterial({ color: '#f2f6f8', roughness: 0.55, transparent: true, depthWrite: false })
  const centre = instancedDynamicBufferAttribute(centres, 'vec3') as unknown as Node<'vec3'>
  const look = instancedDynamicBufferAttribute(looks, 'vec3') as unknown as Node<'vec3'>
  // The camera's right and up in the frame: the rows of the view's rotation, as a row vector times the matrix, made unit
  // length (the frame scales up as the globe morphs into the map, and the matrix scales the offset by as much again).
  const right = (vec4(1, 0, 0, 0) as unknown as Node<'vec4'>).mul(modelViewMatrix as unknown as Node<'vec4'>).xyz.normalize()
  const up = (vec4(0, 1, 0, 0) as unknown as Node<'vec4'>).mul(modelViewMatrix as unknown as Node<'vec4'>).xyz.normalize()

  material.positionNode = centre.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(look.x)) as unknown as Node<'vec3'>
  // -1 to 1 across the square; the distance to its centre is the sphere's signed distance field, its normal the sphere's.
  const disc = positionGeometry.xy.mul(2)
  const radiusSquared = disc.dot(disc)

  material.normalNode = vec3(disc, sqrt(max(float(1).sub(radiusSquared), 0))).normalize() as unknown as Node<'vec3'>
  // Soft at the edge, and broken into drops: noise at a few drops across, offset per clump so no two look alike.
  // The clump's own seed, not its slot, which changes as other clumps die.
  const seed = look.z.mul(17.31)
  const drops = clamp(
    mx_noise_float(vec3(disc.mul(2.6), seed))
      .mul(1.4)
      .add(0.55),
    0,
    1,
  )
  // Edges in order: WGSL leaves smoothstep undefined with them reversed.
  const edge = float(1).sub(smoothstep(0.45, 1, radiusSquared.sqrt()))

  material.opacityNode = edge.mul(drops).mul(look.y) as unknown as Node<'float'>
  // Single scattering by the drops, Henyey-Greenstein: the sun's light sent on towards the camera, strongest looking
  // into the sun. The sun's direction turned into the view's, as the camera's ray is.
  const sunInView = (modelViewMatrix as unknown as Node<'mat4'>).mul(vec4(sunInFrame, 0) as unknown as Node<'vec4'>).xyz.normalize()
  const cosine = dot(sunInView.negate(), positionViewDirection)
  const asymmetry = BOAT_SPRAY_FORWARD_SCATTERING
  const phase = float((1 - asymmetry * asymmetry) / (4 * Math.PI)).div(pow(float(1 + asymmetry * asymmetry).sub(cosine.mul(2 * asymmetry)), 1.5))

  material.emissiveNode = sunIlluminance.mul(phase) as unknown as Node<'vec3'>

  return material
}
