import type { Vector3 } from 'three'
import { Vector2 } from 'three'
import { float } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { WaveSurfRefraction } from '../src/waves/WaveSurfRefraction.js'

import { deepWavenumber } from '../src/waves/surf.js'
import { dispersionWavenumberOf, SURF_REFRACTION_ITERATIONS_PER_FRAME, surfRefractionOpenEdges, surfRefractionIterations } from '../src/waves/surfRefraction.js'
import { solveSurfRefraction, type SurfRefractionGrid } from '../src/waves/surfRefractionSolve.js'

const GRAVITY = 9.81

/** The dispersion relation solved by bisection: ω² = g k tanh(k h). */
const exactWavenumber = (periodSeconds: number, depthMeters: number): number => {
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

const grid = (options: {
  columns: number
  rows: number
  sampleMeters: number
  periodSeconds: number
  directionDegrees: number
  depth: (column: number, row: number) => number
}): SurfRefractionGrid => {
  const { columns, rows, sampleMeters, periodSeconds, directionDegrees, depth } = options
  const depthMeters = new Float64Array(columns * rows)

  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) depthMeters[row * columns + column] = depth(column, row)

  const radians = (directionDegrees * Math.PI) / 180

  return {
    columns,
    rows,
    sampleMeters,
    depthMeters,
    deepWavenumber: deepWavenumber(periodSeconds),
    directionX: Math.cos(radians),
    directionY: Math.sin(radians),
  }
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
})

describe('surf refraction, edges and plane waves', () => {
  it('opens the edges the swell comes in over or runs along, closes those it leaves by, whatever the rounding', () => {
    // West: entering; east: leaving; south and north: along.
    expect(surfRefractionOpenEdges(1, 0)).toEqual([true, false, true, true])
    // 270° turned to radians leaves 2e-16 north: still along the south and north edges.
    const radians = Math.PI / 2 - ((270 + 180) * Math.PI) / 180

    expect(surfRefractionOpenEdges(Math.cos(radians), Math.sin(radians))).toEqual([true, false, true, true])
    expect(surfRefractionOpenEdges(Math.cos(radians), -Math.sin(radians))).toEqual([true, false, true, true])
  })

  it('keeps the plane wave k₀ d·x over a deep flat bottom, at any angle', () => {
    for (const direction of [0, 30, 45, 117, 200, 300]) {
      const solution = solveSurfRefraction(grid({ columns: 40, rows: 30, sampleMeters: 25, periodSeconds: 8, directionDegrees: direction, depth: () => 4000 }))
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
})

describe('surf refraction, beaches', () => {
  it('bends the crests towards parallel to a sloping beach, as Snell says (sin θ / c constant)', () => {
    // A beach along the east, sloping at 1 in 50; swell from the south-west, 40° off the shore's normal.
    const columns = 160
    const rows = 420
    const sampleMeters = 10
    const shoreColumn = 150
    const slope = 0.02
    const period = 10
    const incidence = 40
    const beach = grid({
      columns,
      rows,
      sampleMeters,
      periodSeconds: period,
      directionDegrees: incidence,
      depth: column => slope * (shoreColumn - column) * sampleMeters,
    })
    const solution = solveSurfRefraction(beach, { iterations: 200 })
    const deep = deepWavenumber(period)
    const invariant = deep * Math.sin((incidence * Math.PI) / 180)
    let previousAngle = Infinity

    for (const column of [10, 40, 70, 100, 120, 135, 145]) {
      const depth = slope * (shoreColumn - column) * sampleMeters
      const expected = Math.asin(invariant / dispersionWavenumberOf(deep, depth))

      // Near the south edge too, where the beach runs out past it: its ghosts carry the refracted phase.
      for (const row of [2, 20, 100, 300, 360]) {
        const at = row * columns + column
        const angle = Math.atan2(solution.directionY[at]!, solution.directionX[at]!)

        expect(Math.abs(angle - expected)).toBeLessThan((1.5 * Math.PI) / 180)
        // Along the shore the phase runs as the swell's: k sin θ = k₀ sin θ₀.
        const alongShore = (solution.phase[at + columns]! - solution.phase[at - columns]!) / (2 * sampleMeters) + invariant

        // Within 2 % in the edge's first rows (0.0005 rad/m off), where its ghosts' differences from the solver's show.
        expect(Math.abs(alongShore / invariant - 1)).toBeLessThan(row < 30 ? 0.02 : 0.01)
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
})

describe('surf refraction, open edges and islands', () => {
  it('meets a beach running out past the open edges head-on, right up to them', () => {
    // A north–south beach 1 in 50 at 8 m samples, a 10 s swell from the west (270°, rounded): the south and north edges
    // run along the swell and cross the beach.
    const samples = 192
    const sampleMeters = 8
    const shoreColumn = 180
    const radians = Math.PI / 2 - ((270 + 180) * Math.PI) / 180
    const depthMeters = new Float64Array(samples * samples)

    for (let row = 0; row < samples; row++) {
      for (let column = 0; column < samples; column++) depthMeters[row * samples + column] = 0.02 * (shoreColumn - column) * sampleMeters
    }

    const solution = solveSurfRefraction(
      {
        columns: samples,
        rows: samples,
        sampleMeters,
        depthMeters,
        deepWavenumber: deepWavenumber(10),
        directionX: Math.cos(radians),
        directionY: Math.sin(radians),
      },
      { iterations: 200 },
    )

    for (const row of [0, 2, 20, 60, 96, 170, 189, 191]) {
      for (const column of [20, 100, 170, 178]) {
        const at = row * samples + column
        const angle = Math.abs(Math.atan2(solution.directionY[at]!, solution.directionX[at]!))

        expect(angle).toBeLessThan((0.5 * Math.PI) / 180)
        // The same phase along the shore: as in the map's middle row.
        expect(Math.abs(solution.phase[at]! - solution.phase[96 * samples + column]!)).toBeLessThan(5e-3)
      }
    }
  })
})

describe('surf refraction, islands and convergence', () => {
  it('leaves the water behind an island in deep water unreached, and the open sea beside it reached', () => {
    const columns = 200
    const rows = 120
    const island = (column: number, row: number) => column >= 50 && column < 70 && row >= 50 && row < 70
    const solution = solveSurfRefraction(
      grid({ columns, rows, sampleMeters: 20, periodSeconds: 8, directionDegrees: 0, depth: (column, row) => (island(column, row) ? 0 : 4000) }),
    )
    const lit = (column: number, row: number) => solution.lit[row * columns + column]!

    expect(lit(30, 60)).toBeGreaterThan(0.99)
    expect(lit(60, 20)).toBeGreaterThan(0.99)
    expect(lit(60, 100)).toBeGreaterThan(0.99)
    for (const column of [71, 80, 100, 120]) expect(lit(column, 60)).toBeLessThan(0.2)

    expect(lit(100, 20)).toBeGreaterThan(0.95)
    // Land is never reached.
    expect(solution.phase[60 * columns + 60]).toBe(1e9)
  })
})

describe('surf refraction, convergence', () => {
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
    const map = grid({ columns: samples, rows: samples, sampleMeters, periodSeconds: 9, directionDegrees: -20, depth })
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

describe('WaveSurfRefraction', () => {
  /** A plane laid with its anchor `anchorX` metres east of the first one (no turn): enough to follow a re-anchor. */
  const fakeSurface = () => {
    const surface = {
      anchorVersion: 1,
      anchorX: 0,
      planeOrigin: (target: Vector3) => target.set(surface.anchorX, 0, 0),
      planePosition: (earth: Vector3, target: Vector2) => target.set(earth.x - surface.anchorX, earth.y),
      planeDirectionToEarth: (direction: Vector3) => direction,
    }

    return surface
  }

  it('keeps the crests on the Earth when the plane is laid again: the published solve moves along, the next agrees', () => {
    const surface = fakeSurface()
    const cache = { texels: 32, version: 0, valid: { value: 1 }, halfSizeMeters: { value: 1000 }, centre: { value: new Vector2(300, -200) } }
    const refraction = new WaveSurfRefraction(cache as never, surface as never, () => ({
      depthMeters: float(10) as never,
      water: float(1) as never,
    })) as unknown as {
      publish(now: number): void
      reproject(): void
      solveCornerX: number
      solveCornerY: number
      solveSize: number
      solveDeep: number
      solveAnchorVersion: number
      solveDirection: { value: Vector2 }
      corner: { value: Vector2 }
      cornerPhase: { value: number }
      deepWavenumber: { value: number }
      direction: { value: Vector2 }
      valid: { value: number }
    }
    const deep = deepWavenumber(10)
    const lay = (cornerX: number, cornerY: number) => {
      refraction.solveCornerX = cornerX
      refraction.solveCornerY = cornerY
      refraction.solveSize = 2000
      refraction.solveDeep = deep
      refraction.solveAnchorVersion = surface.anchorVersion
      refraction.solveDirection.value.set(Math.cos(0.6), Math.sin(0.6))
      refraction.publish(0)
    }
    // The plane wave's phase at a point of the Earth (east, north of the first anchor), as the mesh reconstructs it.
    const phaseAt = (earthX: number, earthY: number) => {
      const planeX = earthX - surface.anchorX
      const local = new Vector2(planeX, earthY).sub(refraction.corner.value)

      return refraction.cornerPhase.value + refraction.deepWavenumber.value * local.dot(refraction.direction.value)
    }
    const turns = (value: number) => value - 2 * Math.PI * Math.round(value / (2 * Math.PI))

    lay(-700, -1200)
    const before = phaseAt(450, 80)

    // The plane is laid again 20 km east (its x shrinks by 20 000 m).
    surface.anchorX = 20_000
    surface.anchorVersion++
    refraction.reproject()
    expect(refraction.valid.value).toBe(1)
    expect(refraction.corner.value.x).toBeCloseTo(-20_700, 6)
    expect(turns(phaseAt(450, 80) - before)).toBeCloseTo(0, 6)
    // A solve over the new plane's square puts the crests in the same places.
    lay(-20_300, -1100)
    expect(turns(phaseAt(450, 80) - before)).toBeCloseTo(0, 6)
  })
})
