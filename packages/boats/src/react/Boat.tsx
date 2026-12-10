import { useInstance, useInstallPlugin, useStableValue } from '@earthkit/globe/react'
import { useWater } from '@earthkit/water/react'
import { createPortal } from '@react-three/fiber'
import { createContext, useImperativeHandle, useLayoutEffect, type ReactNode, type Ref } from 'react'

import { Boat as BoatImpl, type BoatOptions } from '../Boat.js'
import { BOAT_BLOCK_COEFFICIENT, boatResponseSeconds } from '../hull/hullModel.js'

/** The `Boat` of the nearest `<Boat>`, for its parts (`<BoatWake>`, `<BoatSpray>`). */
export const BoatContext = createContext<BoatImpl | null>(null)

/**
 * The props of `<Boat>`: a `BoatOptions` without its sea (taken from the `<Water>` around it) and without `wake` and `spray` (the parts `<BoatWake>` and `<BoatSpray>` switch them on).
 */
export interface BoatProps extends Omit<BoatOptions, 'water' | 'wake' | 'spray'> {
  /** The `Boat` plugin, for `boat.state` in a frame callback or `setCourse` outside React. */
  ref?: Ref<BoatImpl>
  /** Its model, in the hull's frame: x starboard, y forward, z up, metres, the keel at 0. It heaves, pitches and rolls. Its parts (`<BoatWake>`, `<BoatSpray>`) go here too. */
  children?: ReactNode
}

/**
 * A boat on the sea of the nearest `<Water>` (from `@earthkit/water/react`), inside `<Earth>`: makes a `Boat` plugin and
 * installs it while mounted. It moves on its own at `speedMetersPerSecond` and `rateOfTurnDegreesPerSecond` and floats on the
 * waves; its children are its model, and its parts make the rest: `<BoatWake>` its wake and foam trail, `<BoatSpray>` its
 * spray. A change of `position` or `headingDegrees` puts it there; a change of speed, rate of turn
 * or hull applies as it goes, and a prop left out goes back to its default. `name` is read once.
 *
 * @example
 * import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
 * import { Boat, BoatSpray, BoatWake } from '@earthkit/boats/react'
 * import type { Object3D } from 'three'
 *
 * declare const model: Object3D
 *
 * const View = () => (
 *   <Water preset="breeze">
 *     <WaterWaves />
 *     <WaterWaveMesh />
 *     <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} position={[0.19, 49.7]} speedMetersPerSecond={6}>
 *       <BoatWake />
 *       <BoatSpray />
 *       <primitive object={model} />
 *     </Boat>
 *   </Water>
 * )
 */
export const Boat = ({ ref, children, ...options }: BoatProps) => {
  const water = useWater()
  const {
    position,
    headingDegrees,
    speedMetersPerSecond,
    rateOfTurnDegreesPerSecond,
    lengthMeters,
    beamMeters,
    draftMeters,
    blockCoefficient,
    responseSeconds,
  } = options
  // Options are read here once; the effects below follow their changes. The parts switch the wake and the spray on.
  // By value: an inline array puts the boat back only when its numbers change.
  const stablePosition = useStableValue(position)
  const boat = useInstance(() => new BoatImpl({ water, ...options, wake: false, spray: false }), [water])

  useInstallPlugin(boat)
  useLayoutEffect(() => {
    boat.setPosition({ position: stablePosition, headingDegrees })
  }, [boat, stablePosition, headingDegrees])
  useLayoutEffect(() => {
    boat.setCourse({ speedMetersPerSecond: speedMetersPerSecond ?? 0, rateOfTurnDegreesPerSecond: rateOfTurnDegreesPerSecond ?? 0 })
  }, [boat, speedMetersPerSecond, rateOfTurnDegreesPerSecond])
  useLayoutEffect(() => {
    // A prop left out goes back to its default.
    boat.setShape({
      lengthMeters,
      beamMeters,
      draftMeters,
      blockCoefficient: blockCoefficient ?? BOAT_BLOCK_COEFFICIENT,
      responseSeconds: responseSeconds ?? boatResponseSeconds(lengthMeters),
    })
  }, [boat, lengthMeters, beamMeters, draftMeters, blockCoefficient, responseSeconds])
  useImperativeHandle(ref, () => boat, [boat])

  return <BoatContext value={boat}>{createPortal(children, boat.hull)}</BoatContext>
}
