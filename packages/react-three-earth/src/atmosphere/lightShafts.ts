import { abs, exp, float, Loop, max, min, mix, select, smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { interleavedGradientNoise } from '../core/screenNodes.js'
import type { AtmosphereCameraNodes, AtmosphereContext } from './AtmosphereContext.js'
import type { SunShadowMap } from './SunShadowMap.js'

/** How far along a ray the haze is tested against the sun shadows for light shafts. */
const LIGHT_SHAFT_RANGE_KILOMETERS = 40
/** Samples per pixel of the light shafts. */
const LIGHT_SHAFT_SAMPLES = 12
/** Share of the haze's light that comes straight from the sun (single scattering), the part a shadow takes away. */
const LIGHT_SHAFT_SINGLE_SCATTERING_SHARE = 0.75

/** A ray through the haze: from the camera, along a world direction, over a distance. */
interface LightShaftRay {
  cameraNodes: AtmosphereCameraNodes
  worldDirection: Node<'vec3'>
  distanceKilometers: Node<'float'>
}

/**
 * The share of the sky's sunlight along a ray that the sun shadows leave (light shafts): the air within
 * `LIGHT_SHAFT_RANGE_KILOMETERS`, sampled at `LIGHT_SHAFT_SAMPLES` jittered points weighted by how much it scatters (haze
 * and molecules, each by its own scale height), sees the sun through the shadows (under clouds: dark bands between
 * bright ones, converging on the sun). The air beyond the range counts as in the sun. Only the single scattering is
 * shadowed (`LIGHT_SHAFT_SINGLE_SCATTERING_SHARE`): the light the sky scatters again still reaches the shade. Fades out
 * as the sun sets at the camera, so moonlight is never shadowed by the sun's shadows. 1 without shadows.
 */
export const getHazeLitShare = (context: AtmosphereContext, shadowMap: SunShadowMap, ray: LightShaftRay): Node<'float'> => {
  const { cameraNodes, worldDirection, distanceKilometers } = ray
  const { model, sunDirection } = context
  const { parameters } = model
  // The haze's from uniforms (`AtmosphereModel.updateHaze`), so a new haze compiles nothing.
  const hazeScaleHeight = model.mieScaleHeightKilometers
  const moleculeScaleHeight = parameters.rayleighScaleHeightMeters / 1000
  // Green-channel scattering at the ground: how much each kind of air contributes per kilometre.
  const hazeScattering = model.mieScatteringPerKilometer.y
  const moleculeScattering = parameters.rayleighScatteringPerMeter.y * 1000
  const range = min(distanceKilometers, LIGHT_SHAFT_RANGE_KILOMETERS).toConst()
  const step = range.div(LIGHT_SHAFT_SAMPLES).toConst()
  const up = context.ellipsoidNormal(cameraNodes.positionKilometers).toConst()
  const cameraAltitude = cameraNodes.atmospherePosition.length().sub(model.bottomRadiusKilometers).toConst()
  const climb = worldDirection.dot(up).toConst()
  // A different offset per pixel turns the samples' banding into fine grain.
  const jitter = interleavedGradientNoise().toConst()
  const altitudeAt = (distance: Node<'float'>) =>
    max(cameraAltitude.add(climb.mul(distance)).add(distance.mul(distance).div(2 * model.bottomRadiusKilometers)), 0)
  const scatteringAt = (altitude: Node<'float'>) =>
    exp(altitude.negate().div(hazeScaleHeight))
      .mul(hazeScattering)
      .add(exp(altitude.div(-moleculeScaleHeight)).mul(moleculeScattering))
  // The mean of exp(-altitude / scale height) between two altitudes, exact for an altitude linear along the way.
  const meanDensity = (from: Node<'float'>, to: Node<'float'>, scaleHeight: Node<'float'> | number) => {
    const fromHeights = from.div(scaleHeight).toConst()
    const toHeights = to.div(scaleHeight).toConst()

    return select(
      abs(toHeights.sub(fromHeights)).lessThan(1e-3),
      exp(fromHeights.add(toHeights).mul(-0.5)),
      exp(fromHeights.negate()).sub(exp(toHeights.negate())).div(toHeights.sub(fromHeights)),
    )
  }
  const lit = float(0).toVar()
  const total = float(0).toVar()

  Loop(LIGHT_SHAFT_SAMPLES, ({ i }) => {
    const distance = float(i).add(jitter).mul(step).toConst()
    const weight = scatteringAt(altitudeAt(distance)).mul(step).toConst()
    const transmittance = shadowMap.transmittance(cameraNodes.positionKilometers.add(worldDirection.mul(distance)), altitudeAt(distance))

    lit.addAssign(weight.mul(transmittance))
    total.addAssign(weight)
  })
  // The air beyond the range, in the sun, up to the end of the ray or the top of the atmosphere.
  const beyond = max(distanceKilometers.sub(range), 0)
  const tailLength = min(beyond, float(model.topRadiusKilometers - model.bottomRadiusKilometers).div(max(abs(climb), 0.02)))
  const rangeAltitude = altitudeAt(range).toConst()
  const tailAltitude = altitudeAt(range.add(tailLength)).toConst()
  const tail = meanDensity(rangeAltitude, tailAltitude, hazeScaleHeight)
    .mul(hazeScattering)
    .add(meanDensity(rangeAltitude, tailAltitude, moleculeScaleHeight).mul(moleculeScattering))
    .mul(tailLength)
  const weights = total.add(tail).toConst()
  const visibility = select(weights.greaterThan(1e-9), lit.add(tail).div(max(weights, 1e-9)), float(1))
  // The sun's shadows shade sunlight only: none once the sun has set at the camera.
  const sunUp = smoothstep(-0.02, 0.02, up.dot(sunDirection))

  return mix(float(1), visibility, sunUp.mul(LIGHT_SHAFT_SINGLE_SCATTERING_SHARE))
}
