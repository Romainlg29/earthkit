import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getAirglowPathKilometers, NightSky } from '../src/atmosphere/NightSky.js'
import { Atmosphere } from '../src/core/Atmosphere.js'

const radius = 6360
const ground = new Vector3(0, 0, radius + 0.1)

const towards = (zenithDegrees: number): Vector3 => {
  const angle = (zenithDegrees * Math.PI) / 180

  return new Vector3(Math.sin(angle), 0, Math.cos(angle))
}

describe('airglow', () => {
  it('crosses the 10 km shell straight up, and brightens towards the horizon as the van Rhijn law says', () => {
    expect(getAirglowPathKilometers(ground, towards(0), radius)).toBeCloseTo(10, 3)
    // The van Rhijn factor at 60°, 1 / sqrt(1 - (R / (R + h))² sin² z), is about 1.92 for a layer at 95 km.
    expect(getAirglowPathKilometers(ground, towards(60), radius) / 10).toBeCloseTo(1.92, 1)
    const horizon = getAirglowPathKilometers(ground, towards(90), radius) / 10

    expect(horizon).toBeGreaterThan(5)
    expect(horizon).toBeLessThan(7)
  })

  it('shows nothing towards the ground, and from orbit glows brightest along the limb, only on the near side', () => {
    expect(getAirglowPathKilometers(ground, towards(120), radius)).toBe(0)
    const orbit = new Vector3(0, 0, radius + 400)
    // Grazing the shell's middle (95 km up): far longer than straight down through it.
    const tangent = Math.asin((radius + 95) / (radius + 400))
    const grazing = getAirglowPathKilometers(orbit, new Vector3(Math.sin(tangent), 0, -Math.cos(tangent)), radius)

    expect(grazing).toBeGreaterThan(300)
    expect(getAirglowPathKilometers(orbit, new Vector3(0, 0, -1), radius)).toBeCloseTo(10, 3)
    // Above the shell's top, nothing.
    const above = Math.asin((radius + 120) / (radius + 400))

    expect(getAirglowPathKilometers(orbit, new Vector3(Math.sin(above), 0, -Math.cos(above)), radius)).toBe(0)
  })

  it('takes its brightness from the options and the atmosphere', () => {
    expect(new NightSky().airglowIntensity.value).toBe(1)
    const atmosphere = new Atmosphere({ cache: false, stars: { airglowIntensity: 0 } })

    expect(atmosphere.airglowIntensity).toBe(0)
    atmosphere.airglowIntensity = 2
    expect(atmosphere.context.nightSky.airglowIntensity.value).toBe(2)
  })
})
