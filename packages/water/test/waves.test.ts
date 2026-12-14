import { describe, expect, it } from 'vitest'

import { createFourierPlan, inverseTransform2D } from '../src/waves/fft.js'
import {
  angularFrequency,
  directionalSpreading,
  donelanBannerSpreading,
  jonswapSpectrum,
  seawaterDensity,
  seawaterSurfaceTension,
  significantWaveHeight,
  swellFrequencySpectrum,
  wavenumberSpectrum,
  type SeaStateOptions,
} from '../src/waves/spectrum.js'
import { WaveField } from '../src/waves/WaveField.js'

const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

describe('inverse FFT', () => {
  it('turns one wavenumber into a plane wave', () => {
    const size = 8
    const plan = createFourierPlan(size)
    const data = new Float64Array(size * size * 2)

    // X[row 0, column 1] = 1: x[r, c] = e^(2πi c / N).
    data[1 * 2] = 1
    inverseTransform2D(data, plan)
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const index = (row * size + column) * 2

        expect(data[index]).toBeCloseTo(Math.cos((2 * Math.PI * column) / size), 10)
        expect(data[index + 1]).toBeCloseTo(Math.sin((2 * Math.PI * column) / size), 10)
      }
    }
  })

  it('refuses sizes that are not powers of two', () => {
    expect(() => createFourierPlan(48)).toThrow('must be a power of two')
  })
})

describe('wave spectrum', () => {
  it('gives seawater its density and surface tension', () => {
    expect(seawaterDensity(15, 35)).toBeCloseTo(1026, 0)
    expect(seawaterDensity(4, 0)).toBeCloseTo(1000, 0)
    expect(seawaterSurfaceTension(20, 0)).toBeCloseTo(0.0726, 3)
  })

  it('makes long waves gravity waves and the shortest capillary ripples', () => {
    const capillary = 0.074 / 1025

    // A 100 m wave: about 8 s.
    expect((2 * Math.PI) / angularFrequency((2 * Math.PI) / 100, capillary)).toBeCloseTo(8, 0)
    // At 1 cm, surface tension dominates: well faster than gravity alone.
    const wavenumber = (2 * Math.PI) / 0.01

    expect(angularFrequency(wavenumber, capillary)).toBeGreaterThan(1.5 * Math.sqrt(9.81 * wavenumber))
  })

  it('peaks where JONSWAP says and grows with the wind', () => {
    const peak = 22 * (9.81 ** 2 / (10 * 300_000)) ** (1 / 3)

    expect(jonswapSpectrum(peak, 10, 300_000)).toBeGreaterThan(jonswapSpectrum(peak * 1.5, 10, 300_000))
    expect(jonswapSpectrum(peak, 10, 300_000)).toBeGreaterThan(jonswapSpectrum(peak * 0.7, 10, 300_000))
    expect(jonswapSpectrum(1, 0, 300_000)).toBe(0)
  })

  it('reaches about the fetch-limited wave height (2.8 m at 10 m/s over 300 km)', () => {
    // The fetch law g Hs / U² = 0.0016 (g F / U²)^0.5 fits the measurements; the JONSWAP shape with its fitted α and ωp
    // integrates to some 40 % more. Either is a sea of 3 to 4 m.
    const expected = 0.0016 * 10 * Math.sqrt(300_000 / 9.81)

    expect(significantWaveHeight(openOcean)).toBeGreaterThan(expected * 0.8)
    expect(significantWaveHeight(openOcean)).toBeLessThan(expected * 1.5)
  })

  it('spreads the energy around the wind, integrating to one', () => {
    let sum = 0

    for (let step = 0; step < 1000; step++) sum += directionalSpreading(-Math.PI + ((step + 0.5) / 1000) * 2 * Math.PI) * ((2 * Math.PI) / 1000)

    expect(sum).toBeCloseTo(1, 3)
    // A westerly: waves run east (+x), not north.
    expect(wavenumberSpectrum(0.05, 0, openOcean)).toBeGreaterThan(wavenumberSpectrum(0, 0.05, openOcean) * 10)
  })
})

describe('Donelan-Banner spreading and swell', () => {
  const integrate = (spreading: (angle: number) => number) => {
    let sum = 0

    for (let step = 0; step < 4000; step++) sum += spreading(-Math.PI + ((step + 0.5) / 4000) * 2 * Math.PI) * ((2 * Math.PI) / 4000)

    return sum
  }

  it('integrates to one at every frequency, narrowest at the peak', () => {
    for (const ratio of [0.4, 0.8, 1, 1.3, 2, 5, 20]) expect(integrate(angle => donelanBannerSpreading(angle, ratio, 1))).toBeCloseTo(1, 3)

    // The share within 30° of downwind: most at the peak, less for shorter waves.
    const within = (ratio: number) => integrate(angle => (Math.abs(angle) < Math.PI / 6 ? donelanBannerSpreading(angle, ratio, 1) : 0))

    expect(within(1)).toBeGreaterThan(0.75)
    expect(within(4)).toBeLessThan(within(1) * 0.7)
    // Periodic: a turn either way is the same direction.
    expect(donelanBannerSpreading(3 * Math.PI, 2, 1)).toBeCloseTo(donelanBannerSpreading(Math.PI, 2, 1), 9)
  })

  it('holds the swell height asked, at its period', () => {
    const swell = { heightMeters: 2, periodSeconds: 12, directionDegrees: 200 }
    let variance = 0
    let peak = 0
    let peakFrequency = 0

    for (let step = 0; step < 4000; step++) {
      const frequency = ((step + 0.5) / 4000) * 4
      const density = swellFrequencySpectrum(frequency, swell)

      variance += density * (4 / 4000)
      if (density > peak) [peak, peakFrequency] = [density, frequency]
    }

    expect(4 * Math.sqrt(variance)).toBeCloseTo(2, 2)
    expect(peakFrequency).toBeCloseTo((2 * Math.PI) / 12, 1)
    // Wind and swell add their variances.
    const withSwell = significantWaveHeight({ ...openOcean, swell })

    expect(withSwell).toBeCloseTo(Math.hypot(significantWaveHeight(openOcean), 2), 6)
    // From the south-south-west: the swell runs north-north-east (+y mostly).
    const still = { ...openOcean, windSpeedMetersPerSecond: 0, swell }
    const k = (2 * Math.PI) / 12 / Math.sqrt(9.81) // ω / √g, squared: the deep-water wavenumber
    const wavenumber = k * k
    const towards = (degrees: number) => [Math.sin((degrees * Math.PI) / 180) * wavenumber, Math.cos((degrees * Math.PI) / 180) * wavenumber] as const

    expect(wavenumberSpectrum(...towards(20), still)).toBeGreaterThan(wavenumberSpectrum(...towards(110), still) * 100)
  })

  it('gives the simulated grid the swell height asked, whatever cells catch its narrow peak', () => {
    for (const periodSeconds of [8, 12, 17]) {
      const field = new WaveField()
      const swell = { heightMeters: 1.5, periodSeconds, directionDegrees: 250 }

      field.setSeaState({ ...openOcean, windSpeedMetersPerSecond: 0, swell })
      const internals = field as unknown as { amplitudes: Float64Array[]; gaussians: Float64Array[] }
      let variance = 0

      internals.amplitudes.forEach((amplitudes, cascade) => {
        const gaussians = internals.gaussians[cascade]!

        for (let index = 0; index < amplitudes.length; index += 2) {
          const squared = gaussians[index]! ** 2 + gaussians[index + 1]! ** 2

          if (squared > 0) variance += (4 * (amplitudes[index]! ** 2 + amplitudes[index + 1]! ** 2)) / squared
        }
      })
      expect(4 * Math.sqrt(variance)).toBeCloseTo(1.5, 2)
    }
  })
})
