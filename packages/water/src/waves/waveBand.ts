import { directionalSpreading, sechSquared, SWELL_SPREADING_EXPONENT, wrapAngle } from './spectrum.js'
import type { WaveCascade } from './WaveField.js'

/** Per cascade, what no sea state changes: the cells inside its band (row by row), their wavenumbers and directions. */
export interface WaveBand {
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

/** `|cosine|^(2 SWELL_SPREADING_EXPONENT)` (the 80th power) by squaring: x² → x¹⁰ → x²⁰ → x⁴⁰ → x⁸⁰. */
const cosinePower = (cosine: number): number => {
  const square = cosine * cosine
  const fourth = square * square
  const tenth = fourth * fourth * square
  const twentieth = tenth * tenth
  const fortieth = twentieth * twentieth

  return fortieth * fortieth
}

/**
 * The cells of a cascade inside its band, row by row (`size` a side, `wavenumbers` along either axis), with what no sea state changes.
 *
 * @internal
 */
export const createWaveBand = (cascade: Pick<WaveCascade, 'minimumWavenumber' | 'maximumWavenumber'>, wavenumbers: Float64Array, size: number): WaveBand => {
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

/**
 * Fills a band's wind sea for the wind blowing towards `downwindRadians`, from its prepared variances and spreading.
 *
 * @internal
 */
export const spreadWindSea = (band: WaveBand, downwindRadians: number): void => {
  const { directions, windVariances, windFrequencyVariances, spreadingBetas, spreadingScales } = band

  for (let index = 0; index < directions.length; index++) {
    const variance = windFrequencyVariances[index]!
    const beta = spreadingBetas[index]!

    windVariances[index] = variance === 0 ? 0 : variance * spreadingScales[index]! * sechSquared(beta * wrapAngle(directions[index]! - downwindRadians))
  }
}

/**
 * Fills a band's swell for the swell heading `swellRadians`, from its prepared variances; returns `sum` plus theirs.
 *
 * @internal
 */
export const spreadSwell = (band: WaveBand, swellRadians: number, sum: number): number => {
  const { directions, swellVariances, swellFrequencyVariances } = band
  const swellSpreading = directionalSpreading(0, SWELL_SPREADING_EXPONENT)
  let total = sum

  for (let index = 0; index < directions.length; index++) {
    const variance = swellFrequencyVariances[index]!
    // directionalSpreading(Δθ, SWELL_SPREADING_EXPONENT), its power by squaring.
    const swellVariance = variance === 0 ? 0 : variance * swellSpreading * cosinePower(Math.cos((directions[index]! - swellRadians) / 2))

    swellVariances[index] = swellVariance
    total += swellVariance
  }

  return total
}

/**
 * Mixes a 32-bit integer (lowbias32): neighbouring inputs give unrelated outputs.
 *
 * @internal
 */
export const mix32 = (value: number): number => {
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
 *
 * @internal
 */
export const hashStep = (hash: number, value: number): number => {
  return mix32((hash ^ value) >>> 0)
}

/** A 32-bit hash as a uniform number strictly inside (0, 1). */
const unitInterval = (hash: number): number => {
  return (hash + 0.5) / 4294967296
}

/**
 * Each band cell's pair of standard normal draws (real, imaginary), hashed from the cascade's hash and the wave's indices.
 *
 * @internal
 */
export const drawBandGaussians = (cells: Uint32Array, size: number, cascadeHash: number): Float64Array => {
  const values = new Float64Array(size * size * 2)

  // Only the cells in the band: the others never hold a wave.
  for (const index of cells) {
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
}
