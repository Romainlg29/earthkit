import { DataArrayTexture, DataUtils, HalfFloatType, LinearFilter, RepeatWrapping, RGFormat } from 'three'

import { createFourierPlan, inverseTransform2D, type FourierPlan } from './fft.js'
import {
  angularFrequency,
  directionalSpreading,
  donelanBannerBeta,
  donelanBannerScale,
  GRAVITY_METERS_PER_SECOND_SQUARED,
  groupVelocity,
  jonswapConstants,
  seaStateConstants,
  sechSquared,
  SWELL_SPREADING_EXPONENT,
  swellFrequencySpectrum,
  wrapAngle,
  type SeaStateOptions,
  type SwellOptions,
} from './spectrum.js'

/** Per cascade, what no sea state changes: the cells inside its band (row by row), their wavenumbers and directions. */
interface WaveBand {
  cells: Uint32Array
  /** |k|, rad/m, and atan2(ky, kx), radians, per band cell. */
  wavenumbers: Float64Array
  directions: Float64Array
  /** ω(k) and dω/dk per band cell, for `WaveField.dispersionTension`. */
  angularFrequencies: Float64Array
  groupVelocities: Float64Array
  /** Scratch: the wind's and the swell's height variance per band cell. */
  windVariances: Float64Array
  swellVariances: Float64Array
  /**
   * What a new wind direction leaves as it was, per band cell, for the wind speed, fetch and dispersion of
   * `WaveField.windSpectrumKey`: the wind sea's variance before its spreading (JONSWAP times the cell's area in frequency),
   * and the spreading's β and normalisation (`donelanBannerBeta`, `donelanBannerScale`).
   */
  windFrequencyVariances: Float64Array
  spreadingBetas: Float64Array
  spreadingScales: Float64Array
  /** The swell's variance before its spreading per band cell, for the swell and dispersion of `WaveField.swellSpectrumKey`. */
  swellFrequencyVariances: Float64Array
  /** Per band cell, for the dispersion: ω⁻⁵ (JONSWAP's tail) and the cell's area in frequency, `(dω/dk / k) Δk²`. */
  inverseFifthPowers: Float64Array
  frequencyAreas: Float64Array
}

/**
 * Side of each cascade's tile, metres: ratios near 7 so their repeats do not line up. The longest holds a storm's
 * dominant waves (some 400 m), the shortest ripples of about 13 cm.
 */
export const WAVE_CASCADE_LENGTHS_METERS = [800, 110, 15, 2.1] as const
/** Texels per side of each cascade. */
export const WAVE_GRID_SIZE = 64
/**
 * The sea repeats after this long, seconds: each wave's angular frequency is rounded to a whole number of cycles over
 * it (Tessendorf's dispersion quantisation, shifting none by more than 0.3 %). The GPU then reduces each phase exactly,
 * so the waves stay sharp however long the page runs.
 */
export const WAVE_REPEAT_PERIOD_SECONDS = 3600
/** ln 3.3: JONSWAP's peak enhancement, as `exp(ln 3.3 · r)` for `3.3 ** r`. */
const LOG_PEAK_ENHANCEMENT = Math.log(3.3)

/** `|cosine|^(2 SWELL_SPREADING_EXPONENT)` (the 80th power) by squaring: x² → x¹⁰ → x²⁰ → x⁴⁰ → x⁸⁰. */
const cosinePower = (cosine: number): number => {
  const square = cosine * cosine
  const fourth = square * square
  const tenth = fourth * fourth * square
  const twentieth = tenth * tenth
  const fortieth = twentieth * twentieth

  return fortieth * fortieth
}

/** The most a swell's share is scaled up to its height, when the grid's cells catch little of its narrow peak. */
const MAXIMUM_SWELL_SCALE = 4

/** One cascade: a periodic tile of the sea's slopes, holding the wavelengths between its two wavenumbers. */
export interface WaveCascade {
  readonly lengthMeters: number
  /** rad/m, inclusive. */
  readonly minimumWavenumber: number
  /** rad/m, exclusive: the next cascade takes over. A quarter of the grid's Nyquist, so its waves stay well sampled. */
  readonly maximumWavenumber: number
  /**
   * Its layer of `WaveField.texture`: the slopes east and north, interleaved, dimensionless, rows from the south, texel
   * (0, 0) at the tile's corner, as half floats.
   */
  readonly slopes: Uint16Array
  /** The variance of the slope its waves add (east plus north), from the spectrum: the gloss it takes over from roughness. */
  meanSquareSlope: number
  /** The variance of the height its waves add, m², from the spectrum (the swell scaled as drawn). */
  heightVariance: number
  /**
   * The energy-weighted mean wavenumber of its wind sea, rad/m: where its depth response is taken (`cascadeDepthWeight`).
   * The middle of its band (geometric) while it holds none.
   */
  windMeanWavenumber: number
  /** The energy-weighted mean wavenumber of its swell, rad/m, as `windMeanWavenumber`. */
  swellMeanWavenumber: number
  /** The swell's share of its height variance, 0 to 1. */
  swellShare: number
}

/** The CPU wave field's cascades, grid and seed. */
export interface WaveFieldOptions {
  /** The tile length of each cascade, metres, longest first. Default: `WAVE_CASCADE_LENGTHS_METERS`. */
  lengthsMeters?: readonly number[]
  /** Texels a side of each cascade, a power of two. Default: `WAVE_GRID_SIZE`. */
  gridSize?: number
  /** Seeds the random phases: the same seed draws the same sea, its long waves alike on grids of any size. Default: 1. */
  seed?: number
}

/** The geometric middle of a band of wavenumbers, rad/m (the arithmetic one's half for the first band, from 0). */
const bandMiddle = (minimumWavenumber: number, maximumWavenumber: number): number => {
  return minimumWavenumber > 0 ? Math.sqrt(minimumWavenumber * maximumWavenumber) : maximumWavenumber / 2
}

/** Mixes a 32-bit integer (lowbias32): neighbouring inputs give unrelated outputs. */
const mix32 = (value: number): number => {
  value ^= value >>> 16
  value = Math.imul(value, 0x7feb352d)
  value ^= value >>> 15
  value = Math.imul(value, 0x846ca68b)
  value ^= value >>> 16

  return value >>> 0
}

/**
 * The hash of one wave's draw, from the seed, the cascade and the wave's signed wavenumber indices, chained so each part
 * can be hashed once for many waves. Hashed rather than drawn in turn, so a wave keeps its phase whatever the grid's
 * size: the GPU's 256² and 128² simulations and the CPU's share their long waves, on every device.
 */
const hashStep = (hash: number, value: number): number => {
  return mix32((hash ^ value) >>> 0)
}

/** A 32-bit hash as a uniform number strictly inside (0, 1). */
const unitInterval = (hash: number): number => {
  return (hash + 0.5) / 4294967296
}

/**
 * The sea's surface simulated on the CPU (Tessendorf 2001): per cascade, a random field shaped by the wave spectrum,
 * advanced in time by each wave's own frequency and transformed to slopes by an inverse FFT every `update`. About
 * 1.5 ms a frame for four 64² cascades on a desktop CPU (only the cells and rows in each band are computed).
 * @example
 * import { WaveField } from '@earthkit/water'
 *
 * const field = new WaveField({ gridSize: 64, seed: 7 })
 * field.setSeaState({
 *   windSpeedMetersPerSecond: 10,
 *   windDirectionDegrees: 270,
 *   fetchKilometers: 100,
 *   temperatureCelsius: 15,
 *   salinityPartsPerThousand: 35,
 * })
 * // The slopes of every cascade at 12.5 s, in `field.texture`.
 * field.update(12.5)
 */
export class WaveField {
  readonly cascades: WaveCascade[]
  readonly gridSize: number
  /**
   * The slopes east (red) and north (green) of every cascade, one layer each, repeating. Written by `update` (the
   * CPU path); `WaveComputeField` writes its own on the GPU.
   */
  readonly texture: DataArrayTexture
  /** Counts `setSeaState` calls, so a GPU copy of the spectrum knows when to upload it again. */
  seaStateVersion = 0
  protected readonly plan: FourierPlan
  /** Per cascade: two unit Gaussian numbers per wavenumber, drawn once so a new sea state keeps the same waves. */
  protected gaussians: Float64Array[]
  protected seedValue: number
  protected lastSeaState: SeaStateOptions | null = null
  /** Per cascade: the starting amplitudes h0(k), interleaved complex. */
  protected readonly amplitudes: Float64Array[]
  /** Per cascade: ω(k). */
  protected readonly frequencies: Float64Array[]
  protected readonly work: Float64Array
  /** Per cascade: the grid cells inside its band, the only ones `update` computes. */
  protected readonly activeCells: Uint32Array[]
  /** Per cascade: 1 for each grid row holding an active cell. */
  protected readonly nonzeroRows: Uint8Array[]
  /** Per cascade: the wavenumber of each column (east) and row (north), rad/m. */
  protected readonly wavenumbersX: Float64Array[]
  protected readonly wavenumbersY: Float64Array[]
  protected readonly bands: WaveBand[]
  /** The surface tension over density the bands' dispersion was computed for (NaN before the first sea state). */
  protected dispersionTension = Number.NaN
  /**
   * Counts the dispersion's changes (`setDispersion`): the GPU's copy of each wave's wavenumber and frequency
   * (`writeWaves`) is written again only then.
   */
  dispersionVersion = 0
  /** The wind speed, fetch and dispersion the bands' `windFrequencyVariances` hold (NaN: none yet). */
  protected readonly windSpectrumKey = [Number.NaN, Number.NaN, Number.NaN]
  /** The swell's height, period and dispersion the bands' `swellFrequencyVariances` hold (NaN: none yet). */
  protected readonly swellSpectrumKey = [Number.NaN, Number.NaN, Number.NaN]

  constructor({ lengthsMeters = WAVE_CASCADE_LENGTHS_METERS, gridSize = WAVE_GRID_SIZE, seed = 1 }: WaveFieldOptions = {}) {
    this.gridSize = gridSize
    this.plan = createFourierPlan(gridSize)
    const cells = gridSize * gridSize

    this.seedValue = seed
    const halves = new Uint16Array(cells * 2 * lengthsMeters.length)
    const texture = new DataArrayTexture(halves, gridSize, gridSize, lengthsMeters.length)

    texture.format = RGFormat
    texture.type = HalfFloatType
    texture.wrapS = RepeatWrapping
    texture.wrapT = RepeatWrapping
    texture.minFilter = LinearFilter
    texture.magFilter = LinearFilter
    texture.generateMipmaps = false
    texture.flipY = false
    texture.needsUpdate = true
    this.texture = texture
    let minimumWavenumber = 0

    this.cascades = lengthsMeters.map((lengthMeters, index) => {
      const maximumWavenumber = (gridSize / 4) * ((2 * Math.PI) / lengthMeters)
      const slopes = halves.subarray(index * cells * 2, (index + 1) * cells * 2)
      const middle = bandMiddle(minimumWavenumber, maximumWavenumber)
      const cascade: WaveCascade = {
        lengthMeters,
        minimumWavenumber,
        maximumWavenumber,
        slopes,
        meanSquareSlope: 0,
        heightVariance: 0,
        windMeanWavenumber: middle,
        swellMeanWavenumber: middle,
        swellShare: 0,
      }

      minimumWavenumber = maximumWavenumber

      return cascade
    })
    this.amplitudes = this.cascades.map(() => new Float64Array(cells * 2))
    this.frequencies = this.cascades.map(() => new Float64Array(cells))
    this.work = new Float64Array(cells * 2)
    this.wavenumbersX = this.cascades.map(cascade => Float64Array.from({ length: gridSize }, (_, index) => this.wavenumber(index, cascade.lengthMeters)))
    this.wavenumbersY = this.wavenumbersX
    this.bands = this.cascades.map((cascade, index) => this.createBand(cascade, this.wavenumbersX[index]!))
    this.activeCells = this.bands.map(band => band.cells)
    this.nonzeroRows = this.bands.map(band => {
      const rows = new Uint8Array(gridSize)

      for (const cell of band.cells) rows[(cell / gridSize) | 0] = 1

      return rows
    })
    this.gaussians = this.drawGaussians(seed)
  }

  /** The cells of a cascade inside its band, row by row: the only ones a sea state fills. */
  protected createBand(cascade: WaveCascade, wavenumbers: Float64Array): WaveBand {
    const size = this.gridSize
    const cells: number[] = []

    for (let row = 0; row < size; row++) {
      const ky = wavenumbers[row]!

      for (let column = 0; column < size; column++) {
        const wavenumber = Math.hypot(wavenumbers[column]!, ky)

        // The band is symmetric in |k|: a cell and its mirror are in or out together.
        if (wavenumber >= cascade.minimumWavenumber && wavenumber < cascade.maximumWavenumber && wavenumber > 0) cells.push(row * size + column)
      }
    }

    const count = cells.length
    const band: WaveBand = {
      cells: Uint32Array.from(cells),
      wavenumbers: new Float64Array(count),
      directions: new Float64Array(count),
      angularFrequencies: new Float64Array(count),
      groupVelocities: new Float64Array(count),
      windVariances: new Float64Array(count),
      swellVariances: new Float64Array(count),
      windFrequencyVariances: new Float64Array(count),
      spreadingBetas: new Float64Array(count),
      spreadingScales: new Float64Array(count),
      swellFrequencyVariances: new Float64Array(count),
      inverseFifthPowers: new Float64Array(count),
      frequencyAreas: new Float64Array(count),
    }

    for (let index = 0; index < count; index++) {
      const cell = cells[index]!
      const kx = wavenumbers[cell % size]!
      const ky = wavenumbers[(cell / size) | 0]!

      band.wavenumbers[index] = Math.hypot(kx, ky)
      band.directions[index] = Math.atan2(ky, kx)
    }

    return band
  }

  /** Each band cell's ω(k), dω/dk and its frequency rounded to whole cycles over the repeat period, for a water's dispersion. */
  protected setDispersion(surfaceTensionOverDensity: number): void {
    if (surfaceTensionOverDensity === this.dispersionTension) return

    this.dispersionTension = surfaceTensionOverDensity
    this.dispersionVersion++
    this.bands.forEach((band, cascadeIndex) => {
      const frequencies = this.frequencies[cascadeIndex]!
      const step = (2 * Math.PI) / this.cascades[cascadeIndex]!.lengthMeters

      for (let index = 0; index < band.cells.length; index++) {
        const wavenumber = band.wavenumbers[index]!
        const frequency = angularFrequency(wavenumber, surfaceTensionOverDensity)

        band.angularFrequencies[index] = frequency
        band.groupVelocities[index] = groupVelocity(wavenumber, surfaceTensionOverDensity)
        band.inverseFifthPowers[index] = frequency > 0 ? frequency ** -5 : 0
        band.frequencyAreas[index] = (band.groupVelocities[index]! / wavenumber) * step * step
        const cycles = Math.max(1, Math.round((frequency * WAVE_REPEAT_PERIOD_SECONDS) / (2 * Math.PI)))

        frequencies[band.cells[index]!] = (2 * Math.PI * cycles) / WAVE_REPEAT_PERIOD_SECONDS
      }
    })
  }

  /** Wavenumber of grid index `index` along one axis of a cascade, rad/m (FFT order: negative ones in the upper half). */
  protected wavenumber(index: number, lengthMeters: number): number {
    const signed = index < this.gridSize / 2 ? index : index - this.gridSize

    return (2 * Math.PI * signed) / lengthMeters
  }

  /** The seed of the random phases. */
  get seed(): number {
    return this.seedValue
  }

  /** Draws another sea: new random phases from `seed`, shaped by the same sea state. The same seed draws the same sea. */
  setSeed(seed: number): void {
    if (seed === this.seedValue) return

    this.seedValue = seed
    this.gaussians = this.drawGaussians(seed)
    if (this.lastSeaState !== null) this.setSeaState(this.lastSeaState)
  }

  /**
   * Two unit Gaussian numbers per wavenumber and cascade (Box–Muller), hashed from the seed and the wave's signed
   * wavenumber indices: the same wave gets the same numbers on a grid of any size.
   */
  protected drawGaussians(seed: number): Float64Array[] {
    const size = this.gridSize
    const cells = size * size
    const seedHash = mix32(seed >>> 0)

    return this.cascades.map((_, cascadeIndex) => {
      const values = new Float64Array(cells * 2)
      const cascadeHash = hashStep(seedHash, cascadeIndex)

      // Only the cells in the band: the others never hold a wave.
      for (const index of this.bands[cascadeIndex]!.cells) {
        const column = index % size
        const row = (index / size) | 0
        const waveX = column < size / 2 ? column : column - size
        const waveY = row < size / 2 ? row : row - size
        const waveHash = hashStep(hashStep(cascadeHash, waveX & 0xffff), waveY & 0xffff)
        const radius = Math.sqrt(-2 * Math.log(unitInterval(hashStep(waveHash, 0))))
        const angle = 2 * Math.PI * unitInterval(hashStep(waveHash, 1))

        values[index * 2] = radius * Math.cos(angle)
        values[index * 2 + 1] = radius * Math.sin(angle)
      }

      return values
    })
  }

  /** Shapes the waves for a sea state. The random phases stay, so the sea changes in place. */
  setSeaState(options: SeaStateOptions): void {
    this.lastSeaState = { ...options }
    const constants = seaStateConstants(options)

    this.setDispersion(constants.surfaceTensionOverDensity)
    const { windSpeedMetersPerSecond } = options
    const { fetchMeters, downwindRadians, peakFrequency, swellRadians } = constants
    const swell = options.swell ?? null
    // The variance per cell, the wind's sea and the swell apart: a swell is narrow enough that the grid's few cells near
    // its peak hold more or less of it by chance, so its share is scaled to the height asked for. As
    // `windWavenumberSpectrum` and `swellWavenumberSpectrum`, from the bands' wavenumbers and dispersion. What only the
    // wind's speed or the swell's shape changes is kept (`prepareWindSpectrum`, `prepareSwellSpectrum`), so a new
    // direction (a slider dragged) costs one spreading per cell.
    let swellSum = 0
    const swellSpreading = directionalSpreading(0, SWELL_SPREADING_EXPONENT)
    const wind = windSpeedMetersPerSecond > 0 && peakFrequency > 0

    if (wind) this.prepareWindSpectrum(windSpeedMetersPerSecond, fetchMeters, peakFrequency)

    if (swell !== null) this.prepareSwellSpectrum(swell)

    for (const band of this.bands) {
      const { directions, windVariances, swellVariances, windFrequencyVariances, spreadingBetas, spreadingScales, swellFrequencyVariances } = band
      const count = directions.length

      if (wind) {
        for (let index = 0; index < count; index++) {
          const variance = windFrequencyVariances[index]!
          const beta = spreadingBetas[index]!

          windVariances[index] = variance === 0 ? 0 : variance * spreadingScales[index]! * sechSquared(beta * wrapAngle(directions[index]! - downwindRadians))
        }
      } else windVariances.fill(0)

      if (swell !== null) {
        for (let index = 0; index < count; index++) {
          const variance = swellFrequencyVariances[index]!
          // directionalSpreading(Δθ, SWELL_SPREADING_EXPONENT), its power by squaring.
          const swellVariance = variance === 0 ? 0 : variance * swellSpreading * cosinePower(Math.cos((directions[index]! - swellRadians) / 2))

          swellVariances[index] = swellVariance
          swellSum += swellVariance
        }
      } else swellVariances.fill(0)
    }

    const swellHeight = swell?.heightMeters ?? 0
    const swellScale = swellSum > 0 ? Math.min((swellHeight / 4) ** 2 / swellSum, MAXIMUM_SWELL_SCALE) : 0

    this.cascades.forEach((cascade, cascadeIndex) => {
      const amplitudes = this.amplitudes[cascadeIndex]!
      const gaussians = this.gaussians[cascadeIndex]!
      const { cells, wavenumbers, windVariances, swellVariances } = this.bands[cascadeIndex]!
      let meanSquareSlope = 0
      let windVariance = 0
      let swellVariance = 0
      let windWavenumberSum = 0
      let swellWavenumberSum = 0

      for (let index = 0; index < cells.length; index++) {
        const cell = cells[index]!
        const wavenumber = wavenumbers[index]!
        const wind = windVariances[index]!
        const swellPart = swellVariances[index]! * swellScale
        const variance = wind + swellPart

        windVariance += wind
        swellVariance += swellPart
        windWavenumberSum += wind * wavenumber
        swellWavenumberSum += swellPart * wavenumber
        // h0 = (ξ1 + iξ2) √(S Δk² / 4), so E|h0|² = S Δk² / 2: h(k) and h(-k) then hold S(k) Δk² between them, once.
        const scale = Math.sqrt(variance / 4)

        amplitudes[cell * 2] = gaussians[cell * 2]! * scale
        amplitudes[cell * 2 + 1] = gaussians[cell * 2 + 1]! * scale
        meanSquareSlope += wavenumber * wavenumber * variance
      }

      cascade.meanSquareSlope = meanSquareSlope
      // Where the depth response is taken: each part's energy-weighted mean wavenumber, the band's middle without energy.
      const middle = bandMiddle(cascade.minimumWavenumber, cascade.maximumWavenumber)

      cascade.heightVariance = windVariance + swellVariance
      cascade.windMeanWavenumber = windVariance > 0 ? windWavenumberSum / windVariance : middle
      cascade.swellMeanWavenumber = swellVariance > 0 ? swellWavenumberSum / swellVariance : middle
      cascade.swellShare = cascade.heightVariance > 0 ? swellVariance / cascade.heightVariance : 0
    })
    this.seaStateVersion++
  }

  /**
   * Fills the bands' wind sea before its spreading, for this wind speed and fetch, unless they hold it already: as
   * `jonswapSpectrumWith`, `donelanBannerBeta` and `donelanBannerScale`, with the powers that need no `Math.pow` taken
   * by products (some 50 000 cells at the GPU's 256²).
   */
  protected prepareWindSpectrum(windSpeedMetersPerSecond: number, fetchMeters: number, peakFrequency: number): void {
    const key = this.windSpectrumKey

    if (key[0] === windSpeedMetersPerSecond && key[1] === fetchMeters && key[2] === this.dispersionTension) return

    key[0] = windSpeedMetersPerSecond
    key[1] = fetchMeters
    key[2] = this.dispersionTension
    const { phillips } = jonswapConstants(windSpeedMetersPerSecond, fetchMeters)
    const scale = phillips * GRAVITY_METERS_PER_SECOND_SQUARED * GRAVITY_METERS_PER_SECOND_SQUARED
    const peakSquared = peakFrequency * peakFrequency
    // exp(-Δω² / (2 σ² ωp²)) below and above the peak.
    const belowPeak = -1 / (2 * 0.07 * 0.07 * peakSquared)
    const abovePeak = -1 / (2 * 0.09 * 0.09 * peakSquared)

    for (const band of this.bands) {
      const { angularFrequencies, inverseFifthPowers, frequencyAreas, windFrequencyVariances, spreadingBetas, spreadingScales } = band

      for (let index = 0; index < angularFrequencies.length; index++) {
        const frequency = angularFrequencies[index]!

        if (!(frequency > 0)) {
          windFrequencyVariances[index] = 0
          continue
        }

        const ratio = peakFrequency / frequency
        const ratioSquared = ratio * ratio
        const offset = frequency - peakFrequency
        const peakEnhancement = Math.exp(LOG_PEAK_ENHANCEMENT * Math.exp(offset * offset * (frequency <= peakFrequency ? belowPeak : abovePeak)))

        windFrequencyVariances[index] =
          scale * inverseFifthPowers[index]! * Math.exp(-1.25 * ratioSquared * ratioSquared) * peakEnhancement * frequencyAreas[index]!
        const beta = donelanBannerBeta(1 / ratio)

        spreadingBetas[index] = beta
        spreadingScales[index] = donelanBannerScale(beta)
      }
    }
  }

  /** Fills the bands' swell before its spreading, for this swell's height and period, unless they hold it already. */
  protected prepareSwellSpectrum(swell: SwellOptions): void {
    const key = this.swellSpectrumKey

    if (key[0] === swell.heightMeters && key[1] === swell.periodSeconds && key[2] === this.dispersionTension) return

    key[0] = swell.heightMeters
    key[1] = swell.periodSeconds
    key[2] = this.dispersionTension
    for (const { angularFrequencies, frequencyAreas, swellFrequencyVariances } of this.bands) {
      for (let index = 0; index < angularFrequencies.length; index++) {
        swellFrequencyVariances[index] = swellFrequencySpectrum(angularFrequencies[index]!, swell) * frequencyAreas[index]!
      }
    }
  }

  /**
   * Writes the spectrum in the GPU's layout, cascade after cascade, rows of `gridSize` cells: per cell, h0(k) and
   * conj(h0(-k)) (four floats). Only the cells in a band: the others hold no wave, so they keep the zeros the array was
   * made with (pass a zeroed array, or one this field wrote). Each wave's wavenumber and frequency, which no wind changes, go in `writeWaves`.
   */
  writeSpectrum(spectrum: Float32Array): void {
    const size = this.gridSize
    const cells = size * size

    this.cascades.forEach((_, cascadeIndex) => {
      const amplitudes = this.amplitudes[cascadeIndex]!
      const bandCells = this.bands[cascadeIndex]!.cells
      const cascadeOffset = cascadeIndex * cells

      for (let bandIndex = 0; bandIndex < bandCells.length; bandIndex++) {
        const index = bandCells[bandIndex]!
        const row = (index / size) | 0
        const column = index - row * size
        const mirror = ((size - row) % size) * size + ((size - column) % size)
        const offset = (cascadeOffset + index) * 4

        spectrum[offset] = amplitudes[index * 2]!
        spectrum[offset + 1] = amplitudes[index * 2 + 1]!
        spectrum[offset + 2] = amplitudes[mirror * 2]!
        spectrum[offset + 3] = -amplitudes[mirror * 2 + 1]!
      }
    })
  }

  /**
   * Writes each wave in the GPU's layout, as `writeSpectrum`: per cell kx, ky, ω(k) as whole cycles per
   * `WAVE_REPEAT_PERIOD_SECONDS`, and 1/|k| (0 at k = 0). Changes only with the dispersion (`dispersionVersion`).
   */
  writeWaves(waves: Float32Array): void {
    const size = this.gridSize
    const cells = size * size

    this.cascades.forEach((_, cascadeIndex) => {
      const frequencies = this.frequencies[cascadeIndex]!
      const wavenumbersX = this.wavenumbersX[cascadeIndex]!
      const wavenumbersY = this.wavenumbersY[cascadeIndex]!

      for (let index = 0; index < cells; index++) {
        const row = (index / size) | 0
        const column = index - row * size
        const offset = (cascadeIndex * cells + index) * 4
        const kx = wavenumbersX[column]!
        const ky = wavenumbersY[row]!
        const wavenumber = Math.hypot(kx, ky)

        waves[offset] = kx
        waves[offset + 1] = ky
        waves[offset + 2] = Math.round((frequencies[index]! * WAVE_REPEAT_PERIOD_SECONDS) / (2 * Math.PI))
        waves[offset + 3] = wavenumber > 0 ? 1 / wavenumber : 0
      }
    })
  }

  /** Advances the sea to `timeSeconds` and writes each cascade's slopes into its texture. */
  update(timeSeconds: number): void {
    const size = this.gridSize
    const work = this.work
    // Every wave repeats over the period: reducing the time keeps the phases exact.
    const time = timeSeconds % WAVE_REPEAT_PERIOD_SECONDS

    this.cascades.forEach((cascade, cascadeIndex) => {
      const amplitudes = this.amplitudes[cascadeIndex]!
      const frequencies = this.frequencies[cascadeIndex]!
      const wavenumbersX = this.wavenumbersX[cascadeIndex]!
      const wavenumbersY = this.wavenumbersY[cascadeIndex]!

      work.fill(0)
      // Only the cells in the cascade's band: about a fifth of the grid.
      for (const index of this.activeCells[cascadeIndex]!) {
        const row = (index / size) | 0
        const column = index - row * size
        const mirror = ((size - row) % size) * size + ((size - column) % size)
        const kx = wavenumbersX[column]!
        const ky = wavenumbersY[row]!
        const phase = frequencies[index]! * time
        const cos = Math.cos(phase)
        const sin = Math.sin(phase)
        // h(k, t) = h0(k) e^(-iωt) + conj(h0(-k)) e^(iωt): real heights, each wave running along its own k (the
        // transform is e^(+ik·x), so the phase k·x - ωt moves along k).
        const forwardReal = amplitudes[index * 2]!
        const forwardImaginary = amplitudes[index * 2 + 1]!
        const backwardReal = amplitudes[mirror * 2]!
        const backwardImaginary = -amplitudes[mirror * 2 + 1]!
        const heightReal = forwardReal * cos + forwardImaginary * sin + backwardReal * cos - backwardImaginary * sin
        const heightImaginary = forwardImaginary * cos - forwardReal * sin + backwardReal * sin + backwardImaginary * cos

        // Both slopes in one transform: i kx h + i (i ky h) = h (-ky + i kx); real part east, imaginary part north.
        work[index * 2] = -ky * heightReal - kx * heightImaginary
        work[index * 2 + 1] = kx * heightReal - ky * heightImaginary
      }

      // The band leaves about half the rows empty: their transforms are skipped.
      inverseTransform2D(work, this.plan, this.nonzeroRows[cascadeIndex])
      const slopes = cascade.slopes

      for (let index = 0; index < size * size * 2; index++) slopes[index] = DataUtils.toHalfFloat(work[index]!)
    })
    this.texture.needsUpdate = true
  }

  dispose(): void {
    this.texture.dispose()
  }
}
