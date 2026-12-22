import type { Node } from 'three/webgpu'
import { loopBound } from './cloudNodes.js'
import { Break, If, Loop, float, max, select } from 'three/tsl'
import { VOLUME_CLOUD_OCTAVES } from './cloudNodes.js'
import { type CloudRaySpan, type CloudShading } from './cloudShading.js'

/** Reads of the noise over the widest of its finest octave's cells: between them, a straight line is off by 1 % of its spread (RMS). */
const NOISE_READS_PER_CELL = 6

/**
 * The layer's cloud noise along a ray of the volume's march, for steps that move forward: read every so often and mixed
 * between, as its finest octave is kilometres wide and a step is about a hundred metres. Asked for a distance a step or
 * two before the last one (the march steps back into a cloud), it carries the line on. Why: docs/spike/SPIKE.md,
 * "Clouds: striding through clear air".
 *
 * @internal
 */
export const cloudNoiseAlongRay = (
  shading: CloudShading,
  { cameraKilometers, direction, start, pixelPerKilometer }: CloudRaySpan,
): ((distanceKilometers: Node<'float'>) => Node<'float'>) => {
  const spacing = shading.cloudSizeKilometers.div(2 ** (VOLUME_CLOUD_OCTAVES - 1) * NOISE_READS_PER_CELL).toConst()
  const nearDistance = float(0).toVar()
  const nearValue = float(0).toVar()
  // A spacing before the start, so that the first read is at the start itself.
  const farDistance = start.sub(spacing).toVar()
  const farValue = float(0).toVar()

  return distanceKilometers => {
    // Two reads at the ray's first step and past a stride longer than the spacing; none, most often.
    Loop(loopBound(2), ({ i }) => {
      If(farDistance.greaterThanEqual(distanceKilometers), () => {
        Break()
      })
      const next = farDistance.add(spacing)
      // A constant before the noise, whose own loop counts with an `i` that shadows this one.
      const readDistance = select(i.equal(0), next, max(next, distanceKilometers)).toConst() as unknown as Node<'float'>
      const drifted = shading.driftedPoint(cameraKilometers.add(direction.mul(readDistance)) as unknown as Node<'vec3'>)

      nearDistance.assign(farDistance)
      nearValue.assign(farValue)
      farDistance.assign(readDistance)
      farValue.assign(shading.cloudNoiseValue(drifted, readDistance.mul(pixelPerKilometer) as unknown as Node<'float'>, VOLUME_CLOUD_OCTAVES).value)
    })

    return nearValue
      .add(farValue.sub(nearValue).mul(distanceKilometers.sub(nearDistance).div(max(farDistance.sub(nearDistance), 1e-6))))
      .toConst() as unknown as Node<'float'>
  }
}
