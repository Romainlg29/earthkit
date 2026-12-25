import type { Node } from 'three/webgpu'
import { If, float, max, mix, select } from 'three/tsl'
import { VOLUME_CLOUD_OCTAVES } from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'

/** Reads of the noise over the widest of its finest octave's cells: between them, a straight line is off by 1 % of its spread (RMS). */
const NOISE_READS_PER_CELL = 6

/**
 * The layer's cloud noise along a ray of the volume's march (`cloudNoiseValue`, over `VOLUME_CLOUD_OCTAVES`), for steps
 * that mostly move forward: read every so often and mixed between, never more than once a step. Why:
 * docs/spike/SPIKE.md, "Clouds: the cloud noise along a ray".
 *
 * @internal
 */
export const cloudNoiseAlongRay = (
  shading: CloudShading,
  { cameraKilometers, direction, start }: CloudRaySpan,
): ((distanceKilometers: Node<'float'>, footprintKilometers: Node<'float'>) => Node<'float'>) => {
  const spacing = shading.cloudSizeKilometers.div(2 ** (VOLUME_CLOUD_OCTAVES - 1) * NOISE_READS_PER_CELL).toConst()
  // The stretch of the ray held, from its near read to its far one. Two spacings before the start: the first step reads its own point.
  const nearDistance = start.sub(spacing.mul(2)).toVar()
  const nearValue = float(0).toVar()
  const farDistance = nearDistance.toVar()
  const farValue = float(0).toVar()

  return (distanceKilometers, footprintKilometers) => {
    const behind = distanceKilometers.lessThan(nearDistance).toConst()

    If(behind.or(distanceKilometers.greaterThan(farDistance)), () => {
      const nextDistance = farDistance.add(spacing).toConst()
      // Past the next read or stepped back before the stretch: a new one, from the step's own point alone.
      const jumps = behind.or(distanceKilometers.greaterThan(nextDistance)).toConst()
      const readDistance = select(jumps, distanceKilometers, nextDistance).toConst() as unknown as Node<'float'>
      const drifted = shading.driftedPoint(cameraKilometers.add(direction.mul(readDistance)) as unknown as Node<'vec3'>)
      const { value } = shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES)
      const readValue = value.toConst()

      nearDistance.assign(select(jumps, readDistance, farDistance))
      nearValue.assign(select(jumps, readValue, farValue))
      farDistance.assign(readDistance)
      farValue.assign(readValue)
    })

    const share = distanceKilometers.sub(nearDistance).div(max(farDistance.sub(nearDistance), 1e-6))

    return mix(nearValue, farValue, share).toConst() as unknown as Node<'float'>
  }
}
