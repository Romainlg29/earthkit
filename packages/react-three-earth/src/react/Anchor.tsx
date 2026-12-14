import { createPortal } from '@react-three/fiber'
import { useImperativeHandle, useLayoutEffect, useMemo, type ReactNode, type Ref } from 'react'

import { Anchor as AnchorImpl } from '../core/Anchor.js'
import type { GeographicTuple } from '../core/geographicTuple.js'
import { AnchorContext, type AnchorPlacement } from './anchorContext.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'

/**
 * Where an `<Anchor>` stands: its position and heading, and a ref to the vanilla `Anchor`.
 */
export interface AnchorProps {
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`, compared by value, so an inline array is fine. */
  position: GeographicTuple
  /** Turns the frame clockwise from north, seen from above. Default: 0 (x east, y north, z up). */
  headingDegrees?: number
  /** Your three.js objects, in the anchor's east-north-up frame in metres. `useAnchorDrag` works inside. */
  children?: ReactNode
  ref?: Ref<AnchorImpl>
}

/**
 * A place on the earth for three.js children: x east, y north, z up, in metres. It keeps them on their spot through
 * the globe-to-map morph, like terrain. Place it anywhere inside `<Earth>`.
 * @example
 * ```tsx
 * import { Anchor } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Anchor position={[138.73, 35.36, 3776]}>
 *     <mesh>
 *       <sphereGeometry args={[100]} />
 *       <meshStandardMaterial color="orange" />
 *     </mesh>
 *   </Anchor>
 * )
 * ```
 */
export const Anchor = ({ position, headingDegrees = 0, children, ref }: AnchorProps) => {
  const earth = useEarth()
  const [longitudeDegrees, latitudeDegrees, heightMeters = 0] = position
  const anchor = useInstance(() => new AnchorImpl([longitudeDegrees, latitudeDegrees, heightMeters], { headingDegrees }), [])

  useImperativeHandle(ref, () => anchor, [anchor])

  useLayoutEffect(() => {
    earth.trackAnchor(anchor)
    earth.add(anchor)

    return () => void earth.remove(anchor)
  }, [earth, anchor])
  useLayoutEffect(() => {
    anchor.setPosition([longitudeDegrees, latitudeDegrees, heightMeters], headingDegrees)
    anchor.update(earth.view)
    earth.requestFrame()
  }, [earth, anchor, longitudeDegrees, latitudeDegrees, heightMeters, headingDegrees])

  const placement = useMemo<AnchorPlacement>(
    () => ({
      element: null,
      // Where the anchor is now, so a grab off its origin does not jump.
      get screenPosition() {
        return earth.camera.project(anchor.geographicPosition)
      },
      position: () => [anchor.geographicPosition[0], anchor.geographicPosition[1]],
      moveTo: (longitude, latitude) => {
        anchor.setPosition([longitude, latitude, anchor.geographicPosition[2]])
        anchor.update(earth.view)
        earth.requestFrame()
      },
    }),
    [earth, anchor],
  )

  return createPortal(<AnchorContext value={placement}>{children}</AnchorContext>, anchor)
}
