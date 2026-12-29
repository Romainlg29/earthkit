import { getMeanEclipticToCelestialMatrix } from '@earthkit/stars'
import { Matrix3, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getMoonCelestialPosition, getMoonEclipticPlace, getMoonTerrestrialPosition } from '../src/moonEphemeris.js'
import { getLibration, getMoonOrientation } from '../src/moonOrientation.js'

const ARCSECOND = Math.PI / (180 * 3600)
const DEGREE = Math.PI / 180

// ERFA's moon98 and c2t06a (scripts/moon-reference.py), kilometres.
const REFERENCES = [
  {
    date: '1992-04-11T23:58:50.816Z',
    celestial: [-252124.12563993197, 253974.97321113996, 87497.6235049759],
    terrestrial: [148564.77754814803, -325524.81807214057, 87680.07503125795],
  },
  {
    date: '2026-12-29T22:00:00Z',
    celestial: [-378784.7818017286, 25356.43944161342, -11024.551814623632],
    terrestrial: [-118229.72796589762, 360720.845568042, -12025.127285786597],
  },
  {
    date: '2041-06-15T03:30:00Z',
    celestial: [19335.9773596392, -327211.717673275, -169071.8566264484],
    terrestrial: [242593.05908632884, -220489.12830820237, -168996.54696853383],
  },
  {
    date: '1975-03-01T12:00:00Z',
    celestial: [-322091.4991404298, -154994.19933603777, -88120.38996018922],
    terrestrial: [-245283.85963147957, -260263.72552920665, -87349.64310761156],
  },
]

// Meeus, Astronomical Algorithms, examples 47.a and 53.a: 1992 April 12, 0h TT.
const MEEUS_DATE = new Date('1992-04-11T23:58:50.816Z')

describe("the Moon's place", () => {
  it.each(REFERENCES)("is ERFA's moon98 on $date, in the celestial frame and the earth's", ({ date, celestial, terrestrial }) => {
    const ours = getMoonCelestialPosition(new Date(date), new Vector3())
    const expected = new Vector3(...celestial)

    expect(ours.angleTo(expected)).toBeLessThan(0.01 * ARCSECOND)
    expect(Math.abs(ours.length() - expected.length())).toBeLessThan(0.001)
    // The earth's frame through @earthkit/stars' IAU 2000B nutation, against c2t06a: a few hundredths of an arcsecond.
    expect(getMoonTerrestrialPosition(new Date(date), new Vector3()).angleTo(new Vector3(...terrestrial))).toBeLessThan(0.05 * ARCSECOND)
  })

  it("is Meeus' worked example", () => {
    const place = getMoonEclipticPlace(MEEUS_DATE, { longitudeRadians: 0, latitudeRadians: 0, distanceKilometers: 0 })

    // Example 47.a: λ = 133.162655°, β = −3.229126°, Δ = 368 409.7 km (ERFA's arguments differ from Meeus' by under 1″).
    expect(Math.abs(place.longitudeRadians - 133.162655 * DEGREE)).toBeLessThan(1 * ARCSECOND)
    expect(Math.abs(place.latitudeRadians + 3.229126 * DEGREE)).toBeLessThan(1 * ARCSECOND)
    expect(place.distanceKilometers).toBeCloseTo(368_409.7, 0)
  })

  it('turns the ecliptic of date into the celestial frame as ERFA does', () => {
    const ours = getMeanEclipticToCelestialMatrix(MEEUS_DATE, new Matrix3()).elements
    const expected = new Matrix3().set(
      ...([
        0.9999982278933093, -0.001882606559283476, -1.6685122675820022e-6, 0.0017265810292266528, 0.9174735335202411, -0.3977930796379348,
        0.0007504186768098107, 0.3977923718253353, 0.9174751581320246,
      ] as [number, number, number, number, number, number, number, number, number]),
    ).elements

    for (let index = 0; index < 9; index++) expect(ours[index]).toBeCloseTo(expected[index]!, 12)
  })
})

describe("the Moon's orientation", () => {
  it("is a rotation with the pole near the ecliptic's", () => {
    const orientation = getMoonOrientation(MEEUS_DATE, new Matrix3())

    expect(orientation.determinant()).toBeCloseTo(1, 12)
    const pole = new Vector3(0, 0, 1).applyMatrix3(orientation.clone().transpose())
    const eclipticPole = new Vector3(0, -Math.sin(23.44 * DEGREE), Math.cos(23.44 * DEGREE))

    // The Moon's equator is tilted 1.54° to the ecliptic.
    expect(pole.angleTo(eclipticPole) / DEGREE).toBeCloseTo(1.54, 1)
  })

  it("gives Meeus' libration", () => {
    const libration = getLibration(MEEUS_DATE, getMoonCelestialPosition(MEEUS_DATE, new Vector3()), { longitudeRadians: 0, latitudeRadians: 0 })

    // Example 53.a: l = −1.23°, b = +4.20° (optical and physical libration together).
    expect(libration.longitudeRadians / DEGREE).toBeCloseTo(-1.23, 1)
    expect(libration.latitudeRadians / DEGREE).toBeCloseTo(4.2, 1)
  })
})
