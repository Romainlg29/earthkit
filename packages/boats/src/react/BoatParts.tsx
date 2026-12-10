import { use, useLayoutEffect } from 'react'

import type { Boat } from '../Boat.js'
import { BoatContext } from './Boat.js'

const useBoat = (part: string): Boat => {
  const boat = use(BoatContext)

  if (boat === null) throw new Error(`<${part}> must sit inside <Boat>.`)

  return boat
}

/**
 * Makes the boat press the water (the wake) and whiten it (the stern's trail, the bow's breaking). On while mounted; the
 * sea shows it on the wave mesh (`<WaterWaveMesh>`).
 *
 * @example
 * import { Boat, BoatWake } from '@earthkit/boats/react'
 *
 * const View = () => (
 *   <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} position={[0.19, 49.7]}>
 *     <BoatWake />
 *   </Boat>
 * )
 */
export const BoatWake = (): null => {
  const boat = useBoat('BoatWake')

  useLayoutEffect(() => {
    boat.setShape({ wake: true })

    return () => boat.setShape({ wake: false })
  }, [boat])

  return null
}

/**
 * Makes the boat throw spray: a sheet off each bow once its bow wave breaks (past a Froude number of 0.25), and a burst when
 * the bow slams into a wave (under way, over 1 m/s), drifting with the sea's wind. On while mounted; mounting it compiles its
 * shaders in the background instead of reloading anything.
 *
 * @example
 * import { Boat, BoatSpray } from '@earthkit/boats/react'
 *
 * const View = () => (
 *   <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} position={[0.19, 49.7]}>
 *     <BoatSpray />
 *   </Boat>
 * )
 */
export const BoatSpray = (): null => {
  const boat = useBoat('BoatSpray')

  useLayoutEffect(() => {
    boat.setShape({ spray: true })

    return () => boat.setShape({ spray: false })
  }, [boat])

  return null
}
