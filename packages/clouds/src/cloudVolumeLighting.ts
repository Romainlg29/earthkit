import type { Node } from 'three/webgpu'
import { type Atmosphere } from '@earthkit/globe'
/** The light scattered many times at an optical depth into the cloud, octave by octave, with each octave's phase. */
import {
  CLOUD_ALBEDO,
  CUMULUS_INSIDE_REACH_KILOMETERS,
  DEEP_LIGHT_DEPTH_SCALE,
  HEAPED_BASE_SKY_SHARE,
  HEAPED_DEEPEST_SHADE,
  HEAPED_EDGE_KILOMETERS,
  HEAPED_SKY_DENSITY,
  HEAPED_LIGHT_JITTER,
  HEAPED_OPAQUE_LIGHT_DEPTH,
  LIGHT_STEPS,
  MULTIPLE_SCATTERING_OCTAVES,
  REMAINING_SCATTERING_DEPTH_SCALE,
  REMAINING_SCATTERING_SHARE,
  UNLIT_VOLUME_SKY,
  UNLIT_VOLUME_SUN,
  VOLUME_BASE_SKY_SHARE,
  VOLUME_EXTINCTION_SCALE,
  VOLUME_FAINTEST_STEP,
  VOLUME_GROUND_ALBEDO,
  lightStepStartKilometers,
  VOLUME_LOWEST_LIGHT_COSINE,
  VOLUME_OPAQUE_LIGHT_DEPTH,
  VOLUME_POWDER_DENSITY_SCALE,
  VOLUME_SKY_DEPTH_SCALE,
  cloudPhase,
  diffuseLightInside,
} from './cloudNodes.js'
import type { CloudFlashes } from './cloudFlashes.js'
import type { CloudShading } from './cloudShading.js'
import { If, dot, exp, float, max, mix, saturate, smoothstep, vec3 } from 'three/tsl'
import { type LitVolumeColumn, type VolumeColumn, type VolumeLights, type VolumeMarch } from './cloudMarchTypes.js'

const scatteredLight = (opticalDepth: Node<'float'>, phases: Node<'float'>[]): Node<'float'> => {
  let sum: Node<'float'> = float(0)

  MULTIPLE_SCATTERING_OCTAVES.forEach(({ share, depthScale }, index) => {
    sum = sum.add(exp(opticalDepth.mul(-depthScale)).mul(phases[index]!.mul(share))) as unknown as Node<'float'>
  })

  // The orders past the octaves, together: about isotropic, and deep into the cloud.
  return sum.add(exp(opticalDepth.mul(-REMAINING_SCATTERING_DEPTH_SCALE)).mul(REMAINING_SCATTERING_SHARE / (4 * Math.PI))) as unknown as Node<'float'>
}

/** What lights the inside of a deck: the light on its top, the cloud over the point and how dense, and how much a cumulus it is. */
interface DeepLight {
  onTop: Node<'vec3'>
  aboveKilometers: Node<'float'>
  meanExtinction: Node<'float'>
  cumulusShare: Node<'float'>
}

/**
 * The light in the volumetric clouds: the sun, the Moon and the sky over a ray, the cloud between a step and the sun,
 * and the light a step scatters towards the camera.
 *
 * @internal
 */
export class CloudVolumeLighting {
  protected readonly shading: CloudShading
  /** The flashes that light the volume, once there is one (`Clouds.createFlash`): built into the shader from then on. */
  flashes: CloudFlashes | null = null

  constructor(shading: CloudShading) {
    this.shading = shading
  }

  /** The sun, the Moon and the sky at the ray's middle, and how each lights and scatters along the ray. */
  volumeLights(atmosphere: Atmosphere | null, middle: Node<'vec3'>, up: Node<'vec3'>, direction: Node<'vec3'>): VolumeLights {
    let moon: Node<'vec3'>, moonDirection: Node<'vec3'>, sky: Node<'vec3'>, sun: Node<'vec3'>, sunDirection: Node<'vec3'>

    if (atmosphere !== null) {
      ;({ sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(middle, up, { overcast: false }))
      sunDirection = this.shading.sunDirection
      moonDirection = atmosphere.context.nightSky.moonDirection
    } else {
      // Without an atmosphere, white light from overhead, as on a map.
      sun = vec3(UNLIT_VOLUME_SUN)
      sky = vec3(UNLIT_VOLUME_SKY)
      moon = vec3(0)
      sunDirection = up
      moonDirection = up
    }

    // Whether the sun and the Moon light the clouds at all (the same over the screen, so the branches cost nothing).
    const sunLit = dot(sun, vec3(1)).greaterThan(0).toConst()
    const moonLit = dot(moon, vec3(1)).greaterThan(0).toConst()
    const sunCosine = max(dot(up, sunDirection), VOLUME_LOWEST_LIGHT_COSINE).toConst()
    const moonCosine = max(dot(up, moonDirection), VOLUME_LOWEST_LIGHT_COSINE).toConst()
    const sunScatteringCosine = dot(direction, sunDirection).toConst()
    const moonScatteringCosine = dot(direction, moonDirection).toConst()
    // Each octave of the light scattered many times: a weaker share, through a thinner cloud, less forward.
    const sunPhases = MULTIPLE_SCATTERING_OCTAVES.map(({ asymmetryScale }) => cloudPhase(sunScatteringCosine, asymmetryScale).toConst())
    const moonPhases = MULTIPLE_SCATTERING_OCTAVES.map(({ asymmetryScale }) => cloudPhase(moonScatteringCosine, asymmetryScale).toConst())

    return {
      sun,
      sky,
      moon,
      sunDirection,
      moonDirection,
      sunLit,
      moonLit,
      sunCosine,
      moonCosine,
      sunScatteringCosine,
      moonScatteringCosine,
      sunPhases,
      moonPhases,
    } as unknown as VolumeLights
  }

  /** The cloud between a step and the sun, as optical depth: a few steps towards it through the lumps, by day and when the step shows. */
  sunDepth(
    march: Pick<VolumeMarch, 'jitter' | 'lights' | 'sunDrifted' | 'sunRise' | 'textures'>,
    column: VolumeColumn,
    absorbed: Node<'float'>,
  ): Node<'float'> {
    const { textures, sunRise, sunDrifted, jitter } = march
    const { sunLit } = march.lights
    const { height, envelope, columnExtinction, noisePoint, footprintKilometers } = column

    const sunDepth = float(0).toVar()
    const heaped = this.shading.heapedShare(envelope).toConst()
    // Each pixel reads its own point of each step in a heaped cloud: the same one drew the steps' ends as edges in the shade.
    const along = mix(float(0.5), jitter, heaped.mul(HEAPED_LIGHT_JITTER)).toConst()
    const opaqueDepth = mix(float(VOLUME_OPAQUE_LIGHT_DEPTH), float(HEAPED_OPAQUE_LIGHT_DEPTH), heaped).toConst()

    If(sunLit.and(absorbed.greaterThan(VOLUME_FAINTEST_STEP)), () => {
      for (let index = 0; index < LIGHT_STEPS; index++) {
        const near = lightStepStartKilometers(index)
        const far = lightStepStartKilometers(index + 1)
        const readKilometers = along
          .mul(far - near)
          .add(near)
          .toConst()
        const lightHeight = height.add(sunRise.mul(readKilometers)).toConst()

        If(lightHeight.greaterThan(0).and(lightHeight.lessThan(envelope.top)).and(sunDepth.mul(columnExtinction).lessThan(opaqueDepth)), () => {
          sunDepth.addAssign(
            saturate(
              this.shading.cloudAt(
                textures,
                { noisePoint: noisePoint.add(sunDrifted.mul(readKilometers)), height: lightHeight, footprintKilometers },
                envelope,
              ),
            ).mul(far - near),
          )
        })
      }
    })
    sunDepth.mulAssign(columnExtinction)

    return sunDepth as unknown as Node<'float'>
  }

  /** The sun, the Moon, the sky and the ground's light a step scatters, with the cloud above it at the clouds' mean density. */
  inScatteredLight(march: Pick<VolumeMarch, 'lights' | 'up'>, column: LitVolumeColumn, density: Node<'float'>, sunDepth: Node<'float'>): Node<'vec3'> {
    const { up, lights } = march
    const { sun, sky, moon, sunDirection, moonDirection, sunLit, moonLit } = lights
    const { height, envelope, columnExtinction } = column
    // 0 for stratus and stratocumulus, 1 for cumulus.
    const cumulusShare = saturate(envelope.heaping.mul(2).sub(1)).toConst()
    const aboveKilometers = envelope.top.sub(height).mul(this.shading.thicknessKilometers)
    // Past the steps, the clouds' mean density under their cover: a low light crosses the gaps between them.
    const meanExtinction = columnExtinction.mul(this.shading.meanDensity(envelope))
    // The whole path at the mean density, on top of the steps: counting their reach twice deepens the shade of thick
    // cloud under a low sun, which the remainder's calibration assumes (docs/spike/SPIKE.md, "Clouds: the volume's light").
    const rest = float(0).toVar()

    If(sunLit, () => {
      rest.assign(this.shading.lightPath(column, this.shading.driftedPoint(sunDirection), aboveKilometers as unknown as Node<'float'>, lights.sunCosine))
    })
    // The mean at the far layer's density near the tops, so they stay as white, and at the volume's deep inside, where
    // the denser column above dims the sun more (docs/spike/SPIKE.md, "Clouds: dense volume").
    const depthShare = float(1).sub(saturate(height.div(envelope.top)))
    const restExtinction = meanExtinction.mul(mix(float(1 / VOLUME_EXTINCTION_SCALE), float(1), depthShare.mul(depthShare))).toConst()

    const heaped = this.shading.heapedShare(envelope).toConst()

    // A single cloud's steps cross all of it, so nothing is added to them: its sunlit side stays white and its far side shades.
    sunDepth.addAssign(rest.mul(restExtinction).mul(float(1).sub(heaped)))
    sunDepth.divAssign(sunDepth.mul(heaped).div(HEAPED_DEEPEST_SHADE).add(1))
    const skyShare = this.skyShare(column, aboveKilometers as unknown as Node<'float'>, meanExtinction as unknown as Node<'float'>)
    // Beer-powder (Schneider 2015): darker thin edges and creases turned from the light, as a share of its mean over a
    // rounded top; the forward lobe hides it. Why: docs/spike/SPIKE.md, "Clouds: beer-powder".
    const powder = float(1)
      .sub(exp(density.mul(-VOLUME_POWDER_DENSITY_SCALE)))
      .div(this.shading.powderMean)
      .toConst()
    const powderFor = (scatteringCosine: Node<'float'>): Node<'float'> =>
      mix(float(1), powder, saturate(scatteringCosine.mul(-0.5).add(0.5))) as unknown as Node<'float'>
    // The ground lights the bases from below with the sun and sky it reflects (Hillaire 2016), dimmed by the cloud
    // under the point: what keeps a thick cloud's base grey rather than the sky's blue.
    const groundShare = exp(height.mul(this.shading.thicknessKilometers).mul(meanExtinction).mul(-VOLUME_SKY_DEPTH_SCALE)).mul(VOLUME_GROUND_ALBEDO / Math.PI)
    const onTop = sun
      .mul(max(dot(up, sunDirection), 0))
      .add(sky)
      .toConst()
    const inScattered = sun
      .mul(scatteredLight(sunDepth, lights.sunPhases).mul(powderFor(lights.sunScatteringCosine)))
      .add(sky.mul(skyShare.mul(1 / Math.PI)))
      .add(onTop.mul(groundShare))
      .toVar()

    If(moonLit, () => {
      const moonDepth = this.shading
        .lightPath(column, this.shading.driftedPoint(moonDirection), aboveKilometers as unknown as Node<'float'>, lights.moonCosine)
        .mul(restExtinction)
        .toConst() as unknown as Node<'float'>

      inScattered.addAssign(moon.mul(scatteredLight(moonDepth, lights.moonPhases).mul(powderFor(lights.moonScatteringCosine))))
    })
    inScattered.addAssign(
      this.deepLight(column, {
        onTop: onTop.add(moon.mul(max(dot(up, moonDirection), 0))),
        aboveKilometers,
        meanExtinction,
        cumulusShare,
      } as unknown as DeepLight),
    )
    inScattered.mulAssign(column.creases.mul(CLOUD_ALBEDO))

    return inScattered as unknown as Node<'vec3'>
  }

  /** The sky lights the tops more than the bases, and less deep inside the cloud. */
  protected skyShare(
    { envelope, height, depth, columnExtinction }: LitVolumeColumn,
    aboveKilometers: Node<'float'>,
    meanExtinction: Node<'float'>,
  ): Node<'float'> {
    const heaped = this.shading.heapedShare(envelope).toConst()
    // Through the column above in a sheet, by the way out of a single cloud.
    const sheetDepth = this.shading.skyPath(envelope, aboveKilometers).mul(meanExtinction)
    const heapedDepth = depth.mul(HEAPED_EDGE_KILOMETERS * HEAPED_SKY_DENSITY).mul(columnExtinction)
    const dimming = exp(mix(sheetDepth, heapedDepth, heaped).mul(-VOLUME_SKY_DEPTH_SCALE))
    const baseShare = mix(float(VOLUME_BASE_SKY_SHARE), float(HEAPED_BASE_SKY_SHARE), heaped)

    return mix(baseShare, float(1), saturate(height.div(envelope.top))).mul(dimming) as unknown as Node<'float'>
  }

  /** The light that diffuses down through a deck to a step deep inside it. */
  protected deepLight(column: LitVolumeColumn, { onTop, aboveKilometers, meanExtinction, cumulusShare }: DeepLight): Node<'vec3'> {
    const deep = vec3(0).toVar()
    const { height, envelope } = column
    // The octaves and the skylight fade out some twenty optical depths in, which left the inside of a deck black and
    // its base dim: the light that diffuses down through it adds to them. Less near its top, whose relief they set, and in
    // cumulus only a few hundred metres around the camera, all that shows from inside one (docs/spike/SPIKE.md, "Clouds: inside a deck").
    const insideCumulus = exp(column.distance.div(-CUMULUS_INSIDE_REACH_KILOMETERS)).toConst()

    If(max(float(1).sub(cumulusShare), insideCumulus).greaterThan(0.01), () => {
      const depthAbove = aboveKilometers.mul(meanExtinction).toConst()
      const depthBelow = height.mul(this.shading.thicknessKilometers).mul(meanExtinction)
      const underTop = float(1)
        .sub(exp(depthAbove.mul(-DEEP_LIGHT_DEPTH_SCALE)))
        .toConst()
      // Between the lumps of a stratocumulus deck, its upper part is seen from above: the light keeps to the lower one.
      const underLumps = mix(float(1), float(1).sub(smoothstep(0.2, 0.8, height.div(envelope.top))), envelope.lumpiness)
      const deepShare = underTop.mul(underTop).mul(mix(underLumps, insideCumulus, cumulusShare))
      const inside = diffuseLightInside(depthAbove, depthBelow as unknown as Node<'float'>).mul(deepShare)

      deep.assign(onTop.mul(inside))
    })

    return deep as unknown as Node<'vec3'>
  }
}
