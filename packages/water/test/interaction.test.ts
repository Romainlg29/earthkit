import { describe, expect, it } from 'vitest'

import {
  createInteractionGrid,
  interactionStepCoefficients,
  numberInteractionArithmetic,
  pressureWeight,
  shortWaveKept,
  spongeKept,
  stepInteractionGrid,
  WAVE_INTERACTION_GRAVITY,
  WAVE_INTERACTION_WATER_DENSITY,
} from '../src/waves/interaction.js'

/**
 * Runs a boat east across a grid at `speed` and returns the wake's half angle, degrees: behind it, where each column's
 * tallest wave lies off the track (the cusps, along which the wake's arms run).
 */
const wakeAngleDegrees = (speed: number, halfLength: number, halfWidth: number, seconds: number): number => {
  const size = 128
  const grid = createInteractionGrid(size, 192)
  const texel = grid.lengthMeters / size
  const track = grid.lengthMeters / 2
  const start = 30
  const step = 1 / 20

  for (let time = 0; time < seconds; time += step) {
    const x = start + speed * time
    const ramp = Math.min(time / 1.5, 1)

    stepInteractionGrid(grid, step, [
      { xMeters: x, yMeters: track, headingRadians: 0, halfLengthMeters: halfLength, halfWidthMeters: halfWidth, pressurePascals: ramp * 2000 },
    ])
  }

  const boat = start + speed * seconds
  const angles: number[] = []

  for (let behind = 30; behind <= 0.6 * (boat - start); behind += texel) {
    const column = Math.floor((boat - behind) / texel)
    let best = 0
    let bestOffset = 0

    for (let row = 0; row < size; row++) {
      const offset = Math.abs((row + 0.5) * texel - track)

      if (offset < halfWidth + 2 * texel || offset > behind) continue

      const value = Math.abs(grid.height[row * size + column]!)

      if (value > best) {
        best = value
        bestOffset = offset
      }
    }

    angles.push((Math.atan(bestOffset / behind) * 180) / Math.PI)
  }

  angles.sort((left, right) => left - right)

  return angles[Math.floor(angles.length / 2)]!
}

describe('interactionStepCoefficients', () => {
  it('rotates (h, φ) through one wave period and back, keeping the energy g h² + k φ² · (g / ω²)', () => {
    const k = 0.5
    const omega = Math.sqrt(WAVE_INTERACTION_GRAVITY * k)
    const period = (2 * Math.PI) / omega
    let height = 1
    let potential = 0
    const steps = 37

    for (let index = 0; index < steps; index++) {
      const { cosine, heightFromPotential, potentialFromHeight } = interactionStepCoefficients(k, period / steps, numberInteractionArithmetic)
      const next = cosine * height + heightFromPotential * potential

      potential = cosine * potential - potentialFromHeight * height
      height = next
    }

    expect(height).toBeCloseTo(1, 9)
    expect(potential).toBeCloseTo(0, 9)
  })
})

describe('pressureWeight and spongeKept', () => {
  it('presses most at the centre, nothing past the ellipse', () => {
    const arithmetic = numberInteractionArithmetic

    expect(pressureWeight(0, 0, { halfLengthMeters: 5, halfWidthMeters: 2 }, arithmetic)).toBe(1)
    expect(pressureWeight(5, 0, { halfLengthMeters: 5, halfWidthMeters: 2 }, arithmetic)).toBe(0)
    expect(pressureWeight(0, 2.1, { halfLengthMeters: 5, halfWidthMeters: 2 }, arithmetic)).toBe(0)
    expect(pressureWeight(2.5, 0, { halfLengthMeters: 5, halfWidthMeters: 2 }, arithmetic)).toBeCloseTo(0.5625)
  })

  it('absorbs only within the edge band, most at the edge', () => {
    const arithmetic = numberInteractionArithmetic

    expect(spongeKept(64, 128, 0.05, arithmetic)).toBe(1)
    expect(spongeKept(16, 128, 0.05, arithmetic)).toBe(1)
    expect(spongeKept(0, 128, 0.05, arithmetic)).toBeLessThan(spongeKept(8, 128, 0.05, arithmetic))
    expect(spongeKept(0, 128, 0.05, arithmetic)).toBeGreaterThan(0.5)
  })
})

describe('shortWaveKept', () => {
  it("damps only the waves near the grid's limit", () => {
    const arithmetic = numberInteractionArithmetic
    const nyquist = Math.PI / 1.5

    expect(shortWaveKept(0, nyquist, 0.05, arithmetic)).toBe(1)
    // Half the Nyquist wavenumber (6 m waves on a 1.5 m grid) keeps about 98% a second.
    expect(shortWaveKept(nyquist / 2, nyquist, 1, arithmetic)).toBeGreaterThan(0.97)
    // Two-texel waves are gone in a second.
    expect(shortWaveKept(nyquist, nyquist, 1, arithmetic)).toBeLessThan(0.01)
  })
})

describe('stepInteractionGrid', () => {
  it('clears two-texel waves, which the grid cannot draw, within a second', () => {
    const size = 32
    const grid = createInteractionGrid(size, 48)

    // Crests every other column: the Nyquist wavenumber along one axis, the slowest of the grid-scale waves to die.
    for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) grid.height[row * size + column] = column % 2 === 0 ? 0.1 : -0.1

    for (let step = 0; step < 20; step++) stepInteractionGrid(grid, 1 / 20, [])

    // Over 95% gone: what is left is the little the sponge at the edges scattered into longer waves.
    expect(Math.max(...grid.height.map(Math.abs))).toBeLessThan(0.005)
  })

  it('sinks a still pressure patch by about its pressure head, p / (ρ g)', () => {
    const grid = createInteractionGrid(64, 192)
    const pressure = { xMeters: 96, yMeters: 96, headingRadians: 0, halfLengthMeters: 40, halfWidthMeters: 40, pressurePascals: 1000 }

    // Pressed in slowly, then left to settle: the waves it radiates leave through the sponge.
    for (let time = 0; time < 60; time += 0.05) stepInteractionGrid(grid, 0.05, [{ ...pressure, pressurePascals: 1000 * Math.min(time / 20, 1) }])

    const centre = grid.height[32 * 64 + 32]!

    expect(centre).toBeLessThan(-0.6 * (1000 / (WAVE_INTERACTION_WATER_DENSITY * WAVE_INTERACTION_GRAVITY)))
    expect(centre).toBeGreaterThan(-1.4 * (1000 / (WAVE_INTERACTION_WATER_DENSITY * WAVE_INTERACTION_GRAVITY)))
  })

  it("draws a moving boat's wake at the Kelvin angle, 19.5°, at low Froude numbers", () => {
    // 12 m long at 4 m/s: Froude number 0.37.
    const angle = wakeAngleDegrees(4, 6, 2, 32)

    expect(angle).toBeGreaterThan(16)
    expect(angle).toBeLessThan(23)
  })

  it('narrows the wake at high Froude numbers (Rabaud and Moisy 2013)', () => {
    // 4 m long at 7 m/s: Froude number 1.1.
    const angle = wakeAngleDegrees(7, 2, 1, 20)

    expect(angle).toBeLessThan(15)
  })
})
