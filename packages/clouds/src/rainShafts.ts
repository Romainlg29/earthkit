import type { Node } from 'three/webgpu'
import { type Atmosphere } from '@earthkit/globe'
import { Fn, If, Loop, dot, exp, float, length, max, min, mx_noise_float, saturate, select, smoothstep, sqrt, vec3, vec4 } from 'three/tsl'
import {
  CLOUD_ALBEDO,
  EARTH_RADIUS_KILOMETERS,
  UNLIT_BASE,
  type CloudViewNodes,
  diffuseTransmittance,
  lightOnTop,
  loopBound,
  shellCrossing,
} from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'

/** Samples along a ray under the base: the shafts are kilometres wide, so a few, dithered and rebuilt over frames, find them. */
const SHAFT_STEPS = 10
/** Where the rain ends without a ground, kilometres under the ellipsoid: below any ocean, which lies up to 107 m under it (south of India). */
const LOWEST_SEA_KILOMETERS = 0.11
/** A scene farther than this is the sky, kilometres. */
const SKY_KILOMETERS = 1e8
/** The cloud field is read this coarse under the base, kilometres a pixel: cells, not their small lumps, rain. */
const SHAFT_FOOTPRINT_KILOMETERS = 0.4
/** The streaks' width across, kilometres, and how much they stretch down the fall. */
const STREAK_KILOMETERS = 0.6
const STREAK_STRETCH = 6
/** A raining cell is thicker than the layer's mean cloud there: the light reaches its rain through this many times the depth. */
const RAINING_DEPTH_GAIN = 4
/** The most octaves of the clouds' noise the shafts read: cells, not lumps, rain, and each read is per step and pixel. */
const SHAFT_CLOUD_OCTAVES = 3
/** How much of a white diffuser's light the rain scatters back to the side: drops scatter mostly forward. */
const RAIN_SIDE_REFLECTANCE = 0.4

/**
 * What `rainShafts` reads for a pixel: the camera's nodes, the ray, how far the scene is along it, and the frame's dither.
 *
 * @internal
 */
export interface RainShaftRay {
  view: CloudViewNodes
  direction: Node<'vec3'>
  sceneKilometers: Node<'float'>
  jitter: Node<'float'>
  atmosphere: Atmosphere | null
  alongRay: ((distanceMeters: Node<'float'>, direction: Node<'vec3'>) => { transmittance: Node<'vec3'>; radiance: Node<'vec3'> }) | null
}

/**
 * The rain or snow falling under the layer's thickest cells along a pixel's ray, seen from below the base, premultiplied:
 * its light and opacity. Lit by what the cloud above lets through, so the shafts are grey under dark cores and paler at
 * the cells' edges; streaked down the fall, and weak rain evaporates before the ground. More: docs/spike/SPIKE.md,
 * "Clouds: rain shafts".
 *
 * @internal
 */
export const rainShafts = (shading: CloudShading, { view, direction, sceneKilometers, jitter, atmosphere, alongRay }: RainShaftRay): Node<'vec4'> => {
  const { cameraKilometers, scaledCameraBase, scaledOffsetBase, morphVisibility: visibility } = view

  return Fn(() => {
    const result = vec4(0).toVar()

    If(shading.showerExtinction.greaterThan(0).and(scaledOffsetBase.lessThan(0)).and(visibility.greaterThan(0)), () => {
      const base = shellCrossing(scaledCameraBase, scaledOffsetBase, direction.mul(shading.inverseBaseRadii))
      // Upwards it meets the base; downwards the ground, the scene.
      const reach = min(select(base.hits, base.far, float(shading.rainRangeKilometers)), shading.rainRangeKilometers)
      // Until the ground there has loaded, the lowest sea stands for it: carried on underground, the rain paled that part of the view.
      const groundOrBase = min(select(sceneKilometers.lessThan(SKY_KILOMETERS), sceneKilometers, seaLevelKilometers(shading, view, direction)), reach).toConst()
      const span = shading.rainySpan(cameraKilometers, direction, {
        start: float(0) as unknown as Node<'float'>,
        end: groundOrBase as unknown as Node<'float'>,
      })
      const start = span.start.toConst()
      const reachKilometers = max(span.end.sub(start), 0).toConst()
      const lit = shaftLight(shading, cameraKilometers, atmosphere)
      const transmittance = float(1).toVar()
      const radiance = vec3(0).toVar()
      const distance = float(0).toVar()
      const footprint = float(SHAFT_FOOTPRINT_KILOMETERS)
      // The weather changes mostly over hundreds of kilometres: read once, over the camera. The bands change over less: at every step.
      const overCamera = cameraKilometers.div(length(cameraKilometers.mul(shading.inverseRadii))).toConst()
      const weather = shading.layerCoverage(overCamera, shading.driftedPoint(overCamera), footprint).toConst()
      const octaves = Math.min(shading.cloudOctaves, SHAFT_CLOUD_OCTAVES)

      Loop(loopBound(SHAFT_STEPS), ({ i }) => {
        // Closer together near the camera, where the shafts are wide on the screen; far off the haze softens them.
        const share = float(i).add(jitter).div(SHAFT_STEPS).toConst()
        const along = start.add(reachKilometers.mul(share).mul(share)).toConst()
        const stride = reachKilometers.mul(share.mul(2 / SHAFT_STEPS)).toConst()
        const point = cameraKilometers.add(direction.mul(along)).toConst()
        // Straight up onto the base and the mid-height shell: close enough over a few kilometres of fall.
        const above = point.div(length(point.mul(shading.inverseBaseRadii))).toConst()
        const fall = saturate(length(above.sub(point)).div(shading.baseKilometers)).toConst()
        const middle = point.div(length(point.mul(shading.inverseRadii))).toConst()
        const coverage = shading.bandedCoverage(middle, weather).toConst() as unknown as Node<'float'>
        const { core, rain } = shading.rainAt(shading.driftedPoint(middle), coverage, footprint, octaves)
        // Across the streaks every `STREAK_KILOMETERS`, down the fall `STREAK_STRETCH` times slower.
        const fallKilometers = fall.mul(shading.baseKilometers)
        const up = above.normalize()
        const streak = mx_noise_float(above.div(STREAK_KILOMETERS).add(up.mul(fallKilometers.div(STREAK_KILOMETERS * STREAK_STRETCH))))
          .mul(0.5)
          .add(0.5)
        const streaks = smoothstep(0.2, 0.8, streak).mul(0.5).add(0.5)
        // Weak rain evaporates on the way down (virga); the cores reach the ground.
        const reaches = smoothstep(0, 0.35, rain.sub(fall.mul(0.5)))
        const stepDepth = shading.showerExtinction.mul(rain).mul(streaks).mul(reaches).mul(stride).toConst()
        const absorbed = transmittance.mul(float(1).sub(exp(stepDepth.negate()))).toConst()

        radiance.addAssign(lit.mul(diffuseTransmittance(core.mul(shading.maximumOpticalDepth).mul(RAINING_DEPTH_GAIN))).mul(absorbed))
        distance.addAssign(along.mul(absorbed))
        transmittance.mulAssign(exp(stepDepth.negate()))
      })

      const alpha = float(1).sub(transmittance).mul(visibility).toConst()
      const hazed = radiance.mul(visibility).toVar()

      If(alpha.greaterThan(0), () => {
        if (alongRay !== null) {
          // Hazed as a whole at its mean distance, as the volume is.
          const air = alongRay(distance.div(max(float(1).sub(transmittance), 1e-4)).mul(1000), direction)

          hazed.assign(hazed.mul(air.transmittance).add(air.radiance.mul(alpha)))
        }

        result.assign(vec4(hazed, alpha))
      })
    })

    return result
  })() as unknown as Node<'vec4'>
}

/** How far along a ray from under the base the lowest sea is, kilometres; past any shaft where the ray misses it, or from below it. */
const seaLevelKilometers = (shading: CloudShading, { cameraKilometers, scaledOffsetBase }: CloudViewNodes, direction: Node<'vec3'>): Node<'float'> => {
  // From the offset the CPU found in double precision: the camera's own position in 32 bits is off by half a metre.
  const heightKilometers = shading.baseKilometers
    .add(scaledOffsetBase.mul(EARTH_RADIUS_KILOMETERS / 2))
    .add(LOWEST_SEA_KILOMETERS)
    .toConst()
  const fall = dot(direction, cameraKilometers.mul(shading.inverseSquaredRadii).normalize()).negate().toConst()
  const discriminant = fall
    .mul(fall)
    .sub(heightKilometers.mul(2 / EARTH_RADIUS_KILOMETERS))
    .toConst()
  const meets = fall.greaterThan(0).and(discriminant.greaterThan(0)).and(heightKilometers.greaterThan(0))

  return select(meets, heightKilometers.mul(2).div(fall.add(sqrt(max(discriminant, 0)))), float(SKY_KILOMETERS)) as unknown as Node<'float'>
}

/** The light falling on the rain from the base above the camera, before the cloud there dims it: grey without an atmosphere. */
const shaftLight = (shading: CloudShading, cameraKilometers: Node<'vec3'>, atmosphere: Atmosphere | null): Node<'vec3'> => {
  if (atmosphere === null) return vec3(UNLIT_BASE) as unknown as Node<'vec3'>

  const point = cameraKilometers.div(length(cameraKilometers.mul(shading.inverseBaseRadii))).toConst()
  const up = point.mul(shading.inverseSquaredRadii).normalize().toConst()
  const { sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(point, up, { overcast: false })
  const irradiance = sun
    .mul(lightOnTop(dot(up, shading.sunDirection)))
    .add(moon.mul(lightOnTop(dot(up, atmosphere.context.nightSky.moonDirection))))
    .add(sky)

  return irradiance.mul((CLOUD_ALBEDO * RAIN_SIDE_REFLECTANCE) / Math.PI).toConst() as unknown as Node<'vec3'>
}
