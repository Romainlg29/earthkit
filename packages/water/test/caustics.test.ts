import { describe, expect, it } from 'vitest'

import { resolveState } from '../src/waterState.js'
import {
  CAUSTIC_MAXIMUM_GAIN,
  causticFocusingPerMeter,
  causticIntensity,
  causticSourceOffset,
  REFRACTION_MAXIMUM_OFFSET_METERS,
  REFRACTION_MAXIMUM_TANGENT,
  refractedSeafloorOffset,
  refractedSunDirection,
  refractIntoWater,
  type PlaneVector,
} from '../src/waves/caustics.js'
import { WATER_INDEX_OF_REFRACTION } from '../src/waves/waveMeshDefinitions.js'

const UP: PlaneVector = { x: 0, y: 0, z: 1 }

const unit = (x: number, y: number, z: number): PlaneVector => {
  const length = Math.hypot(x, y, z)

  return { x: x / length, y: y / length, z: z / length }
}

describe('refraction into the water', () => {
  it('follows Snell: sin θt = sin θi / n, and stays unit', () => {
    for (const degrees of [0, 20, 45, 70, 89]) {
      const angle = (degrees * Math.PI) / 180
      const refracted = refractIntoWater({ x: Math.sin(angle), y: 0, z: -Math.cos(angle) }, UP)

      expect(Math.hypot(refracted.x, refracted.y, refracted.z)).toBeCloseTo(1, 10)
      expect(refracted.x).toBeCloseTo(Math.sin(angle) / WATER_INDEX_OF_REFRACTION, 10)
      expect(refracted.z).toBeLessThan(0)
    }
  })

  it('finds the seafloor straight below when looking straight down at a level surface', () => {
    const offset = refractedSeafloorOffset(UP, UP, 5)

    expect(offset.x).toBeCloseTo(0, 10)
    expect(offset.y).toBeCloseTo(0, 10)
  })

  it('finds it depth × tan θt away from the camera, bent towards the vertical', () => {
    // The camera to the south-west, looking down at 45°: the ray goes on north-east, steeper.
    const toCamera = unit(-1, -1, Math.SQRT2)
    const offset = refractedSeafloorOffset(toCamera, UP, 4)
    const refractedSine = Math.sin(Math.PI / 4) / WATER_INDEX_OF_REFRACTION
    const tangent = refractedSine / Math.sqrt(1 - refractedSine * refractedSine)

    expect(Math.hypot(offset.x, offset.y)).toBeCloseTo(4 * tangent, 6)
    expect(offset.x).toBeGreaterThan(0)
    expect(offset.y).toBeCloseTo(offset.x, 10)
    // Less than the unrefracted ray's 4 m.
    expect(Math.hypot(offset.x, offset.y)).toBeLessThan(4)
  })

  it('moves with the waves: a surface tilted towards the camera sends the ray elsewhere', () => {
    const toCamera = unit(-1, 0, 1)
    const level = refractedSeafloorOffset(toCamera, UP, 3)
    const tilted = refractedSeafloorOffset(toCamera, unit(-0.3, 0, 1), 3)

    expect(tilted.x).not.toBeCloseTo(level.x, 2)
  })

  it('bounds the offset at grazing angles and great depths', () => {
    const grazing = refractedSeafloorOffset(unit(-1, 0, 0.01), unit(0.6, 0, 1), 2)

    expect(Math.hypot(grazing.x, grazing.y)).toBeLessThanOrEqual(2 * REFRACTION_MAXIMUM_TANGENT + 1e-9)
    const deep = refractedSeafloorOffset(unit(-1, 0, 1), UP, 500)

    expect(Math.hypot(deep.x, deep.y)).toBeCloseTo(REFRACTION_MAXIMUM_OFFSET_METERS, 6)
    const none = refractedSeafloorOffset(unit(-1, 0, 1), UP, 0)

    expect(none).toEqual({ x: 0, y: 0 })
  })
})

describe('caustics', () => {
  it('refracts the sun towards the vertical', () => {
    expect(refractedSunDirection(UP)).toEqual({ x: 0, y: 0, z: 1 })
    const low = refractedSunDirection(unit(1, 0, 0.1))

    expect(low.z).toBeGreaterThan(0.6)
    expect(Math.hypot(low.x, low.y, low.z)).toBeCloseTo(1, 10)
  })

  it('focuses by 1 − 1/n per metre with the sun overhead, and not at night', () => {
    expect(causticFocusingPerMeter(UP)).toBeCloseTo(1 - 1 / WATER_INDEX_OF_REFRACTION, 10)
    expect(causticFocusingPerMeter(unit(1, 0, 0.5))).toBeGreaterThan(0)
    expect(causticFocusingPerMeter(unit(1, 0, -0.2))).toBe(0)
  })

  it('brightens under crests, darkens under troughs, and is 1 under a flat sea or at the surface', () => {
    const focusing = causticFocusingPerMeter(UP)

    expect(causticIntensity(0, 5, focusing)).toBe(1)
    expect(causticIntensity(-0.5, 0, focusing)).toBe(1)
    expect(causticIntensity(-0.2, 3, focusing)).toBeGreaterThan(1)
    expect(causticIntensity(0.2, 3, focusing)).toBeLessThan(1)
    // Where the rays meet, bounded.
    expect(causticIntensity(-1 / (focusing * 2), 2, focusing)).toBe(CAUSTIC_MAXIMUM_GAIN)
  })
})

describe('caustics, waves and the seafloor', () => {
  it('matches rays traced through a wave to first order', () => {
    // A long-crested wave h = A cos(k x), the sun overhead: trace each ray through the surface (Snell) to a seafloor D
    // deep, and compare the density they land with against the Laplacian's estimate.
    const amplitude = 0.01
    const wavenumber = (2 * Math.PI) / 1.5
    const depth = 2
    const focusing = causticFocusingPerMeter(UP)
    const land = (x: number): number => {
      const slope = -amplitude * wavenumber * Math.sin(wavenumber * x)
      const refracted = refractIntoWater({ x: 0, y: 0, z: -1 }, unit(-slope, 0, 1))

      return x + (refracted.x / -refracted.z) * depth
    }
    const step = 1e-4

    for (const x of [0, 0.2, 0.4, 0.75, 1.1]) {
      const traced = (2 * step) / (land(x + step) - land(x - step))
      const laplacian = -amplitude * wavenumber * wavenumber * Math.cos(wavenumber * x)

      expect(Math.abs(causticIntensity(laplacian, depth, focusing) / traced - 1)).toBeLessThan(0.02)
    }
  })

  it('keeps the light on the seafloor when read where the rays came from', () => {
    // Over a wave that focuses halfway (focusing × depth × A k² = 0.5), the seafloor's mean light is a flat sea's: read
    // straight above, the foci would be drawn as wide as the stretches they gather from, 15 % too bright.
    const focusing = causticFocusingPerMeter(UP)
    const depth = 2
    const wavenumber = (2 * Math.PI) / 0.8
    const amplitude = 0.5 / (focusing * depth * wavenumber * wavenumber)
    const samples = 4096
    let above = 0
    let traced = 0

    for (let index = 0; index < samples; index++) {
      const x = ((index + 0.5) / samples) * ((2 * Math.PI) / wavenumber)
      const laplacianAt = (point: number) => -amplitude * wavenumber * wavenumber * Math.cos(wavenumber * point)

      above += causticIntensity(laplacianAt(x), depth, focusing)
      const source = x + causticSourceOffset({ x: -amplitude * wavenumber * Math.sin(wavenumber * x), y: 0 }, depth, focusing).x

      traced += causticIntensity(laplacianAt(source), depth, focusing)
    }

    expect(above / samples).toBeGreaterThan(1.1)
    expect(Math.abs(traced / samples - 1)).toBeLessThan(0.05)
  })

  it('takes the caustics setting, physical by default, from 0 to 4', () => {
    expect(resolveState({}).caustics).toBe(1)
    expect(resolveState({ caustics: 0 }).caustics).toBe(0)
    expect(() => resolveState({ caustics: 5 })).toThrow(/caustics must be between 0/)
    expect(() => resolveState({ caustics: Number.NaN })).toThrow(/caustics/)
  })
})
