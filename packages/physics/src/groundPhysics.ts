import type { Vector3 } from 'three'

import type { GroundPatch } from './GroundPatch.js'

/**
 * A physics engine, as `GroundCollision` drives it: it adds and removes fixed colliders for patches of ground.
 * `RapierGround` (`@earthkit/physics/rapier`) is one; write yours for another engine (cannon-es, Jolt).
 *
 * @example
 * ```ts
 * import type { GroundPhysics } from '@earthkit/physics'
 *
 * declare const engine: { addHeightfield(heights: Float32Array, side: number): number; remove(identifier: number): void }
 *
 * const physics: GroundPhysics<number> = {
 *   addPatch: patch => engine.addHeightfield(patch.heightsMeters, patch.cells + 1),
 *   removePatch: collider => engine.remove(collider),
 * }
 * ```
 */
export interface GroundPhysics<Collider = unknown> {
  /** Adds a fixed collider for the patch and returns it. Copy `heightsMeters` if the engine keeps it. */
  addPatch(patch: GroundPatch): Collider
  /** Removes a collider `addPatch` returned, waking the bodies that lay on it. */
  removePatch(collider: Collider): void
}

/**
 * A moving body the ground follows. `rapierBody` makes one from a Rapier rigid body.
 *
 * @example
 * ```ts
 * import type { GroundBody } from '@earthkit/physics'
 * import type { Vector3 } from 'three'
 *
 * declare const crate: { position: Vector3; frozen: boolean }
 *
 * const body: GroundBody = {
 *   readPosition: target => target.copy(crate.position),
 *   setHeld: held => (crate.frozen = held),
 *   raise: upMeters => (crate.position.z += upMeters),
 * }
 * ```
 */
export interface GroundBody {
  /** Writes its position in the local frame (x east, y north, z up, metres) into `target`. Called every frame. */
  readPosition(target: Vector3): void
  /** Freezes the body while the ground under it is not loaded (`true`), then lets it go. Without it, the body falls through. */
  setHeld?(held: boolean): void
  /** Lifts the body when finer terrain or an edit raised the ground into it. Without it, the engine has to push it out. */
  raise?(upMeters: number): void
}
