import { DataUtils } from 'three'

import { getMieDensity, getOzoneDensity, getRayleighDensity } from './air.js'
import type { AtmosphereParameters } from './AtmosphereParameters.js'

/** Texels of the sky texture across the azimuth from the sun, 0 to π. */
export const AZIMUTH_TEXELS = 24
/** Texels of the sky texture across the zenith angle, denser near the horizon. */
export const ZENITH_TEXELS = 48
/** Samples along each view ray of the sky texture. */
const VIEW_SAMPLES = 32
/** The air's densities, tabulated every `DENSITY_STEP_METERS` from the ground to the top of the atmosphere. */
const DENSITY_STEP_METERS = 100
/** Texels of the CPU transmittance table: radius by sun zenith cosine (from the horizon up, denser near it). */
const TRANSMITTANCE_RADIUS_TEXELS = 32
const TRANSMITTANCE_COSINE_TEXELS = 64
/** Trapezoid steps of each transmittance texel. */
const TRANSMITTANCE_STEPS = 32

const smoothstepNumber = (edge0: number, edge1: number, value: number): number => {
  const amount = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1)

  return amount * amount * (3 - 2 * amount)
}

/** One fill of the stand-in sky: the camera and the sun, then the row being filled. Reused from fill to fill. */
export interface StandInSkyFill {
  radius: number
  sunZenithCosine: number
  sunSine: number
  horizonZenith: number
  /** The view ray of the row: its cosines, the camera's radius times its cosine, where it starts and ends, its step. */
  viewCosine: number
  viewSine: number
  radialView: number
  start: number
  end: number
  step: number
  hitsGround: boolean
  /** The transmittance of the whole row's ray, rgb (to the ground where it meets it). */
  groundR: number
  groundG: number
  groundB: number
}

/** The texture texels a fill writes: the air's light with its transmittance, and the sunlit ground. */
export interface StandInSkyTexels {
  texels: Uint16Array
  groundTexels: Uint16Array
}

/** One texel's view-sun angle and phase functions, for `StandInSkyTables.scatterAlongRow`. */
export interface StandInSkyColumn {
  radialSun: number
  viewSunCosine: number
  rayleighPhase: number
  miePhase: number
}

/**
 * The CPU tables and single-scattering integral of `StandInSky`: the air's densities per altitude, the transmittance to
 * the top of the atmosphere, and the texels of one fill, row by row. A `StandInSky` subclass can return its own subclass
 * from `StandInSky.createTables` to change them.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, StandInSky, StandInSkyTables } from '@earthkit/globe/atmosphere'
 *
 * // Tables whose air holds no ozone, for a stand-in sky of another planet.
 * class OzoneFreeTables extends StandInSkyTables {
 *   override tabulateDensities(): Float32Array {
 *     const densities = super.tabulateDensities()
 *
 *     for (let index = 2; index < densities.length; index += 3) densities[index] = 0
 *
 *     return densities
 *   }
 * }
 *
 * class OzoneFreeStandInSky extends StandInSky {
 *   protected override createTables(parameters: AtmosphereParameters): StandInSkyTables {
 *     return new OzoneFreeTables(parameters)
 *   }
 * }
 *
 * new OzoneFreeStandInSky(AtmosphereParameters.create()).dispose()
 * ```
 */
export class StandInSkyTables {
  readonly parameters: AtmosphereParameters
  /** Rayleigh, Mie and ozone densities per altitude step, interleaved. */
  densities: Float32Array | null = null
  /** Transmittance to the top of the atmosphere, rgb per texel, radius-major. */
  transmittances: Float32Array | null = null

  /** Per view sample of the row being filled: what depends on the ray alone, not on the azimuth. */
  readonly rowSamples = {
    distance: new Float32Array(VIEW_SAMPLES),
    radius: new Float32Array(VIEW_SAMPLES),
    /** Transmittance from the camera times scattering times step, molecules then haze, rgb. */
    rayleigh: new Float32Array(VIEW_SAMPLES * 3),
    mie: new Float32Array(VIEW_SAMPLES * 3),
    /** For the transmittance lookup at the sample's radius: the horizon's cosine, `1 / (1 - horizon)`, the sun disc's
     * half width in cosine, the table's row offset (lower row) and the weight of the upper row. */
    horizon: new Float32Array(VIEW_SAMPLES),
    inverseRange: new Float32Array(VIEW_SAMPLES),
    halfWidth: new Float32Array(VIEW_SAMPLES),
    rowOffset: new Int32Array(VIEW_SAMPLES),
    rowWeight: new Float32Array(VIEW_SAMPLES),
  }

  readonly sunTransmittance = new Float32Array(3)
  /** The result of `scatterAlongRow`, rgb, overwritten by each call. */
  readonly scattered = new Float32Array(3)
  /** The sunlit ground of the current texel, rgb (`computeGroundLight`). */
  protected readonly groundLight = new Float64Array(3)
  /** Optical lengths along one ray of the transmittance table (`integrateOpticalLengths`). */
  protected readonly opticalLengths = new Float64Array(3)
  /** The current texel's view-sun angle and phase functions, which `scatterAlongRow` reads. */
  readonly column: StandInSkyColumn = { radialSun: 0, viewSunCosine: 0, rayleighPhase: 0, miePhase: 0 }

  constructor(parameters: AtmosphereParameters) {
    this.parameters = parameters
  }

  /** Forgets the tables, tabulated again on the next fill (the haze changed). */
  reset(): void {
    this.densities = null
    this.transmittances = null
  }

  /** Tabulates the tables on first use; returns the transmittance table. */
  ensureTables(): Float32Array {
    const densities = (this.densities ??= this.tabulateDensities())

    return (this.transmittances ??= this.tabulateTransmittances(densities))
  }

  /**
   * Where the row's view ray enters and leaves the atmosphere, and whether it meets the ground.
   *
   * @hot
   */
  traceRow(fill: StandInSkyFill, row: number): void {
    const bottom = this.parameters.bottomRadiusMeters
    const top = this.parameters.topRadiusMeters
    const { radius, horizonZenith } = fill
    // The inverse of the shader's zenith mapping (`sample`), at texel centres.
    const zenithUnit = row / (ZENITH_TEXELS - 1)
    const zenith = zenithUnit < 0.5 ? horizonZenith * (1 - (1 - 2 * zenithUnit) ** 2) : horizonZenith + (Math.PI - horizonZenith) * (2 * zenithUnit - 1) ** 2
    const viewCosine = Math.cos(zenith)
    const radialView = radius * viewCosine
    const topDiscriminant = radialView * radialView - radius * radius + top * top
    const groundDiscriminant = radialView * radialView - radius * radius + bottom * bottom
    const hitsGround = viewCosine < 0 && groundDiscriminant >= 0
    const start = radius > top ? Math.max(-radialView - Math.sqrt(Math.max(topDiscriminant, 0)), 0) : 0
    const end = topDiscriminant < 0 ? 0 : hitsGround ? -radialView - Math.sqrt(groundDiscriminant) : -radialView + Math.sqrt(topDiscriminant)

    fill.viewCosine = viewCosine
    fill.viewSine = Math.sin(zenith)
    fill.radialView = radialView
    fill.hitsGround = hitsGround
    fill.start = start
    fill.end = end
    fill.step = Math.max(end - start, 0) / VIEW_SAMPLES
  }

  /**
   * Samples the row's ray: the air's scattering seen through the air before it (midpoint rule), into `rowSamples`.
   *
   * @hot
   */
  sampleRow(fill: StandInSkyFill): void {
    const parameters = this.parameters
    const densities = this.densities!
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const { x: rayleighR, y: rayleighG, z: rayleighB } = parameters.rayleighScatteringPerMeter
    const { x: mieR, y: mieG, z: mieB } = parameters.mieScatteringPerMeter
    const { x: mieExtinctionR, y: mieExtinctionG, z: mieExtinctionB } = parameters.mieExtinctionPerMeter
    const { x: ozoneR, y: ozoneG, z: ozoneB } = parameters.ozoneAbsorptionPerMeter
    const { radius, radialView, start, step } = fill
    const samples = this.rowSamples
    let depthR = 0
    let depthG = 0
    let depthB = 0

    for (let index = 0; index < VIEW_SAMPLES; index++) {
      const distance = start + (index + 0.5) * step
      const sampleRadius = Math.sqrt(distance * distance + 2 * radialView * distance + radius * radius)
      const offset = this.densityOffset(sampleRadius - bottom)
      const rayleigh = densities[offset]!
      const mie = densities[offset + 1]!
      const ozone = densities[offset + 2]!
      const halfStep = step * 0.5

      // Half the sample's optical depth before it, half after (the midpoint rule's transmittance at the sample).
      const halfDepthR = (rayleighR * rayleigh + mieExtinctionR * mie + ozoneR * ozone) * halfStep
      const halfDepthG = (rayleighG * rayleigh + mieExtinctionG * mie + ozoneG * ozone) * halfStep
      const halfDepthB = (rayleighB * rayleigh + mieExtinctionB * mie + ozoneB * ozone) * halfStep

      depthR += halfDepthR
      depthG += halfDepthG
      depthB += halfDepthB
      const transmittanceR = Math.exp(-depthR) * step
      const transmittanceG = Math.exp(-depthG) * step
      const transmittanceB = Math.exp(-depthB) * step

      samples.distance[index] = distance
      samples.radius[index] = sampleRadius
      const lookupRadius = Math.min(Math.max(sampleRadius, bottom + 1), top)

      this.prepareSunLookup(index, lookupRadius)
      samples.rayleigh[index * 3] = transmittanceR * rayleighR * rayleigh
      samples.rayleigh[index * 3 + 1] = transmittanceG * rayleighG * rayleigh
      samples.rayleigh[index * 3 + 2] = transmittanceB * rayleighB * rayleigh
      samples.mie[index * 3] = transmittanceR * mieR * mie
      samples.mie[index * 3 + 1] = transmittanceG * mieG * mie
      samples.mie[index * 3 + 2] = transmittanceB * mieB * mie
      depthR += halfDepthR
      depthG += halfDepthG
      depthB += halfDepthB
    }

    fill.groundR = Math.exp(-depthR)
    fill.groundG = Math.exp(-depthG)
    fill.groundB = Math.exp(-depthB)
  }

  /**
   * What the sun's transmittance lookup at a sample's radius needs, computed once per row (`rowSamples`).
   *
   * @hot
   */
  protected prepareSunLookup(index: number, lookupRadius: number): void {
    const bottom = this.parameters.bottomRadiusMeters
    const top = this.parameters.topRadiusMeters
    const samples = this.rowSamples
    const horizon = this.horizonCosine(lookupRadius)

    samples.horizon[index] = horizon
    samples.inverseRange[index] = 1 / (1 - horizon)
    samples.halfWidth[index] = (bottom / lookupRadius) * this.parameters.sunAngularRadiusRadians
    const radiusTexel = Math.sqrt((lookupRadius - bottom) / (top - bottom)) * (TRANSMITTANCE_RADIUS_TEXELS - 1)
    const tableRow = Math.min(Math.floor(radiusTexel), TRANSMITTANCE_RADIUS_TEXELS - 2)

    samples.rowOffset[index] = tableRow * TRANSMITTANCE_COSINE_TEXELS * 3
    samples.rowWeight[index] = radiusTexel - tableRow
  }

  /**
   * Writes the row's texels: per azimuth, the single scattering along the ray and the sunlit ground behind it.
   *
   * @hot
   */
  shadeRow(fill: StandInSkyFill, row: number, transmittances: Float32Array, output: StandInSkyTexels): void {
    const parameters = this.parameters
    const solar = parameters.solarIrradianceWattsPerSquareMeterNanometer
    const asymmetry = parameters.miePhaseAsymmetry
    const mieNormalization = ((3 / (8 * Math.PI)) * (1 - asymmetry * asymmetry)) / (2 + asymmetry * asymmetry)
    const { texels, groundTexels } = output
    const column = this.column

    column.radialSun = fill.radius * fill.sunZenithCosine
    for (let azimuthIndex = 0; azimuthIndex < AZIMUTH_TEXELS; azimuthIndex++) {
      const azimuth = (azimuthIndex / (AZIMUTH_TEXELS - 1)) * Math.PI
      // The cosine between the view and the sun.
      const viewSunCosine = fill.viewCosine * fill.sunZenithCosine + fill.viewSine * fill.sunSine * Math.cos(azimuth)
      const mieDenominator = 1 + asymmetry * asymmetry - 2 * asymmetry * viewSunCosine

      column.viewSunCosine = viewSunCosine
      column.rayleighPhase = (3 / (16 * Math.PI)) * (1 + viewSunCosine * viewSunCosine)
      column.miePhase = (mieNormalization * (1 + viewSunCosine * viewSunCosine)) / (mieDenominator * Math.sqrt(mieDenominator))
      const scattered = this.scatterAlongRow(transmittances)
      const offset = (row * AZIMUTH_TEXELS + azimuthIndex) * 4

      this.computeGroundLight(fill, viewSunCosine, transmittances)
      groundTexels[offset] = DataUtils.toHalfFloat(this.groundLight[0]!)
      groundTexels[offset + 1] = DataUtils.toHalfFloat(this.groundLight[1]!)
      groundTexels[offset + 2] = DataUtils.toHalfFloat(this.groundLight[2]!)
      texels[offset] = DataUtils.toHalfFloat(scattered[0]! * solar.x)
      texels[offset + 1] = DataUtils.toHalfFloat(scattered[1]! * solar.y)
      texels[offset + 2] = DataUtils.toHalfFloat(scattered[2]! * solar.z)
      texels[offset + 3] = DataUtils.toHalfFloat(fill.groundG)
    }
  }

  /**
   * The ground where tiles have not loaded yet, apart from the air (geometry stands in front of it): lit by the sun after
   * the air above it, seen through the air, into `groundLight`. 0 where the ray misses the ground.
   *
   * @hot
   */
  protected computeGroundLight(fill: StandInSkyFill, viewSunCosine: number, transmittances: Float32Array): void {
    const groundLight = this.groundLight

    groundLight[0] = 0
    groundLight[1] = 0
    groundLight[2] = 0
    if (!fill.hitsGround) return

    const bottom = this.parameters.bottomRadiusMeters
    const solar = this.parameters.solarIrradianceWattsPerSquareMeterNanometer
    const albedo = this.parameters.groundAlbedo
    const sunTransmittance = this.sunTransmittance
    const groundSunCosine = (fill.radius * fill.sunZenithCosine + fill.end * viewSunCosine) / bottom

    this.lookUpTransmittanceToSun(transmittances, bottom, groundSunCosine, sunTransmittance)
    const lit = Math.max(groundSunCosine, 0) / Math.PI

    groundLight[0] = albedo.x * lit * solar.x * sunTransmittance[0]! * fill.groundR
    groundLight[1] = albedo.y * lit * solar.y * sunTransmittance[1]! * fill.groundG
    groundLight[2] = albedo.z * lit * solar.z * sunTransmittance[2]! * fill.groundB
  }

  /**
   * The single scattering along the row's ray (`rowSamples`) for the current column's view-sun angle, without the sun's
   * irradiance: a function of its own, called per texel, so the engine optimises it within the first fill.
   *
   * @hot
   */
  scatterAlongRow(transmittances: Float32Array): Float32Array {
    const { distance, radius, horizon, halfWidth: halfWidths, inverseRange, rowOffset, rowWeight, rayleigh, mie } = this.rowSamples
    const { radialSun, viewSunCosine, rayleighPhase, miePhase } = this.column
    let radianceR = 0
    let radianceG = 0
    let radianceB = 0

    for (let index = 0; index < VIEW_SAMPLES; index++) {
      // `lookUpTransmittanceToSun`, inlined, with the radius's share computed per row.
      const sampleSunCosine = (radialSun + distance[index]! * viewSunCosine) / radius[index]!
      const aboveHorizon = sampleSunCosine - horizon[index]!
      const halfWidth = halfWidths[index]!

      if (aboveHorizon <= -halfWidth) continue

      const visibleUnit = Math.min((aboveHorizon + halfWidth) / (2 * halfWidth), 1)
      const visible = visibleUnit * visibleUnit * (3 - 2 * visibleUnit)
      const cosineTexel = Math.sqrt(Math.min(Math.max(aboveHorizon * inverseRange[index]!, 0), 1)) * (TRANSMITTANCE_COSINE_TEXELS - 1)
      const tableColumn = Math.min(Math.floor(cosineTexel), TRANSMITTANCE_COSINE_TEXELS - 2)
      const columnShare = cosineTexel - tableColumn
      const rowShare = rowWeight[index]!
      const lower = rowOffset[index]! + tableColumn * 3
      const upper = lower + TRANSMITTANCE_COSINE_TEXELS * 3
      const w00 = (1 - columnShare) * (1 - rowShare) * visible
      const w10 = columnShare * (1 - rowShare) * visible
      const w01 = (1 - columnShare) * rowShare * visible
      const w11 = columnShare * rowShare * visible
      const i = index * 3

      const scatteringR = rayleigh[i]! * rayleighPhase + mie[i]! * miePhase
      const scatteringG = rayleigh[i + 1]! * rayleighPhase + mie[i + 1]! * miePhase
      const scatteringB = rayleigh[i + 2]! * rayleighPhase + mie[i + 2]! * miePhase
      const toSunR = transmittances[lower]! * w00 + transmittances[lower + 3]! * w10 + transmittances[upper]! * w01 + transmittances[upper + 3]! * w11
      const toSunG = transmittances[lower + 1]! * w00 + transmittances[lower + 4]! * w10 + transmittances[upper + 1]! * w01 + transmittances[upper + 4]! * w11
      const toSunB = transmittances[lower + 2]! * w00 + transmittances[lower + 5]! * w10 + transmittances[upper + 2]! * w01 + transmittances[upper + 5]! * w11
      const lightR = scatteringR * toSunR
      const lightG = scatteringG * toSunG
      const lightB = scatteringB * toSunB

      radianceR += lightR
      radianceG += lightG
      radianceB += lightB
    }

    const result = this.scattered

    result[0] = radianceR
    result[1] = radianceG
    result[2] = radianceB

    return result
  }

  densityOffset(altitudeMeters: number): number {
    const last = this.densities!.length / 3 - 1

    return Math.min(Math.max(Math.round(altitudeMeters / DENSITY_STEP_METERS), 0), last) * 3
  }

  tabulateDensities(): Float32Array {
    const parameters = this.parameters
    const count = Math.ceil((parameters.topRadiusMeters - parameters.bottomRadiusMeters) / DENSITY_STEP_METERS) + 1
    const densities = new Float32Array(count * 3)

    for (let index = 0; index < count; index++) {
      const altitude = index * DENSITY_STEP_METERS

      densities[index * 3] = getRayleighDensity(parameters, altitude)
      densities[index * 3 + 1] = getMieDensity(parameters, altitude)
      densities[index * 3 + 2] = getOzoneDensity(parameters, altitude)
    }

    return densities
  }

  /** The cosine of the horizon's zenith angle at a radius. */
  horizonCosine(radiusMeters: number): number {
    const sine = Math.min(this.parameters.bottomRadiusMeters / radiusMeters, 1)

    return -Math.sqrt(1 - sine * sine)
  }

  /** Optical lengths (Rayleigh, Mie, ozone) along a ray to the top of the atmosphere, by the trapezoid rule, into `target`. */
  protected integrateOpticalLengths(densities: Float32Array, radius: number, cosine: number, target: Float64Array): number {
    const bottom = this.parameters.bottomRadiusMeters
    const top = this.parameters.topRadiusMeters
    const radialView = radius * cosine
    const distance = Math.max(-radialView + Math.sqrt(Math.max(radialView * radialView - radius * radius + top * top, 0)), 0)
    const step = distance / TRANSMITTANCE_STEPS
    let rayleigh = 0
    let mie = 0
    let ozone = 0

    for (let index = 0; index <= TRANSMITTANCE_STEPS; index++) {
      const along = index * step
      const offset = this.densityOffset(Math.sqrt(along * along + 2 * radialView * along + radius * radius) - bottom)
      const weight = index === 0 || index === TRANSMITTANCE_STEPS ? 0.5 : 1

      rayleigh += densities[offset]! * weight
      mie += densities[offset + 1]! * weight
      ozone += densities[offset + 2]! * weight
    }

    target[0] = rayleigh
    target[1] = mie
    target[2] = ozone

    return step
  }

  tabulateTransmittances(densities: Float32Array): Float32Array {
    const parameters = this.parameters
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const table = new Float32Array(TRANSMITTANCE_RADIUS_TEXELS * TRANSMITTANCE_COSINE_TEXELS * 3)
    const lengths = this.opticalLengths

    for (let row = 0; row < TRANSMITTANCE_RADIUS_TEXELS; row++) {
      const radius = bottom + (top - bottom) * (row / (TRANSMITTANCE_RADIUS_TEXELS - 1)) ** 2
      const horizon = this.horizonCosine(radius)

      for (let column = 0; column < TRANSMITTANCE_COSINE_TEXELS; column++) {
        const cosine = horizon + (1 - horizon) * (column / (TRANSMITTANCE_COSINE_TEXELS - 1)) ** 2
        const step = this.integrateOpticalLengths(densities, radius, cosine, lengths)
        const offset = (row * TRANSMITTANCE_COSINE_TEXELS + column) * 3

        for (let channel = 0; channel < 3; channel++) {
          const component = channel === 0 ? 'x' : channel === 1 ? 'y' : 'z'
          const depth =
            (parameters.rayleighScatteringPerMeter[component] * lengths[0]! +
              parameters.mieExtinctionPerMeter[component] * lengths[1]! +
              parameters.ozoneAbsorptionPerMeter[component] * lengths[2]!) *
            step

          table[offset + channel] = Math.exp(-depth)
        }
      }
    }

    return table
  }

  /**
   * Transmittance from a radius to the sun at a zenith cosine, faded by the share of the sun's disc above the horizon
   * (as `AtmosphereIlluminance.getTransmittanceToSun`), bilinear in the table.
   *
   * @hot
   */
  lookUpTransmittanceToSun(table: Float32Array, radiusMeters: number, sunZenithCosine: number, target: Float32Array): void {
    const parameters = this.parameters
    const bottom = parameters.bottomRadiusMeters
    const top = parameters.topRadiusMeters
    const radius = Math.min(Math.max(radiusMeters, bottom), top)
    const horizon = this.horizonCosine(Math.max(radius, bottom + 1))
    const halfWidth = (bottom / Math.max(radius, bottom + 1)) * parameters.sunAngularRadiusRadians
    const visible = smoothstepNumber(-halfWidth, halfWidth, sunZenithCosine - horizon)
    let red = 0
    let green = 0
    let blue = 0

    if (visible > 0) {
      const radiusTexel = Math.sqrt((radius - bottom) / (top - bottom)) * (TRANSMITTANCE_RADIUS_TEXELS - 1)
      const cosineUnit = Math.min(Math.max((sunZenithCosine - horizon) / (1 - horizon), 0), 1)
      const cosineTexel = Math.sqrt(cosineUnit) * (TRANSMITTANCE_COSINE_TEXELS - 1)
      const row = Math.min(Math.floor(radiusTexel), TRANSMITTANCE_RADIUS_TEXELS - 2)
      const column = Math.min(Math.floor(cosineTexel), TRANSMITTANCE_COSINE_TEXELS - 2)
      const rowShare = radiusTexel - row
      const columnShare = cosineTexel - column
      const lower = (row * TRANSMITTANCE_COSINE_TEXELS + column) * 3
      const upper = lower + TRANSMITTANCE_COSINE_TEXELS * 3
      const w00 = (1 - columnShare) * (1 - rowShare)
      const w10 = columnShare * (1 - rowShare)
      const w01 = (1 - columnShare) * rowShare
      const w11 = columnShare * rowShare

      red = (table[lower]! * w00 + table[lower + 3]! * w10 + table[upper]! * w01 + table[upper + 3]! * w11) * visible
      green = (table[lower + 1]! * w00 + table[lower + 4]! * w10 + table[upper + 1]! * w01 + table[upper + 4]! * w11) * visible
      blue = (table[lower + 2]! * w00 + table[lower + 5]! * w10 + table[upper + 2]! * w01 + table[upper + 5]! * w11) * visible
    }

    target[0] = red
    target[1] = green
    target[2] = blue
  }
}
