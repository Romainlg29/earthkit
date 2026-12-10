import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import type { Water } from '@earthkit/water'
import { createPortal } from '@react-three/fiber'
import { useImperativeHandle, useLayoutEffect, type ReactNode, type Ref } from 'react'

import { Boat as BoatImpl, type BoatOptions } from '../Boat.js'
import { BOAT_BLOCK_COEFFICIENT, boatResponseSeconds } from '../hull/hullModel.js'

export interface BoatProps extends Omit<BoatOptions, 'water'> {
  /** The sea it floats on: the `<Water>`'s ref. Nothing shows until it is set. */
  water: Water | null
  /** The `Boat` plugin, for `boat.state` in a frame callback or `setCourse` outside React. */
  ref?: Ref<BoatImpl>
  /** Its model, in the hull's frame: x starboard, y forward, z up, metres, the keel at 0. It heaves, pitches and rolls. */
  children?: ReactNode
}

/**
 * A boat on an `@earthkit/water` sea, inside `<Earth>`: installs a `Boat` plugin while mounted. It moves on its own at
 * `speedMetersPerSecond` and `rateOfTurnDegreesPerSecond`, floats on the waves and makes its wake and foam trail; its
 * children are its model. A change of `longitudeDegrees`, `latitudeDegrees` or `headingDegrees` puts it there; a change
 * of speed, rate of turn or hull applies as it goes, and a prop left out goes back to its default. `name` is read once.
 *
 * ```tsx
 * const [water, setWater] = useState<WaterImpl | null>(null)
 * <Water ref={setWater} preset="breeze" />
 * <Boat water={water} lengthMeters={12} beamMeters={4} draftMeters={0.6} longitudeDegrees={0.19} latitudeDegrees={49.7} speedMetersPerSecond={6}>
 *   <primitive object={model} />
 * </Boat>
 * ```
 */
export const Boat = ({ water, ref, children, ...options }: BoatProps) => {
  if (water === null) return null
  return (
    <InstalledBoat water={water} ref={ref} {...options}>
      {children}
    </InstalledBoat>
  )
}

const InstalledBoat = ({ water, ref, children, ...options }: BoatProps & { water: Water }) => {
  const { longitudeDegrees, latitudeDegrees, headingDegrees, speedMetersPerSecond, rateOfTurnDegreesPerSecond, lengthMeters, beamMeters, draftMeters, blockCoefficient, responseSeconds, wake, spray } = options
  // Options are read here once; the effects below follow their changes.
  const boat = useInstance(() => new BoatImpl({ water, ...options }), [water])
  useInstallPlugin(boat)
  useLayoutEffect(() => {
    boat.setPosition({ longitudeDegrees, latitudeDegrees, headingDegrees })
  }, [boat, longitudeDegrees, latitudeDegrees, headingDegrees])
  useLayoutEffect(() => {
    boat.setCourse({ speedMetersPerSecond: speedMetersPerSecond ?? 0, rateOfTurnDegreesPerSecond: rateOfTurnDegreesPerSecond ?? 0 })
  }, [boat, speedMetersPerSecond, rateOfTurnDegreesPerSecond])
  useLayoutEffect(() => {
    // A prop left out goes back to its default.
    boat.setShape({ lengthMeters, beamMeters, draftMeters, blockCoefficient: blockCoefficient ?? BOAT_BLOCK_COEFFICIENT, responseSeconds: responseSeconds ?? boatResponseSeconds(lengthMeters), wake: wake ?? true, spray: spray ?? true })
  }, [boat, lengthMeters, beamMeters, draftMeters, blockCoefficient, responseSeconds, wake, spray])
  useImperativeHandle(ref, () => boat, [boat])
  return createPortal(children, boat.hull)
}
