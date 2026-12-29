import type { Atmosphere } from '@earthkit/globe'
import { NightSky } from '@earthkit/globe/atmosphere'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { Moon } from '../src/Moon.js'
import { getMoonTerrestrialPosition } from '../src/moonEphemeris.js'

/** The plugin with its link to an atmosphere opened up for the test. */
class TestMoon extends Moon {
  attach(atmosphere: Atmosphere | null): void {
    this.follow(atmosphere)
  }

  get earthshineShare(): number {
    return this.earthshine.value
  }
}

const atmosphereWith = (nightSky: NightSky, sunDirectionECEF: Vector3): Atmosphere => ({ context: { nightSky }, sunDirectionECEF }) as unknown as Atmosphere

describe('Moon', () => {
  it("places the night sky's Moon and draws its surface, and gives both back when removed", () => {
    const nightSky = new NightSky()
    const moon = new TestMoon()
    const date = new Date('2026-12-29T22:00:00Z')
    const revision = nightSky.revision

    moon.attach(atmosphereWith(nightSky, new Vector3(1, 0, 0)))
    expect(nightSky.moonEphemeris).toBe(moon)
    expect(nightSky.moonSurface).toBe(moon)
    expect(nightSky.revision).toBe(revision + 1)
    nightSky.update(date, new Vector3(1, 0, 0))
    expect(nightSky.moonPosition.value.distanceTo(getMoonTerrestrialPosition(date, new Vector3()))).toBeLessThan(1e-6)
    moon.attach(null)
    expect(nightSky.moonEphemeris).toBeNull()
    expect(nightSky.moonSurface).toBeNull()
  })

  it('takes the sky back when a second Moon that replaced it is removed', () => {
    const nightSky = new NightSky()
    const atmosphere = atmosphereWith(nightSky, new Vector3(1, 0, 0))
    const first = new TestMoon()
    const second = new TestMoon()

    first.attach(atmosphere)
    second.attach(atmosphere)
    expect(nightSky.moonSurface).toBe(second)
    first.attach(atmosphere)
    expect(nightSky.moonSurface).toBe(second)
    second.attach(null)
    first.attach(atmosphere)
    expect(nightSky.moonSurface).toBe(first)
    expect(nightSky.moonEphemeris).toBe(first)
  })

  it('lights the night side with earthshine near new moon, not at full moon', () => {
    const nightSky = new NightSky()
    const moon = new TestMoon()
    const date = new Date('2026-12-29T22:00:00Z')
    const towardsMoon = getMoonTerrestrialPosition(date, new Vector3()).normalize()

    moon.update(date)
    // The sun behind the Moon: new moon, a full Earth seen from it.
    moon.attach(atmosphereWith(nightSky, towardsMoon.clone()))
    // The Earth's light on the Moon, about a ten-thousandth of the sun's.
    expect(moon.earthshineShare).toBeGreaterThan(5e-5)
    expect(moon.earthshineShare).toBeLessThan(2e-4)
    moon.attach(atmosphereWith(nightSky, towardsMoon.clone().negate()))
    expect(moon.earthshineShare).toBeLessThan(1e-9)
    moon.earthshineIntensity.value = 0
    moon.attach(atmosphereWith(nightSky, towardsMoon.clone()))
    expect(moon.earthshineShare).toBe(0)
  })
})
