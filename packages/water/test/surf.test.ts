import { describe, expect, it } from 'vitest'

import { float, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { resolveState } from '../src/waterState.js'
import { WaveMesh } from '../src/waves/WaveMesh.js'
import { type WaveMeshGround } from '../src/waves/waveMeshDefinitions.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'
import { peakPeriodSeconds } from '../src/waves/spectrum.js'
import {
  deepWavenumber,
  shallowWavenumber,
  shoalingCoefficient,
  SURF_BEACH_SLOPE,
  SURF_HEIGHT_SHARE,
  SURF_MAXIMUM_PERIOD_SECONDS,
  SURF_MINIMUM_PERIOD_SECONDS,
  surfPhase,
} from '../src/waves/surf.js'

const GRAVITY = 9.81

/** The dispersion relation solved exactly (Newton's method): ω² = g k tanh(k h). */
const exactWavenumber = (periodSeconds: number, depthMeters: number): number => {
  const frequency = (2 * Math.PI) / periodSeconds
  let k = frequency / Math.sqrt(GRAVITY * depthMeters)

  for (let step = 0; step < 50; step++) {
    const tanhValue = Math.tanh(k * depthMeters)
    const residual = GRAVITY * k * tanhValue - frequency ** 2
    const df = GRAVITY * tanhValue + GRAVITY * k * depthMeters * (1 - tanhValue * tanhValue)

    k -= residual / df
  }

  return k
}

describe('surf', () => {
  it('gives the JONSWAP peak period from the wind and fetch', () => {
    // ωp = 22 (g²/(U F))^(1/3): 10 m/s over 200 km peaks near 7.9 s.
    expect(peakPeriodSeconds(10, 200_000)).toBeCloseTo(7.85, 1)
    expect(peakPeriodSeconds(20, 200_000)).toBeGreaterThan(peakPeriodSeconds(10, 200_000))
    expect(peakPeriodSeconds(0, 200_000)).toBe(0)
  })

  it('shortens the waves over the shallows within 5 % of the dispersion relation', () => {
    const deep = deepWavenumber(8)

    expect(deep).toBeCloseTo(((2 * Math.PI) / 8) ** 2 / GRAVITY, 10)
    for (const depth of [0.5, 2, 5, 10, 30, 100]) {
      const approximate = shallowWavenumber(deep, depth)

      expect(Math.abs(approximate / exactWavenumber(8, depth) - 1)).toBeLessThan(0.05)
    }

    expect(shallowWavenumber(deep, 1000)).toBeCloseTo(deep, 6)
    expect(shallowWavenumber(deep, 2)).toBeGreaterThan(shallowWavenumber(deep, 10))
  })
})

describe('surf, shoaling', () => {
  it('shoals: about 1 in deep water, least near kh 1.3, taller towards the shore', () => {
    expect(shoalingCoefficient(10)).toBeCloseTo(1, 3)
    expect(shoalingCoefficient(1.3)).toBeCloseTo(0.913, 2)
    expect(shoalingCoefficient(0.2)).toBeGreaterThan(shoalingCoefficient(0.5))
    expect(shoalingCoefficient(0.5)).toBeGreaterThan(1)
  })

  it('has a phase whose rate is the local wavenumber over a sloping beach', () => {
    const deep = deepWavenumber(10)
    const slope = 0.03

    for (const distance of [10, 30, 100, 400, 2000]) {
      const step = 0.01
      const rate = (surfPhase(deep, distance + step, slope) - surfPhase(deep, distance - step, slope)) / (2 * step)

      expect(Math.abs(rate / shallowWavenumber(deep, distance * slope) - 1)).toBeLessThan(0.06)
    }

    expect(surfPhase(deep, 0, slope)).toBe(0)
  })
})

describe('surf, the sea state', () => {
  it('takes the surf from the sea state, and from the settings', () => {
    const breeze = resolveState({ preset: 'breeze' })

    expect(breeze.surfHeightMeters).toBeCloseTo(breeze.significantWaveHeightMeters * SURF_HEIGHT_SHARE, 6)
    expect(breeze.surfPeriodSeconds).toBeGreaterThanOrEqual(SURF_MINIMUM_PERIOD_SECONDS)
    expect(breeze.surfPeriodSeconds).toBeLessThanOrEqual(SURF_MAXIMUM_PERIOD_SECONDS)
    expect(resolveState({ surfHeightMeters: 0 }).surfHeightMeters).toBe(0)
    expect(resolveState({ surfHeightMeters: 1.5, surfPeriodSeconds: 12 })).toMatchObject({ surfHeightMeters: 1.5, surfPeriodSeconds: 12 })
    expect(resolveState({ waves: false, surfHeightMeters: 2 }).surfHeightMeters).toBe(0)
    expect(() => resolveState({ surfHeightMeters: -1 })).toThrow(/surfHeightMeters must be between 0/)
    expect(() => resolveState({ surfPeriodSeconds: 1 })).toThrow(/surfPeriodSeconds must be between 2 and 30/)
  })

  it('brings the surf in from the taller of the wind sea and the swell, or from the setting', () => {
    expect(resolveState({ windDirectionDegrees: 200 }).surfDirectionDegrees).toBe(200)
    // A tall swell from the north-west leads; a low one leaves the wind's.
    expect(resolveState({ preset: 'breeze', windDirectionDegrees: 200, swell: { heightMeters: 3, directionDegrees: 315 } }).surfDirectionDegrees).toBe(315)
    expect(
      resolveState({ preset: 'breeze', windSpeedMetersPerSecond: 15, windDirectionDegrees: 200, swell: { heightMeters: 0.2, directionDegrees: 315 } })
        .surfDirectionDegrees,
    ).toBe(200)
    expect(resolveState({ surfDirectionDegrees: 45 }).surfDirectionDegrees).toBe(45)
    expect(() => resolveState({ surfDirectionDegrees: Number.NaN })).toThrow(/surfDirectionDegrees must be a finite number/)
  })
})

describe('surf, the seafloor and swell', () => {
  it('shows a seafloor sloping from the shore by default, at the slope given', () => {
    expect(resolveState({})).toMatchObject({ seafloorFromShore: true, seafloorSlope: SURF_BEACH_SLOPE })
    expect(resolveState({ seafloorFromShore: false, seafloorSlope: 0.1 })).toMatchObject({ seafloorFromShore: false, seafloorSlope: 0.1 })
    expect(() => resolveState({ seafloorSlope: 0 })).toThrow(/seafloorSlope must be between 0.002 and 0.5/)
    expect(() => resolveState({ seafloorSlope: 1 })).toThrow(/seafloorSlope must be between 0.002 and 0.5/)
  })

  it('takes the swell into the sea state and the surf, at the swell period when the swell is taller', () => {
    const breeze = resolveState({ preset: 'breeze' })
    const swell = resolveState({ preset: 'breeze', swell: { heightMeters: 2, periodSeconds: 14 } })

    expect(swell.swell).toEqual({ heightMeters: 2, periodSeconds: 14, directionDegrees: 270 })
    expect(swell.significantWaveHeightMeters).toBeCloseTo(Math.hypot(breeze.significantWaveHeightMeters, 2), 6)
    expect(swell.surfHeightMeters).toBeCloseTo(Math.hypot(breeze.surfHeightMeters, 2), 6)
    expect(swell.surfPeriodSeconds).toBe(14)
    // A low swell under a fresh wind: the wind's period still sets the surf.
    const low = resolveState({ preset: 'storm', swell: { heightMeters: 0.3 } })

    expect(low.surfPeriodSeconds).toBe(resolveState({ preset: 'storm' }).surfPeriodSeconds)
    expect(low.swell?.periodSeconds).toBe(12)
    // The presets: a calm sea heaves on a swell; none for the default; null or a zero height removes it.
    expect(resolveState({ preset: 'calm' }).swell?.heightMeters).toBeGreaterThan(0)
    expect(breeze.swell).toBeNull()
    expect(resolveState({ preset: 'calm', swell: null }).swell).toBeNull()
    expect(resolveState({ swell: { heightMeters: 0 } }).swell).toBeNull()
    expect(() => resolveState({ swell: { heightMeters: 20 } })).toThrow(/swell.heightMeters must be between 0 and 15/)
    expect(() => resolveState({ swell: { heightMeters: 1, periodSeconds: 25 } })).toThrow(/swell.periodSeconds must be between 4 and 20/)
  })
})

describe('surf, the mesh shading', () => {
  it('hands the surf zone to the mesh shading, and patterns its foam only with detail', () => {
    let ground: WaveMeshGround | undefined

    // Constructing the mesh runs the shading callback, which is what this test reads
    // oxlint-disable-next-line no-new
    new WaveMesh(new WaveSurface(), (_waves, given) => {
      ground = given

      return { color: undefined as never, roughness: undefined as never }
    })
    expect(ground?.surfZone).toBeDefined()
    const density = float(0.5) as unknown as Node<'float'>
    const plane = vec2(0, 0) as unknown as Node<'vec2'>
    // Patterned or not by a uniform the shader branches on, so a quality change needs no new shader.
    const surface = new WaveSurface({ detail: false })

    expect(surface.patternFoam(plane, density)).not.toBe(density)
    expect(surface.detailWeight.value).toBe(0)
    surface.setLevel({ detail: true })
    expect(surface.detailWeight.value).toBe(1)
  })
})
