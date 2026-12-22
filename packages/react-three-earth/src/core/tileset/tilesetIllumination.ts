import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Vector3 } from 'three'

import type { SunAndSkyIlluminance } from '../../atmosphere/AtmosphereIlluminance.js'
import type { Atmosphere } from '../Atmosphere.js'

const up = new Vector3()
const illuminance: SunAndSkyIlluminance = { sun: new Vector3(), sky: new Vector3(), skyAvailable: false }

/**
 * The light a matte white surface facing up sends back at an ECEF point, as the atmosphere lights the terrain there.
 * White without an atmosphere: colours are then drawn as they are. For what no light of the scene reaches.
 *
 * @hot
 */
export const tilesetIllumination = (atmosphere: Atmosphere | null, position: Vector3, target: Vector3): Vector3 => {
  if (atmosphere === null) return target.set(1, 1, 1)

  const { sun, sky } = atmosphere.getSunAndSkyIlluminance(position, illuminance)
  const cosine = Math.max(WGS84_ELLIPSOID.getPositionToNormal(position, up).dot(atmosphere.sunDirectionECEF), 0)

  return target
    .copy(sun)
    .multiplyScalar(cosine)
    .add(sky)
    .multiplyScalar(1 / Math.PI)
}
