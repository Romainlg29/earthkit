import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection } from '@earthkit/globe/nodes'
import type { Camera } from 'three'
import { exp, float, Fn, If, Loop, max, min, mix, screenSize, screenUV, uniform } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { CloudMarch } from './cloudMarch.js'
import type { VolumeSampling } from './cloudMarchTypes.js'
import { cloudNoiseAlongRay } from './cloudNoiseAlongRay.js'
import type { CloudViewNodes } from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import type { CloudRaySpan } from './cloudShadingTypes.js'
import { cloudNoiseTextures } from './noise.js'

/**
 * The share of the light from a point that the clouds in front of it let through, 0 to 1: give the distance from the
 * camera to the point, metres. The ray is the rendered pixel's, which only a fragment shader knows: in a vertex shader, or for
 * another ray, give its unit direction too (ECEF axes).
 */
export type CloudTransmittanceAlongRay = (distanceMeters: Node<'float'>, worldDirection?: Node<'vec3'>) => Node<'float'>

/** Options of `Clouds.createTransmittanceAlongRay`. */
export interface CloudTransmittanceOptions {
  /**
   * How many times the clouds are read along the ray, 1 to 64. The default, 6, suits an effect within a few hundred metres;
   * farther, keep the distance over `steps` under the size of a cloud, or whole clouds are missed between two reads.
   */
  steps?: number
}

/** What `createTransmittanceAlongRay` reads of its clouds. */
interface TransmittanceClouds {
  readonly march: CloudMarch
  readonly shading: CloudShading
  readonly view: CloudViewNodes
}

/** A ray to a point behind some of the clouds. */
interface TransmittanceRay {
  readonly direction: Node<'vec3'>
  readonly distanceKilometers: Node<'float'>
  readonly pixelPerKilometer: Node<'float'>
  readonly steps: number
}

/** The clouds' transmittance to a ray's point over even steps, found as `CloudMarch.marchVolume` finds them. */
const marchTransmittance = (
  { march, shading, view }: TransmittanceClouds,
  { direction, distanceKilometers, pixelPerKilometer, steps }: TransmittanceRay,
): Node<'float'> => {
  const opticalDepth = float(0).toVar()
  const slab = shading.slabSegment(view, direction)
  const cloudy = shading.cloudySpan(view.cameraKilometers, direction, {
    start: max(slab.enter, 0).toConst() as unknown as Node<'float'>,
    // Over the near stretch alone: a few even steps over the volume's whole reach would miss the clouds nearby.
    end: min(min(slab.leave, distanceKilometers), min(shading.volumeRangeKilometers, shading.nearStretchKilometers)).toConst() as unknown as Node<'float'>,
  })
  const start = cloudy.start.toConst()
  const end = cloudy.end.toConst()

  If(slab.hits.and(end.greaterThan(start)), () => {
    const span = { cameraKilometers: view.cameraKilometers, direction, start, end, pixelPerKilometer } as unknown as CloudRaySpan
    const textures = cloudNoiseTextures()
    const share = float(0.5 / steps).toVar()
    const ray: VolumeSampling = {
      cameraKilometers: view.cameraKilometers,
      direction,
      start: start as unknown as Node<'float'>,
      pixelPerKilometer,
      coverageAlong: shading.weatherAlongRay(span),
      heapingAlong: shading.heapingAlongRay(span),
      noiseAlong: cloudNoiseAlongRay(shading, span),
      length: end.sub(start).toConst() as unknown as Node<'float'>,
      nearShare: float(1) as unknown as Node<'float'>,
      farStepKilometers: float(0) as unknown as Node<'float'>,
      share: share as unknown as Node<'float'>,
      shareStep: float(1 / steps) as unknown as Node<'float'>,
      part: float(1) as unknown as Node<'float'>,
    }

    Loop(steps, () => {
      const sample = march.volumeSample(ray)

      If(sample.inColumn.greaterThan(0), () => {
        const column = march.columnAt(sample)
        const lumps = shading.cloudAt(textures, column, sample.envelope).toConst() as unknown as Node<'float'>

        If(lumps.greaterThan(0), () => {
          opticalDepth.addAssign(march.erodedDensity({ textures }, column, lumps).density.mul(column.columnExtinction).mul(sample.step))
        })
      })
      share.addAssign(1 / steps)
    })
  })

  return exp(opticalDepth.negate()) as unknown as Node<'float'>
}

/**
 * `Clouds.createTransmittanceAlongRay`, for `clouds` seen from `camera`.
 *
 * @internal
 */
export const createTransmittanceAlongRay = (
  clouds: TransmittanceClouds,
  camera: Camera,
  { steps = 6 }: CloudTransmittanceOptions,
): CloudTransmittanceAlongRay => {
  if (!Number.isInteger(steps) || steps < 1 || steps > 64) {
    throw new Error(`Clouds: createTransmittanceAlongRay needs \`steps\` as a whole number from 1 to 64, got ${String(steps)}.`)
  }

  const { shading, view } = clouds
  const { projectionMatrixInverse, worldMatrix } = createScreenCameraNodes(camera)
  const focal = uniform(1).onRenderUpdate(() => camera.projectionMatrix.elements[5])

  return (distanceMeters, worldDirection) =>
    Fn(() => {
      const transmittance = float(1).toVar()

      If(
        shading.installed
          .greaterThan(0)
          .and(view.visibility.greaterThan(0))
          .and(shading.coverage.greaterThan(0))
          .and(shading.volumeRangeKilometers.greaterThan(0)),
        () => {
          const direction = (worldDirection ?? viewToWorldDirection(screenViewDirection(screenUV, projectionMatrixInverse), worldMatrix)).toConst()
          const pixelPerKilometer = float(2).div(focal.mul(screenSize.y)).toConst()
          const distanceKilometers = float(distanceMeters).div(1000).toConst()
          const ray = { direction, distanceKilometers, pixelPerKilometer, steps } as unknown as TransmittanceRay

          transmittance.assign(mix(float(1), marchTransmittance(clouds, ray), view.visibility))
        },
      )

      return transmittance
    })() as unknown as Node<'float'>
}
