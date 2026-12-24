import type { Anchor, Earth, GeographicTuple, Terrain } from '@earthkit/globe'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { Group, Vector3 } from 'three'

import { patchUpMeters, type GroundPatch } from './GroundPatch.js'
import type { GroundBody, GroundPhysics } from './groundPhysics.js'
import { GroundSampler } from './GroundSampler.js'
import { PatchGrid, type PatchRange } from './PatchGrid.js'

/** What a `GroundCollision` is made from: its place on Earth, the physics engine, and how fine the ground is. */
export interface GroundCollisionOptions<Collider = unknown> {
  /**
   * The origin of the physics world: `[longitudeDegrees, latitudeDegrees, heightMeters]`. Bodies live in its local frame, x
   * east, y north, z up, in metres. Put it near the action and near the ground's height: engines compute in float32.
   */
  origin: Readonly<GeographicTuple>
  /** The engine the ground's colliders go to: `new RapierGround({ world, rapier })`, or your own. */
  physics: GroundPhysics<Collider>
  /** Unique on an earth. Default: `ground-collision`. */
  name?: string
  /** The side of a cell of the ground's grid, metres: smaller follows the terrain closer and costs more. Default: 2. */
  cellSizeMeters?: number
  /** Cells along each side of a patch. Default: 16, 32 m patches at the default cell size. */
  patchCells?: number
  /** How far around each body the ground is solid, metres; more for a fast body. Default: 24. */
  radiusMeters?: number
  /** Time a frame may spend reading the ground again as tiles load; a body with no ground yet does not wait for it. Default: 1. */
  budgetMilliseconds?: number
}

/** How `GroundCollision.track` follows a body. */
export interface TrackOptions {
  /** The distance around this body where the ground is solid, metres. Default: the ground collision's `radiusMeters`. */
  radiusMeters?: number
  /**
   * The most the body's position stands over the ground at rest, metres (half a crate, a car's ride height): ground that
   * rises lifts the body no higher than that. Default: 2.
   */
  clearanceMeters?: number
}

/** Beyond this from the origin, metres, a body has no ground: 'up' is then a degree off the frame's z. */
const MAXIMUM_DISTANCE_METERS = 100_000
/** How deep a body that stands on the ground may read, metres: engines let bodies sink a little, and round slopes. */
const SUNK_TOLERANCE_METERS = 0.25

interface TrackedBody {
  readonly body: GroundBody
  readonly radiusMeters: number
  readonly clearanceMeters: number
  readonly position: Vector3
  /** Where it was when its patches were last chosen: they reach a quarter of a patch further than asked. */
  readonly rangePosition: Vector3
  /** The patches near it, or null out of range. */
  range: PatchRange | null
  /** Whether it is frozen for want of ground. */
  held: boolean
  /** The height of the ground it was last over; NaN before any (null would allocate each height written). */
  groundUpMeters: number
}

/**
 * Makes the terrain solid for a physics engine, as a plugin: around each body it tracks, it reads the ground as drawn
 * (exaggeration and terrain edits included) into fixed patches of heights in a local frame, and reads them again when
 * finer tiles load or the ground is edited. A body is held until the ground under it is loaded, and lifted when the ground
 * rises into it. Put the bodies' meshes in `frame`; step the engine yourself.
 *
 * @example
 * ```ts
 * import * as RAPIER from '@dimforge/rapier3d-compat'
 * import { GroundCollision } from '@earthkit/physics'
 * import { rapierBody, RapierGround } from '@earthkit/physics/rapier'
 *
 * const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
 * const ground = new GroundCollision({ origin: [6.87, 45.92, 1040], physics: new RapierGround({ world, rapier: RAPIER }) })
 * earth.addPlugin(ground)
 *
 * const crate = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 50))
 * world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), crate)
 * ground.track(rapierBody(crate))
 * ```
 */
export class GroundCollision<Collider = unknown> implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly origin: Readonly<GeographicTuple>
  /** Holds the bodies' meshes: x east, y north, z up, metres, as in the physics world. Under the earth while installed. */
  readonly frame = new Group()
  /** How far around each body the ground is solid, unless `track` says otherwise. */
  readonly radiusMeters: number
  /** Time a frame may spend reading ground that changed. */
  budgetMilliseconds: number
  protected readonly grid: PatchGrid<Collider>
  protected readonly bodies = new Map<GroundBody, TrackedBody>()
  protected readonly ground: GroundSampler
  protected earth: Earth | null = null
  protected anchor: Anchor | null = null
  /** The terrain and its version the patches were last read from. */
  protected terrain: Terrain | null = null
  protected terrainVersion = -1

  constructor({
    origin,
    physics,
    name = 'ground-collision',
    cellSizeMeters = 2,
    patchCells = 16,
    radiusMeters = 24,
    budgetMilliseconds = 1,
  }: GroundCollisionOptions<Collider>) {
    checkPositive({ cellSizeMeters, radiusMeters })
    if (!Number.isInteger(patchCells) || patchCells < 1) throw new Error(`GroundCollision: patchCells must be a whole number of 1 or more, got ${patchCells}.`)

    this.name = name
    this.origin = [...origin]
    this.radiusMeters = radiusMeters
    this.budgetMilliseconds = budgetMilliseconds
    this.frame.name = 'GroundCollisionFrame'
    this.ground = new GroundSampler(origin, (longitude, latitude) => this.earth?.terrain?.sampleElevation(longitude, latitude) ?? null)
    this.grid = new PatchGrid(physics, cellSizeMeters, patchCells)
    this.grid.onPatchChanged = (before, after) => this.raiseBodies(before, after)
  }

  install(context: PluginContext): void {
    const anchor = context.earth.createAnchor([...this.origin] as GeographicTuple)

    this.earth = context.earth
    this.anchor = anchor
    anchor.add(this.frame)
    context.addObject(anchor)
    context.onUpdate(() => this.update())
  }

  uninstall(): void {
    for (const tracked of this.bodies.values()) {
      tracked.range = null
      tracked.groundUpMeters = Number.NaN
      this.setHeld(tracked, false)
    }

    this.grid.clear()
    this.frame.removeFromParent()
    this.anchor?.dispose()
    this.anchor = this.earth = this.terrain = null
  }

  /**
   * Keeps the ground solid around a body, until the function it returns is called. The body is held at once if the ground
   * under it is not loaded. Tracking the same body again replaces its options.
   */
  track(body: GroundBody, { radiusMeters = this.radiusMeters, clearanceMeters = 2 }: TrackOptions = {}): () => void {
    checkPositive({ radiusMeters })
    this.untrack(body)
    const tracked: TrackedBody = {
      body,
      radiusMeters,
      clearanceMeters,
      position: new Vector3(),
      rangePosition: new Vector3(),
      range: null,
      held: false,
      groundUpMeters: Number.NaN,
    }

    this.bodies.set(body, tracked)
    if (this.earth === null) this.setHeld(tracked, true)
    else this.follow(tracked)

    this.earth?.requestFrame()

    return () => {
      if (this.bodies.get(body) === tracked) this.untrack(body)
    }
  }

  /** Stops following a body, letting it go if it was held. */
  untrack(body: GroundBody): void {
    const tracked = this.bodies.get(body)

    if (tracked === undefined) return

    this.bodies.delete(body)
    if (tracked.range !== null) this.grid.release(tracked.range)

    this.setHeld(tracked, false)
  }

  /** The ground's height at a point of the frame, metres up from the origin (to place a body on it); null where it is not loaded. */
  groundUpMeters(eastMeters: number, northMeters: number): number | null {
    return this.ground.upMeters(eastMeters, northMeters)
  }

  inspect(): { bodies: number; heldBodies: number; patches: number } {
    let heldBodies = 0

    for (const tracked of this.bodies.values()) if (tracked.held) heldBodies++

    return { bodies: this.bodies.size, heldBodies, patches: this.grid.loadedCount }
  }

  /** Follows the bodies and the terrain for a frame; true while ground is left to read. @hot */
  protected update(): boolean {
    const terrain = this.earth?.terrain ?? null

    if (terrain !== null && (terrain !== this.terrain || terrain.visibleTilesVersion !== this.terrainVersion)) {
      this.terrain = terrain
      this.terrainVersion = terrain.visibleTilesVersion
      this.grid.markStale()
    }

    for (const tracked of this.bodies.values()) this.follow(tracked)

    if (this.grid.hasStale) this.grid.refresh(this.ground, performance.now() + this.budgetMilliseconds)

    return this.grid.hasStale
  }

  /** @hot */
  protected follow(tracked: TrackedBody): void {
    const { position, body } = tracked

    body.readPosition(position)
    this.updateRange(tracked)
    if (tracked.range === null) {
      this.setHeld(tracked, false)

      return
    }

    // A body with no ground at all does not wait for the budget.
    this.grid.loadAt(this.ground, position.x, position.y)
    const patch = this.grid.patchAt(position.x, position.y)

    if (patch !== null) {
      tracked.groundUpMeters = patchUpMeters(patch, position.x, position.y)
      this.setHeld(tracked, false)

      return
    }

    // High over ground that is not loaded, a flying body goes on; low, it would fall through.
    this.setHeld(tracked, Number.isNaN(tracked.groundUpMeters) || position.z - tracked.groundUpMeters < tracked.radiusMeters)
  }

  /** Chooses the patches near a body again once it moved a quarter of a patch, so a body on a border keeps them. @hot */
  protected updateRange(tracked: TrackedBody): void {
    const { position, rangePosition, radiusMeters, range } = tracked
    const slackMeters = this.grid.patchSizeMeters / 4
    // Written so a body at NaN (an exploded simulation) is out of range too.
    const inRange = Math.sqrt(position.x * position.x + position.y * position.y) < MAXIMUM_DISTANCE_METERS

    if (inRange && range !== null && Math.max(Math.abs(position.x - rangePosition.x), Math.abs(position.y - rangePosition.y)) < slackMeters) return

    if (!inRange && range === null) return

    rangePosition.copy(position)
    tracked.range = inRange ? this.grid.rangeAround(position.x, position.y, radiusMeters + slackMeters) : null
    // The new ones first, so patches in both are kept.
    if (tracked.range !== null) this.grid.acquire(tracked.range)

    if (range !== null) this.grid.release(range)
  }

  /** Lifts the bodies near the ground of a patch that rose, to stand over it as they stood over it before. */
  protected raiseBodies(before: GroundPatch, after: GroundPatch): void {
    const sizeMeters = after.cells * after.cellSizeMeters

    for (const { body, position, clearanceMeters } of this.bodies.values()) {
      if (body.raise === undefined) continue

      body.readPosition(position)
      const eastMeters = position.x - after.westMeters
      const northMeters = position.y - after.southMeters

      if (eastMeters < 0 || northMeters < 0 || eastMeters >= sizeMeters || northMeters >= sizeMeters) continue

      const heightBefore = position.z - patchUpMeters(before, position.x, position.y)

      // Well under the ground (in a tunnel, or fallen through): not the ground's to lift.
      if (heightBefore < -SUNK_TOLERANCE_METERS) continue

      const missingMeters = Math.min(heightBefore, clearanceMeters) - (position.z - patchUpMeters(after, position.x, position.y))

      if (missingMeters <= 0) continue

      body.raise(missingMeters)
      position.z += missingMeters
    }
  }

  /** @hot */
  protected setHeld(tracked: TrackedBody, held: boolean): void {
    if (tracked.held === held) return

    tracked.held = held
    tracked.body.setHeld?.(held)
  }
}

const checkPositive = (values: Record<string, number>): void => {
  for (const [name, value] of Object.entries(values)) {
    if (!(value > 0 && Number.isFinite(value))) throw new Error(`GroundCollision: ${name} must be a number of metres over 0, got ${value}.`)
  }
}
