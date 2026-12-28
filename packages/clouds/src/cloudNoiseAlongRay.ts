import type { Node } from 'three/webgpu'
import { Break, If, Loop, clamp, float, max, mix, saturate, select } from 'three/tsl'
import { VOLUME_CLOUD_OCTAVES, loopBound } from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'

/** Reads of the noise over the widest of its finest octave's cells: between them, a straight line is off by 1 % of its spread (RMS). */
const NOISE_READS_PER_CELL = 6

type ReadAlongRay = (distanceKilometers: Node<'float'>, footprintKilometers: Node<'float'>) => Node<'float'>

/**
 * A field along a ray of the volume's march, for steps that mostly move forward: read (`read`, at a distance) every `spacing`
 * kilometres and mixed between, never more than once a step. Why: docs/spike/SPIKE.md, "Clouds: the cloud noise along a ray".
 */
const readAlongRay = (start: Node<'float'>, spacing: Node<'float'>, read: ReadAlongRay): ReadAlongRay => {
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
      const readValue = read(readDistance, footprintKilometers).toConst()

      nearDistance.assign(select(jumps, readDistance, farDistance))
      nearValue.assign(select(jumps, readValue, farValue))
      farDistance.assign(readDistance)
      farValue.assign(readValue)
    })

    const share = distanceKilometers.sub(nearDistance).div(max(farDistance.sub(nearDistance), 1e-6))

    return mix(nearValue, farValue, share).toConst() as unknown as Node<'float'>
  }
}

/**
 * The layer's cloud noise along a ray of the volume's march (`cloudNoiseValue`, over `VOLUME_CLOUD_OCTAVES`).
 *
 * @internal
 */
export const cloudNoiseAlongRay = (shading: CloudShading, { cameraKilometers, direction, start }: CloudRaySpan): ReadAlongRay => {
  const spacing = shading.cloudSizeKilometers.div(2 ** (VOLUME_CLOUD_OCTAVES - 1) * NOISE_READS_PER_CELL).toConst()

  return readAlongRay(start, spacing as unknown as Node<'float'>, (distanceKilometers, footprintKilometers) => {
    const drifted = shading.driftedPoint(cameraKilometers.add(direction.mul(distanceKilometers)) as unknown as Node<'vec3'>)

    return shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value
  })
}

/**
 * A field that changes slowly over the globe along a ray from `start` to `end`: read at both ends and halfway, and mixed between.
 *
 * @internal
 */
export const slowFieldAlongRay = (
  shading: CloudShading,
  { cameraKilometers, direction, start, end, pixelPerKilometer, readOnceKilometers, longestGapKilometers }: CloudRaySpan,
  sample: (point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>) => Node<'float'>,
): ((distanceKilometers: Node<'float'>) => Node<'float'>) => {
  const sampleAt = (distanceKilometers: Node<'float'>): Node<'float'> => {
    const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()

    return sample(point, shading.driftedPoint(point), distanceKilometers.mul(pixelPerKilometer)).toConst() as unknown as Node<'float'>
  }

  if (longestGapKilometers !== undefined) {
    const along = readAlongRay(start, clamp(end.sub(start).mul(0.5), 1e-3, longestGapKilometers).toConst() as unknown as Node<'float'>, sampleAt)

    return distanceKilometers => along(distanceKilometers, distanceKilometers)
  }

  // The three reads in a loop in the shader rather than three copies: shader compilers inline every noise call, and
  // each read is a fractal noise or two.
  const first = float(0).toVar()
  const middle = float(0).toVar()
  const last = float(0).toVar()
  const halfway = start.add(end).mul(0.5).toConst()
  const nearest = readOnceKilometers === undefined ? start : select(end.sub(start).lessThan(readOnceKilometers), halfway, start).toConst()

  Loop(loopBound(3), ({ i }) => {
    // A constant before the reads: their own noise loops count with an `i` of their own, which would shadow this one.
    const distanceKilometers = select(i.equal(0), nearest, select(i.equal(1), halfway, end)).toConst() as unknown as Node<'float'>
    const value = sampleAt(distanceKilometers).toConst()

    If(i.equal(0), () => {
      first.assign(value)
      if (readOnceKilometers !== undefined) {
        If(end.sub(start).lessThan(readOnceKilometers), () => {
          middle.assign(value)
          last.assign(value)
          Break()
        })
      }
    })
      .ElseIf(i.equal(1), () => {
        middle.assign(value)
      })
      .Else(() => {
        last.assign(value)
      })
  })
  const inverseLength = float(1)
    .div(max(end.sub(start), 1e-6))
    .toConst()

  return distanceKilometers => {
    // 0 to 2 along the ray: the first half mixes the first two reads, the second half the last two.
    const along = saturate(distanceKilometers.sub(start).mul(inverseLength)).mul(2).toConst()

    return select(along.lessThan(1), mix(first, middle, along), mix(middle, last, along.sub(1))) as unknown as Node<'float'>
  }
}
