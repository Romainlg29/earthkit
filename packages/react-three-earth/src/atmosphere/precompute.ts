// Ported to TSL from Eric Bruneton's "Precomputed Atmospheric Scattering: a New Implementation" (2017), functions.glsl
// (Compute*), https://github.com/ebruneton/precomputed_atmospheric_scattering. Copyright (c) 2017 Eric Bruneton, BSD
// 3-Clause, notice in THIRD_PARTY_NOTICES.md. Each function builds one lookup-texture pass's body, run once per texel.

import type { Texture } from 'three'
import { bool, cos, float, If, Loop, max, select, sin, sqrt, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import type { AtmosphereModel, ScatteringCoordinates } from './AtmosphereModel.js'

type FloatNode = Node<'float'>
type Vec2Node = Node<'vec2'>
type Vec3Node = Node<'vec3'>

/** Scattering of the previous order, read when computing the next one. */
export interface PreviousOrderTextures {
  /** Single Rayleigh scattering, without phase function (order 1). */
  singleRayleigh: Texture
  /** Single Mie scattering, without phase function (order 1). */
  singleMie: Texture
  /** Multiple scattering of the previous order, phase functions applied (orders 2 and up). */
  multiple: Texture
}

/** Trapezoidal rule weight of sample `index` out of `sampleCount + 1`. */
const trapezoidWeight = (index: Node<'int'>, sampleCount: number): FloatNode => {
  return select(index.equal(0).or(index.equal(sampleCount)), float(0.5), float(1))
}

export const computeTransmittanceTexel = (model: AtmosphereModel, fragmentCoordinate: Vec2Node): Vec3Node => {
  const size = model.parameters.textureSizesTexels.transmittance
  const { radius, viewZenithCosine } = model.radiusAndCosineFromTransmittanceTextureUv(fragmentCoordinate.div(vec2(size.x, size.y)))

  return model.computeTransmittanceToTopAtmosphereBoundary(radius, viewZenithCosine)
}

/** Sun irradiance on the ground, averaged over the sun disk when it straddles the horizon. */
export const computeDirectIrradianceTexel = (model: AtmosphereModel, transmittance: Texture, fragmentCoordinate: Vec2Node): Vec3Node => {
  const size = model.parameters.textureSizesTexels.irradiance
  const { radius, sunZenithCosine } = model.radiusAndSunCosineFromIrradianceTextureUv(fragmentCoordinate.div(vec2(size.x, size.y)))
  const alpha = model.parameters.sunAngularRadiusRadians
  const averageCosine = select(
    sunZenithCosine.lessThan(-alpha),
    float(0),
    select(
      sunZenithCosine.greaterThan(alpha),
      sunZenithCosine,
      sunZenithCosine
        .add(alpha)
        .pow2()
        .div(4 * alpha),
    ),
  )

  return model.solarIrradianceWattsPerSquareMeterNanometer
    .mul(model.getTransmittanceToTopAtmosphereBoundary(transmittance, radius, sunZenithCosine))
    .mul(averageCosine)
}

/**
 * Single Rayleigh and Mie scattering along a view ray, without phase functions. With a multiple-scattering table
 * (`computeMultipleScatteringTableTexel`), the light scattered more than once along the ray too, added to Rayleigh's
 * divided by its phase function (as Bruneton stores the higher orders, which lookups multiply back).
 */
export const computeSingleScattering = (
  model: AtmosphereModel,
  transmittance: Texture,
  { radius, viewZenithCosine, sunZenithCosine, viewSunCosine, rayIntersectsGround }: ScatteringCoordinates,
  multipleScatteringTable?: Texture,
): { rayleigh: Vec3Node; mie: Vec3Node } => {
  const sampleCount = 50
  const stepLength = model.distanceToNearestAtmosphereBoundary(radius, viewZenithCosine, rayIntersectsGround).div(sampleCount).toConst()
  const rayleighSum = vec3(0).toVar()
  const mieSum = vec3(0).toVar()
  const multipleSum = vec3(0).toVar()

  Loop({ start: 0, end: sampleCount, type: 'int', condition: '<=' }, ({ i }) => {
    const distance = float(i).mul(stepLength).toConst()
    const sampleRadius = model.radiusAlongRay(radius, viewZenithCosine, distance).toConst()
    const sampleSunCosine = model.clampCosine(radius.mul(sunZenithCosine).add(distance.mul(viewSunCosine)).div(sampleRadius)).toConst()
    const viewTransmittance = model.getTransmittance(transmittance, { radius, viewZenithCosine, distance, rayIntersectsGround }).toConst()
    const pathTransmittance = viewTransmittance
      .mul(model.getTransmittanceToSun(transmittance, sampleRadius, sampleSunCosine))
      .mul(trapezoidWeight(i, sampleCount))
      .toConst()
    const altitude = sampleRadius.sub(model.bottomRadiusKilometers).toConst()

    rayleighSum.addAssign(pathTransmittance.mul(model.rayleighDensity(altitude)))
    mieSum.addAssign(pathTransmittance.mul(model.mieDensity(altitude)))
    if (multipleScatteringTable !== undefined) {
      const scattering = getScatteringCoefficient(model, altitude)
      const transfer = getMultipleScatteringTransfer(model, multipleScatteringTable, sampleRadius, sampleSunCosine)

      multipleSum.addAssign(viewTransmittance.mul(scattering).mul(transfer).mul(trapezoidWeight(i, sampleCount)))
    }
  })
  const rayleigh = rayleighSum.mul(stepLength).mul(model.solarIrradianceWattsPerSquareMeterNanometer).mul(model.rayleighScatteringPerKilometer)

  return {
    rayleigh:
      multipleScatteringTable === undefined
        ? rayleigh
        : rayleigh.add(multipleSum.mul(stepLength).mul(model.solarIrradianceWattsPerSquareMeterNanometer).div(model.rayleighPhaseFunction(viewSunCosine))),
    mie: mieSum.mul(stepLength).mul(model.solarIrradianceWattsPerSquareMeterNanometer).mul(model.mieScatteringPerKilometer),
  }
}

/** Texels along each side of the multiple-scattering table: the sun's zenith cosine across, the altitude down. */
export const MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS = 32
/** Directions sampled around each point of the table, per side of a grid uniform over the sphere (8 × 8). */
const MULTIPLE_SCATTERING_DIRECTIONS_PER_SIDE = 8
/** Steps along each of those directions. */
const MULTIPLE_SCATTERING_STEPS = 20

/** The light scattered per kilometre at an altitude, by the air and the aerosols together (per unit of light). */
const getScatteringCoefficient = (model: AtmosphereModel, altitude: FloatNode): Vec3Node => {
  return model.rayleighScatteringPerKilometer.mul(model.rayleighDensity(altitude)).add(model.mieScatteringPerKilometer.mul(model.mieDensity(altitude)))
}

/** One texel of the multiple-scattering table being built: its point, the sun, and the sums over directions. */
interface TableTexel {
  model: AtmosphereModel
  transmittance: Texture
  radius: FloatNode
  sunZenithCosine: FloatNode
  sunDirection: Vec3Node
  secondOrder: Vec3Node
  transfer: Vec3Node
}

/** One zenith band's ray from a table texel. */
interface TableRay {
  cosTheta: FloatNode
  sinTheta: FloatNode
  hitsGround: Node<'bool'>
  length: FloatNode
  stepLength: FloatNode
}

/** Marches one direction: the single scattering it gathers (`light`) and the share of isotropic light it scatters back. */
const marchTableDirection = (texel: TableTexel, ray: TableRay, viewSunCosine: FloatNode): { light: Vec3Node; scattered: Vec3Node } => {
  const { model, transmittance, radius, sunZenithCosine } = texel
  const { cosTheta, hitsGround, stepLength } = ray
  const light = vec3(0).toVar()
  const scattered = vec3(0).toVar()
  const startTransmittance = vec3(1).toVar()

  Loop({ start: 0, end: MULTIPLE_SCATTERING_STEPS, type: 'int' }, ({ i }) => {
    const distance = float(i).add(0.5).mul(stepLength).toConst()
    const sampleRadius = model.radiusAlongRay(radius, cosTheta, distance).toConst()
    const altitude = sampleRadius.sub(model.bottomRadiusKilometers).toConst()
    const sampleSunCosine = model.clampCosine(radius.mul(sunZenithCosine).add(distance.mul(viewSunCosine)).div(sampleRadius))
    const endTransmittance = model
      .getTransmittance(transmittance, { radius, viewZenithCosine: cosTheta, distance: float(i).add(1).mul(stepLength), rayIntersectsGround: hitsGround })
      .toConst()
    // ∫ T σs over the step, at most the light the step takes out of the ray.
    const weighted = getScatteringCoefficient(model, altitude)
      .div(model.getExtinctionCoefficient(altitude).max(1e-9))
      .mul(startTransmittance.sub(endTransmittance).max(0))
      .toConst()

    light.addAssign(weighted.mul(model.getTransmittanceToSun(transmittance, sampleRadius, sampleSunCosine)))
    scattered.addAssign(weighted)
    startTransmittance.assign(endTransmittance)
  })

  return { light, scattered }
}

/** The sunlit ground a direction meets, reflected as a Lambertian surface (0 for directions that miss it). */
const tableGroundLight = (texel: TableTexel, ray: TableRay, viewSunCosine: FloatNode): Vec3Node => {
  const { model, transmittance, radius, sunZenithCosine } = texel
  const { cosTheta, hitsGround, length } = ray
  const fromGround = vec3(0).toVar()

  If(hitsGround, () => {
    const groundSunCosine = model.clampCosine(radius.mul(sunZenithCosine).add(length.mul(viewSunCosine)).div(model.bottomRadiusKilometers)).toConst()

    fromGround.assign(
      model
        .getTransmittance(transmittance, { radius, viewZenithCosine: cosTheta, distance: length, rayIntersectsGround: hitsGround })
        .mul(model.getTransmittanceToSun(transmittance, float(model.bottomRadiusKilometers), groundSunCosine))
        .mul(max(groundSunCosine, 0))
        .mul(model.groundAlbedo)
        .mul(1 / Math.PI),
    )
  })

  return fromGround
}

/** Adds one zenith band's directions, equal steps in azimuth, to the texel's sums. */
const gatherTableBand = (texel: TableTexel, zenithIndex: Node<'int'>): void => {
  const { model, radius } = texel
  const side = MULTIPLE_SCATTERING_DIRECTIONS_PER_SIDE
  // Equal-area bands in the zenith cosine, equal steps in azimuth: uniform over the sphere.
  const cosTheta = float(1)
    .sub(
      float(zenithIndex)
        .add(0.5)
        .mul(2 / side),
    )
    .toConst()
  const sinTheta = sqrt(max(float(1).sub(cosTheta.pow2()), 0)).toConst()
  const hitsGround = model.rayIntersectsGround(radius, cosTheta).toConst()
  const length = model.distanceToNearestAtmosphereBoundary(radius, cosTheta, hitsGround).toConst()
  const ray: TableRay = { cosTheta, sinTheta, hitsGround, length, stepLength: length.div(MULTIPLE_SCATTERING_STEPS).toConst() }

  Loop({ start: 0, end: side, type: 'int' }, ({ i: azimuthIndex }) => {
    const phi = float(azimuthIndex)
      .add(0.5)
      .mul((2 * Math.PI) / side)
      .toConst()
    const direction = vec3(cos(phi).mul(sinTheta), sin(phi).mul(sinTheta), cosTheta)
    const viewSunCosine = direction.dot(texel.sunDirection).toConst()
    const { light, scattered } = marchTableDirection(texel, ray, viewSunCosine)
    // Isotropic phase function for the single scattering.
    const fromAir = light.mul(1 / (4 * Math.PI))
    const fromGround = tableGroundLight(texel, ray, viewSunCosine)

    texel.secondOrder.addAssign(fromAir.add(fromGround))
    texel.transfer.addAssign(scattered)
  })
}

/**
 * One texel of Hillaire's multiple-scattering table (2020, section 5.5): the light scattered more than once arriving at
 * a point, per unit of scattering coefficient and of sunlight, from all orders at once. The second order is gathered over
 * 64 directions and the higher orders follow as a geometric series, `L₂ / (1 − f)`. By day within about a percent of the
 * iterated orders, at a small fraction of their cost. Details: docs/spike/SPIKE.md, "Multiple scattering".
 */
export const computeMultipleScatteringTableTexel = (model: AtmosphereModel, transmittance: Texture, fragmentCoordinate: Vec2Node): Vec3Node => {
  const size = MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS
  // Texel centres sit at the ends of each range (as `getMultipleScatteringTransfer` reads them).
  const unit = fragmentCoordinate
    .sub(0.5)
    .div(size - 1)
    .clamp(0, 1)
    .toConst()
  const sunZenithCosine = unit.x.mul(2).sub(1).toConst()
  const radius = float(model.bottomRadiusKilometers)
    .add(unit.y.mul(model.topRadiusKilometers - model.bottomRadiusKilometers))
    .max(model.bottomRadiusKilometers + 1e-3)
    .toConst()
  const sunDirection = vec3(sqrt(max(float(1).sub(sunZenithCosine.pow2()), 0)), 0, sunZenithCosine).toConst()
  const side = MULTIPLE_SCATTERING_DIRECTIONS_PER_SIDE
  const secondOrder = vec3(0).toVar()
  const transfer = vec3(0).toVar()
  const texel: TableTexel = { model, transmittance, radius, sunZenithCosine, sunDirection, secondOrder, transfer }

  Loop({ start: 0, end: side, type: 'int' }, ({ i: zenithIndex }) => {
    gatherTableBand(texel, zenithIndex)
  })
  // Means over the sphere, each direction weighted by the isotropic phase function (1 / 4π over 4π steradians).
  const count = side * side

  return secondOrder.div(count).div(vec3(1).sub(transfer.div(count)).max(1e-3))
}

/**
 * The multiple-scattering table's value at a point (light per unit of scattering coefficient and of sunlight), filtered.
 *
 * @param table The table, `MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS` square.
 */
export const getMultipleScatteringTransfer = (model: AtmosphereModel, table: Texture, radius: FloatNode, sunZenithCosine: FloatNode): Vec3Node => {
  const size = MULTIPLE_SCATTERING_TABLE_SIZE_TEXELS
  const altitudeUnit = radius
    .sub(model.bottomRadiusKilometers)
    .div(model.topRadiusKilometers - model.bottomRadiusKilometers)
    .clamp(0, 1)
  const unit = vec2(sunZenithCosine.mul(0.5).add(0.5), altitudeUnit)
  const uv = unit
    .mul(size - 1)
    .add(0.5)
    .div(size)

  return model.sampleBilinear(table, uv, { x: size, y: size }).rgb
}

/** Scattered radiance of a given order arriving from a direction, phase functions applied. */
export const getScatteringOfOrder = (model: AtmosphereModel, textures: PreviousOrderTextures, coordinates: ScatteringCoordinates, order: number): Vec3Node => {
  if (order === 1) {
    const rayleigh = model.getScattering(textures.singleRayleigh, coordinates).rgb
    const mie = model.getScattering(textures.singleMie, coordinates).rgb

    return rayleigh.mul(model.rayleighPhaseFunction(coordinates.viewSunCosine)).add(mie.mul(model.miePhaseFunction(coordinates.viewSunCosine)))
  }

  return model.getScattering(textures.multiple, coordinates).rgb
}

/** What `computeScatteringDensity` reads: the lookup textures, the texel's coordinates, the order and the sampling. */
export interface ScatteringDensityInputs {
  transmittance: Texture
  previous: PreviousOrderTextures
  groundIrradiance: Texture
  coordinates: ScatteringCoordinates
  order: number
  /** Zenith directions integrated over; twice as many in azimuth. */
  angularSamples: number
}

/** One zenith band of a scattering density texel: its point, the band's ray, and the ground it may see. */
interface DensityBand {
  model: AtmosphereModel
  inputs: ScatteringDensityInputs
  viewDirection: Vec3Node
  sunDirection: Vec3Node
  rayleighScatteringPerKilometer: Vec3Node
  mieScatteringPerKilometer: Vec3Node
  angleStep: number
  cosTheta: FloatNode
  sinTheta: FloatNode
  hitsGround: Node<'bool'>
  distanceToGround: FloatNode
  groundReflectance: Vec3Node
}

/** The radiance of the previous order arriving from one direction of a band, scattered towards the view, times its solid angle. */
const scatterIncidentLight = (band: DensityBand, azimuthIndex: Node<'int'>): Vec3Node => {
  const { model, inputs, cosTheta, sinTheta, hitsGround, angleStep, sunDirection } = band
  const { radius, sunZenithCosine } = inputs.coordinates
  const phi = float(azimuthIndex).add(0.5).mul(angleStep).toConst()
  const incidentDirection = vec3(cos(phi).mul(sinTheta), sin(phi).mul(sinTheta), cosTheta).toConst()
  const solidAngle = sinTheta.mul(angleStep * angleStep)

  const incidentRadiance = getScatteringOfOrder(
    model,
    inputs.previous,
    {
      radius,
      viewZenithCosine: cosTheta,
      sunZenithCosine,
      viewSunCosine: sunDirection.dot(incidentDirection),
      rayIntersectsGround: hitsGround,
    },
    inputs.order - 1,
  ).toVar()

  If(hitsGround, () => {
    const groundNormal = vec3(0, 0, radius).add(incidentDirection.mul(band.distanceToGround)).normalize()
    const irradiance = model.getIrradiance(inputs.groundIrradiance, float(model.bottomRadiusKilometers), groundNormal.dot(sunDirection))

    incidentRadiance.addAssign(band.groundReflectance.mul(irradiance))
  })

  const scatteringCosine = band.viewDirection.dot(incidentDirection).toConst()
  const phaseWeighted = band.rayleighScatteringPerKilometer
    .mul(model.rayleighPhaseFunction(scatteringCosine))
    .add(band.mieScatteringPerKilometer.mul(model.miePhaseFunction(scatteringCosine)))

  return incidentRadiance.mul(phaseWeighted).mul(solidAngle)
}

/**
 * Radiance scattered at a point towards a direction, from light of the previous order arriving from all
 * directions, including light reflected by the ground. Integrated over `angularSamples` zenith by
 * `2 * angularSamples` azimuth directions.
 */
export const computeScatteringDensity = (model: AtmosphereModel, inputs: ScatteringDensityInputs): Vec3Node => {
  const { transmittance, angularSamples } = inputs
  const { radius, viewZenithCosine, sunZenithCosine, viewSunCosine } = inputs.coordinates
  const viewDirection = vec3(sqrt(float(1).sub(viewZenithCosine.pow2())), 0, viewZenithCosine).toConst()
  const sunX = select(viewDirection.x.equal(0), float(0), viewSunCosine.sub(viewZenithCosine.mul(sunZenithCosine)).div(viewDirection.x)).toConst()
  const sunY = sqrt(max(float(1).sub(sunX.pow2()).sub(sunZenithCosine.pow2()), 0))
  const sunDirection = vec3(sunX, sunY, sunZenithCosine).toConst()

  const angleStep = Math.PI / angularSamples
  const altitude = radius.sub(model.bottomRadiusKilometers).toConst()
  const rayleighScatteringPerKilometer = model.rayleighScatteringPerKilometer.mul(model.rayleighDensity(altitude)).toConst()
  const mieScatteringPerKilometer = model.mieScatteringPerKilometer.mul(model.mieDensity(altitude)).toConst()

  const density = vec3(0).toVar()

  Loop({ start: 0, end: angularSamples, type: 'int' }, ({ i: zenithIndex }) => {
    const theta = float(zenithIndex).add(0.5).mul(angleStep).toConst()
    const cosTheta = cos(theta).toConst()
    const sinTheta = sin(theta).toConst()
    const hitsGround = model.rayIntersectsGround(radius, cosTheta).toConst()

    // Light reflected by the ground below, if this direction sees it.
    const distanceToGround = select(hitsGround, model.distanceToBottomAtmosphereBoundary(radius, cosTheta), float(0)).toConst()
    const groundReflectance = vec3(0).toVar()

    If(hitsGround, () => {
      groundReflectance.assign(
        model
          .getTransmittance(transmittance, { radius, viewZenithCosine: cosTheta, distance: distanceToGround, rayIntersectsGround: hitsGround })
          .mul(model.groundAlbedo)
          .mul(1 / Math.PI),
      )
    })

    const band: DensityBand = {
      model,
      inputs,
      viewDirection,
      sunDirection,
      rayleighScatteringPerKilometer,
      mieScatteringPerKilometer,
      angleStep,
      cosTheta,
      sinTheta,
      hitsGround,
      distanceToGround,
      groundReflectance,
    }

    Loop({ start: 0, end: 2 * angularSamples, type: 'int' }, ({ i: azimuthIndex }) => {
      density.addAssign(scatterIncidentLight(band, azimuthIndex))
    })
  })

  return density
}

/** Multiple scattering of one order along a view ray: the scattering density integrated with transmittance. */
export const computeMultipleScattering = (
  model: AtmosphereModel,
  transmittance: Texture,
  scatteringDensity: Texture,
  { radius, viewZenithCosine, sunZenithCosine, viewSunCosine, rayIntersectsGround }: ScatteringCoordinates,
): Vec3Node => {
  const sampleCount = 50
  const stepLength = model.distanceToNearestAtmosphereBoundary(radius, viewZenithCosine, rayIntersectsGround).div(sampleCount).toConst()
  const sum = vec3(0).toVar()

  Loop({ start: 0, end: sampleCount, type: 'int', condition: '<=' }, ({ i }) => {
    const distance = float(i).mul(stepLength).toConst()
    const sampleRadius = model.radiusAlongRay(radius, viewZenithCosine, distance).toConst()
    const sampleDensity = model.getScattering(scatteringDensity, {
      radius: sampleRadius,
      viewZenithCosine: model.clampCosine(radius.mul(viewZenithCosine).add(distance).div(sampleRadius)),
      sunZenithCosine: model.clampCosine(radius.mul(sunZenithCosine).add(distance.mul(viewSunCosine)).div(sampleRadius)),
      viewSunCosine,
      rayIntersectsGround,
    }).rgb
    const pathTransmittance = model.getTransmittance(transmittance, { radius, viewZenithCosine, distance, rayIntersectsGround })

    sum.addAssign(sampleDensity.mul(pathTransmittance).mul(trapezoidWeight(i, sampleCount)))
  })

  return sum.mul(stepLength)
}

/** Sky irradiance on a horizontal surface from scattering of one order, integrated over the upper hemisphere. */
export const computeIndirectIrradiance = (
  model: AtmosphereModel,
  previous: PreviousOrderTextures,
  { radius, sunZenithCosine }: { radius: FloatNode; sunZenithCosine: FloatNode },
  order: number,
): Vec3Node => {
  const sampleCount = 32
  const angleStep = Math.PI / sampleCount
  const sunDirection = vec3(sqrt(float(1).sub(sunZenithCosine.pow2())), 0, sunZenithCosine).toConst()
  const result = vec3(0).toVar()

  Loop({ start: 0, end: sampleCount / 2, type: 'int' }, ({ i: zenithIndex }) => {
    const theta = float(zenithIndex).add(0.5).mul(angleStep).toConst()
    const cosTheta = cos(theta).toConst()
    const sinTheta = sin(theta).toConst()

    Loop({ start: 0, end: 2 * sampleCount, type: 'int' }, ({ i: azimuthIndex }) => {
      const phi = float(azimuthIndex).add(0.5).mul(angleStep).toConst()
      const direction = vec3(cos(phi).mul(sinTheta), sin(phi).mul(sinTheta), cosTheta).toConst()
      const solidAngle = sinTheta.mul(angleStep * angleStep)
      const radiance = getScatteringOfOrder(
        model,
        previous,
        { radius, viewZenithCosine: cosTheta, sunZenithCosine, viewSunCosine: direction.dot(sunDirection), rayIntersectsGround: bool(false) },
        order,
      )

      result.addAssign(radiance.mul(cosTheta).mul(solidAngle))
    })
  })

  return result
}
