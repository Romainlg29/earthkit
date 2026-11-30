import { describe, expect, it } from 'vitest'

import { deepWavenumber } from '../src/waves/surf.js'
import {
  dispersionWavenumberOf,
  solveSurfRefraction,
  SURF_REFRACTION_ITERATIONS_PER_FRAME,
  surfRefractionGhosts,
  surfRefractionIterations,
  type SurfRefractionGrid,
} from '../src/waves/surfRefraction.js'

const GRAVITY = 9.81

/** The dispersion relation solved by bisection: ω² = g k tanh(k h). */
function exactWavenumber(periodSeconds: number, depthMeters: number): number {
  const frequency = (2 * Math.PI) / periodSeconds
  let low = 1e-6
  let high = 100
  for (let step = 0; step < 200; step++) {
    const middle = (low + high) / 2
    if (GRAVITY * middle * Math.tanh(middle * depthMeters) > frequency ** 2) high = middle
    else low = middle
  }
  return (low + high) / 2
}

function grid(columns: number, rows: number, sampleMeters: number, periodSeconds: number, directionDegrees: number, depth: (column: number, row: number) => number): SurfRefractionGrid {
  const depthMeters = new Float64Array(columns * rows)
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) depthMeters[row * columns + column] = depth(column, row)
  const radians = (directionDegrees * Math.PI) / 180
  return { columns, rows, sampleMeters, depthMeters, deepWavenumber: deepWavenumber(periodSeconds), directionX: Math.cos(radians), directionY: Math.sin(radians) }
}

describe('surf refraction', () => {
  it('solves the dispersion relation: k₀ in deep water, ω / √(g h) in the shallows', () => {
    for (const period of [4, 8, 12, 16]) {
      const deep = deepWavenumber(period)
      for (const depth of [0.3, 1, 3, 10, 30, 100, 300]) {
        expect(Math.abs(dispersionWavenumberOf(deep, depth) / exactWavenumber(period, depth) - 1)).toBeLessThan(1e-5)
      }
      expect(dispersionWavenumberOf(deep, 5000)).toBeCloseTo(deep, 9)
      // Shallow water: k → ω / √(g h), within 1 % where k h < 0.05.
      const shallow = 0.2 * (0.05 / ((2 * Math.PI) / period / Math.sqrt(GRAVITY * 1)))
      const depth = Math.max(Math.min(shallow, 1), 0.2)
      const limit = (2 * Math.PI) / period / Math.sqrt(GRAVITY * depth)
      expect(Math.abs(dispersionWavenumberOf(deep, depth) / limit - 1)).toBeLessThan(0.01)
    }
  })

  it('runs a whole number of frames per solve, at least twice across the map', () => {
    expect(surfRefractionIterations(192) % SURF_REFRACTION_ITERATIONS_PER_FRAME).toBe(0)
    expect(surfRefractionIterations(192)).toBeGreaterThanOrEqual(384)
  })

  it('opens the edges the swell comes in over or runs along, closes those it leaves by', () => {
    const { phase, lit } = surfRefractionGhosts(1, 0)
    // West: entering; east: leaving; south and north: along.
    expect(phase).toEqual([0, 1e9, 0, 0])
    expect(lit).toEqual([1, 0, 1, 1])
  })

  it('keeps the plane wave k₀ d·x over a deep flat bottom, at any angle', () => {
    for (const direction of [0, 30, 45, 117, 200, 300]) {
      const solution = solveSurfRefraction(grid(40, 30, 25, 8, direction, () => 4000))
      let largest = 0
      for (const value of solution.phase) largest = Math.max(largest, Math.abs(value))
      expect(largest).toBeLessThan(1e-9)
      const radians = (direction * Math.PI) / 180
      for (let index = 0; index < solution.lit.length; index++) {
        expect(solution.lit[index]).toBeCloseTo(1, 7)
        expect(solution.directionX[index]).toBeCloseTo(Math.cos(radians), 9)
        expect(solution.directionY[index]).toBeCloseTo(Math.sin(radians), 9)
      }
    }
  })

  it('bends the crests towards parallel to a sloping beach, as Snell says (sin θ / c constant)', () => {
    // A beach along the east, sloping at 1 in 50; swell from the south-west, 40° off the shore's normal.
    const columns = 160
    const rows = 420
    const sampleMeters = 10
    const shoreColumn = 150
    const slope = 0.02
    const period = 10
    const incidence = 40
    const beach = grid(columns, rows, sampleMeters, period, incidence, column => slope * (shoreColumn - column) * sampleMeters)
    const solution = solveSurfRefraction(beach, { iterations: 200 })
    const deep = deepWavenumber(period)
    const invariant = deep * Math.sin((incidence * Math.PI) / 180)
    let previousAngle = Infinity
    for (const column of [10, 40, 70, 100, 120, 135, 145]) {
      const depth = slope * (shoreColumn - column) * sampleMeters
      const expected = Math.asin(invariant / dispersionWavenumberOf(deep, depth))
      // Away from the south edge, whose plane wave is the swell's in deep water, not over the beach.
      for (const row of [300, 360]) {
        const at = row * columns + column
        const angle = Math.atan2(solution.directionY[at]!, solution.directionX[at]!)
        expect(Math.abs(angle - expected)).toBeLessThan((1.5 * Math.PI) / 180)
        // Along the shore the phase runs as the swell's: k sin θ = k₀ sin θ₀.
        const alongShore = (solution.phase[at + columns]! - solution.phase[at - columns]!) / (2 * sampleMeters) + invariant
        expect(Math.abs(alongShore / invariant - 1)).toBeLessThan(0.01)
        expect(solution.lit[at]).toBeGreaterThan(0.99)
      }
      const at = 330 * columns + column
      const angle = Math.atan2(solution.directionY[at]!, solution.directionX[at]!)
      expect(angle).toBeLessThan(previousAngle)
      previousAngle = angle
    }
    // Nearly head-on at the shore.
    expect(previousAngle).toBeLessThan((12 * Math.PI) / 180)
  })

  it('leaves the water behind an island in deep water unreached, and the open sea beside it reached', () => {
    const columns = 200
    const rows = 120
    const island = (column: number, row: number) => column >= 50 && column < 70 && row >= 50 && row < 70
    const solution = solveSurfRefraction(grid(columns, rows, 20, 8, 0, (column, row) => (island(column, row) ? 0 : 4000)))
    const lit = (column: number, row: number) => solution.lit[row * columns + column]!
    expect(lit(30, 60)).toBeGreaterThan(0.99)
    expect(lit(60, 20)).toBeGreaterThan(0.99)
    expect(lit(60, 100)).toBeGreaterThan(0.99)
    for (const column of [71, 80, 100, 120]) expect(lit(column, 60)).toBeLessThan(0.2)
    expect(lit(100, 20)).toBeGreaterThan(0.95)
    // Land is never reached.
    expect(solution.phase[60 * columns + 60]).toBe(1e9)
  })

  it('reaches the converged solution within the GPU solve’s iterations, even as simultaneous (Jacobi) updates', () => {
    // A 192-sample map (the depth cache's 768 texels coarsened by 4): a beach with a headland, an island off it.
    const samples = 192
    const sampleMeters = 16
    const depth = (column: number, row: number) => {
      const headland = 40 * Math.exp(-(((row - 96) / 20) ** 2))
      const fromShore = 170 - headland - column
      const island = (column - 70) ** 2 + (row - 140) ** 2 < 64
      return island ? 0 : Math.min(0.03 * fromShore * sampleMeters, 4000)
    }
    const map = grid(samples, samples, sampleMeters, 9, -20, depth)
    const reference = solveSurfRefraction(map, { iterations: 200 })
    const gpu = solveSurfRefraction(map, { ordering: 'jacobi', iterations: surfRefractionIterations(samples) })
    let largestPhase = 0
    let largestLit = 0
    for (let index = 0; index < samples * samples; index++) {
      if (reference.phase[index]! >= 5e8) continue
      largestPhase = Math.max(largestPhase, Math.abs(gpu.phase[index]! - reference.phase[index]!))
      largestLit = Math.max(largestLit, Math.abs(gpu.lit[index]! - reference.lit[index]!))
    }
    expect(largestPhase).toBeLessThan(0.05)
    expect(largestLit).toBeLessThan(0.05)
  })
})
