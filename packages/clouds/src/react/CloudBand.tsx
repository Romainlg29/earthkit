import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { useEarth } from '@earthkit/globe/react'
import { use, useLayoutEffect, useRef } from 'react'

import { CLOUD_BAND_DEFAULTS, type CloudBand as CloudBandImpl, type CloudBandShape } from '../cloudBands.js'
import { StormClouds } from '../storms/StormClouds.js'
import { CloudsContext } from './context.js'

/** The props of `<CloudBand>`: a place on its line, and the fields of a `CloudBand`. */
export interface CloudBandProps extends Partial<CloudBandShape> {
  /** A point of the line it lies along, longitude and latitude in degrees. */
  position: [longitudeDegrees: number, latitudeDegrees: number]
}

/**
 * A strip of the globe where the enclosing `<Clouds>` has a cover of its own, as a front's clouds or the clearing behind one:
 * a `CloudBand` while mounted, following its props. To move one every frame, use `clouds.createBand()`.
 *
 * @example
 * import { CloudBand, Clouds } from '@earthkit/clouds/react'
 *
 * // Overcast for 300 km east of a line that runs north and south through Paris.
 * const View = () => (
 *   <Clouds coverage={0.2}>
 *     <CloudBand position={[2.35, 48.85]} headingDegrees={90} endMeters={300_000} coverage={0.95} />
 *   </Clouds>
 * )
 */
export const CloudBand = ({ position, ...shape }: CloudBandProps): null => {
  const clouds = use(CloudsContext)
  const earth = useEarth()
  const bandRef = useRef<CloudBandImpl | null>(null)

  if (clouds === null || clouds instanceof StormClouds) throw new Error('<CloudBand> must sit inside <Clouds>.')

  useLayoutEffect(() => {
    const band = clouds.createBand()

    bandRef.current = band

    return () => {
      band.dispose()
      earth.requestFrame()
    }
  }, [clouds, earth])

  const key = JSON.stringify([position, shape])

  useLayoutEffect(() => {
    const band = bandRef.current!
    const place = [0, 0, 0]
    const given = Object.fromEntries(Object.entries(shape).filter(([, value]) => value !== undefined))

    geodeticToEarthCentered((position[0] * Math.PI) / 180, (position[1] * Math.PI) / 180, 0, place)
    band.position.fromArray(place)
    Object.assign(band, CLOUD_BAND_DEFAULTS, given)
    earth.requestFrame()
    // oxlint-disable-next-line react/exhaustive-deps -- `key` is the props by value: the objects are new at each render.
  }, [clouds, earth, key])

  return null
}
