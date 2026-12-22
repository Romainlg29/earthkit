import type { GroundPatch } from './GroundPatch.js'
import type { GroundBody, GroundPhysics } from './groundPhysics.js'

/** Turns Rapier's heightfield, which lies on x and z with y up, to z up: a quarter turn about x. */
const UPRIGHT = { x: Math.SQRT1_2, y: 0, z: 0, ['w']: Math.SQRT1_2 }

/** The parts of Rapier's `ColliderDesc` this uses. */
export interface RapierColliderDescription {
  setTranslation(x: number, y: number, z: number): unknown
  setRotation(rotation: typeof UPRIGHT): unknown
}

/** The parts of the Rapier module this uses: `@dimforge/rapier3d-compat`, `@dimforge/rapier3d` or a SIMD build of either. */
export interface RapierModule<Description extends RapierColliderDescription> {
  ColliderDesc: {
    heightfield(rows: number, columns: number, heights: Float32Array, scale: { x: number; y: number; z: number }, flags?: number): Description
  }
  HeightFieldFlags: { FIX_INTERNAL_EDGES: number }
}

/** The parts of a Rapier `World` this uses. */
export interface RapierWorld<Description, Collider> {
  createCollider(description: Description): Collider
  removeCollider(collider: Collider, wakeUp: boolean): void
}

/** What a `RapierGround` is made from. */
export interface RapierGroundOptions<Description extends RapierColliderDescription, Collider> {
  /** The world the bodies are in, with gravity along -z: `new RAPIER.World({ x: 0, y: 0, z: -9.81 })`. */
  world: RapierWorld<Description, Collider>
  /** The Rapier module itself, once initialised (`await RAPIER.init()` for the compat build). */
  rapier: RapierModule<Description>
  /** Sets the ground colliders' friction, restitution or collision groups: `ground => ground.setFriction(0.9)`. */
  configureCollider?: (description: Description) => void
}

/** The parts of a Rapier `RigidBody` this uses. */
export interface RapierRigidBody {
  translation(): { x: number; y: number; z: number }
  setTranslation(translation: { x: number; y: number; z: number }, wakeUp: boolean): void
  setEnabled(enabled: boolean): void
}

/**
 * Gives a Rapier world the ground of a `GroundCollision`, as heightfield colliders. Pass the Rapier module you use:
 * this package does not depend on it.
 *
 * @example
 * ```ts
 * import * as RAPIER from '@dimforge/rapier3d-compat'
 * import { GroundCollision } from '@earthkit/physics'
 * import { RapierGround } from '@earthkit/physics/rapier'
 *
 * const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
 * const physics = new RapierGround({ world, rapier: RAPIER, configureCollider: ground => ground.setFriction(0.9) })
 * earth.addPlugin(new GroundCollision({ origin: [6.87, 45.92, 1040], physics }))
 * ```
 */
export class RapierGround<Description extends RapierColliderDescription, Collider> implements GroundPhysics<Collider> {
  protected readonly options: RapierGroundOptions<Description, Collider>

  constructor(options: RapierGroundOptions<Description, Collider>) {
    this.options = options
  }

  addPatch({ westMeters, southMeters, cellSizeMeters, cells, heightsMeters }: GroundPatch): Collider {
    const { world, rapier, configureCollider } = this.options
    const side = cells + 1
    const sizeMeters = cells * cellSizeMeters
    const heights = new Float32Array(side * side)

    // Rapier goes column by column from the west, each along its +z: from the north once upright.
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) heights[column * side + (cells - row)] = heightsMeters[row * side + column]!
    }

    // Without the flag, bodies catch on the edges between the ground's triangles as they slide.
    const flags = rapier.HeightFieldFlags.FIX_INTERNAL_EDGES
    const description = rapier.ColliderDesc.heightfield(cells, cells, heights, { x: sizeMeters, y: 1, z: sizeMeters }, flags)

    description.setTranslation(westMeters + sizeMeters / 2, southMeters + sizeMeters / 2, 0)
    description.setRotation(UPRIGHT)
    configureCollider?.(description)

    return world.createCollider(description)
  }

  removePatch(collider: Collider): void {
    this.options.world.removeCollider(collider, true)
  }
}

/**
 * A Rapier rigid body for `GroundCollision.track`: disabled while the ground under it is not loaded, and lifted when the
 * ground rises into it. Stop tracking a body before `world.removeRigidBody`.
 *
 * @example
 * ```ts
 * import * as RAPIER from '@dimforge/rapier3d-compat'
 * import type { GroundCollision } from '@earthkit/physics'
 * import { rapierBody } from '@earthkit/physics/rapier'
 *
 * declare const world: RAPIER.World
 * declare const ground: GroundCollision
 *
 * const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 5))
 * const untrack = ground.track(rapierBody(car), { radiusMeters: 60 })
 * // Later
 * untrack()
 * world.removeRigidBody(car)
 * ```
 */
export const rapierBody = (body: RapierRigidBody): GroundBody => ({
  readPosition: target => {
    const { x, y, z } = body.translation()

    target.set(x, y, z)
  },
  setHeld: held => body.setEnabled(!held),
  raise: upMeters => {
    const { x, y, z } = body.translation()

    body.setTranslation({ x, y, z: z + upMeters }, true)
  },
})
