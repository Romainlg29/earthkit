import type { GeographicTuple } from '@earthkit/globe'
import { useInstallPlugin, useInstance, useStableValue } from '@earthkit/globe/react'
import { createPortal } from '@react-three/fiber'
import { createContext, use, useImperativeHandle, useLayoutEffect, type ReactNode, type Ref } from 'react'

import { GroundCollision as GroundCollisionImpl, type GroundCollisionOptions, type TrackOptions } from '../GroundCollision.js'
import type { GroundBody } from '../groundPhysics.js'

const GroundCollisionContext = createContext<GroundCollisionImpl | null>(null)

/** The props of `<GroundCollision>`: a `GroundCollisionOptions` and the bodies' meshes. */
export interface GroundCollisionProps extends GroundCollisionOptions {
  /** The `GroundCollision` plugin, for `track` and `groundUpMeters` outside React. */
  ref?: Ref<GroundCollisionImpl>
  /** The bodies' meshes, in the physics world's frame: x east, y north, z up, metres from `origin`. */
  children?: ReactNode
}

/**
 * Makes the terrain solid for a physics engine, inside `<Earth>`: installs a `GroundCollision` while mounted, and places
 * its children in the physics world's frame. A child tracks its body with `useGroundBody`. `budgetMilliseconds` changes
 * live; a change of any other prop makes a new one.
 *
 * @example
 * ```tsx
 * import * as RAPIER from '@dimforge/rapier3d-compat'
 * import { RapierGround } from '@earthkit/physics/rapier'
 * import { GroundCollision } from '@earthkit/physics/react'
 * import type { ReactNode } from 'react'
 *
 * // Once Rapier is initialised (`await RAPIER.init()`)
 * const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
 * const physics = new RapierGround({ world, rapier: RAPIER })
 *
 * export const Playfield = ({ children }: { children: ReactNode }) => (
 *   <GroundCollision origin={[6.87, 45.92, 1040]} physics={physics}>
 *     {children}
 *   </GroundCollision>
 * )
 * ```
 */
export const GroundCollision = ({ ref, children, budgetMilliseconds = 1, ...options }: GroundCollisionProps) => {
  const { origin, physics, name, cellSizeMeters, patchCells, radiusMeters } = options
  // By value: an inline array makes a new world only when its numbers change.
  const stableOrigin: Readonly<GeographicTuple> = useStableValue(origin)
  const ground = useInstance(
    () => new GroundCollisionImpl({ origin: stableOrigin, physics, name, cellSizeMeters, patchCells, radiusMeters, budgetMilliseconds }),
    [stableOrigin, physics, name, cellSizeMeters, patchCells, radiusMeters],
  )

  useInstallPlugin(ground)
  useLayoutEffect(() => {
    ground.budgetMilliseconds = budgetMilliseconds
  }, [ground, budgetMilliseconds])
  useImperativeHandle(ref, () => ground, [ground])

  return <GroundCollisionContext value={ground}>{createPortal(children, ground.frame)}</GroundCollisionContext>
}

/**
 * The `GroundCollision` of the nearest `<GroundCollision>`, to read `groundUpMeters` or track bodies made outside React.
 *
 * @example
 * ```tsx
 * import { useGroundCollision } from '@earthkit/physics/react'
 *
 * export const useGroundUnder = (eastMeters: number, northMeters: number) => {
 *   const ground = useGroundCollision()
 *
 *   return () => ground.groundUpMeters(eastMeters, northMeters)
 * }
 * ```
 */
export const useGroundCollision = (): GroundCollisionImpl => {
  const ground = use(GroundCollisionContext)

  if (ground === null) throw new Error('useGroundCollision and useGroundBody must be called inside <GroundCollision>.')

  return ground
}

/**
 * Keeps the ground solid around a body while the component is mounted. Pass the same object across renders (make it with
 * the body), or null while there is none.
 *
 * @example
 * ```tsx
 * import type { RigidBody } from '@dimforge/rapier3d-compat'
 * import { rapierBody } from '@earthkit/physics/rapier'
 * import { useGroundBody } from '@earthkit/physics/react'
 * import { useMemo } from 'react'
 *
 * export const Crate = ({ rigidBody }: { rigidBody: RigidBody }) => {
 *   useGroundBody(useMemo(() => rapierBody(rigidBody), [rigidBody]), { radiusMeters: 40 })
 *   return null
 * }
 * ```
 */
export const useGroundBody = (body: GroundBody | null, { radiusMeters, clearanceMeters }: TrackOptions = {}): void => {
  const ground = useGroundCollision()

  useLayoutEffect(() => (body === null ? undefined : ground.track(body, { radiusMeters, clearanceMeters })), [ground, body, radiusMeters, clearanceMeters])
}
