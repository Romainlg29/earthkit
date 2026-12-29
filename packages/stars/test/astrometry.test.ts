import { Matrix3, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { applyAberration, getCelestialToTerrestrialMatrix, getEarthRotationAngle, getEarthVelocity } from '../src/astrometry.js'

// ERFA (pyerfa 2.0.1.5, SOFA): c2t06a with no polar motion and UT1 = UTC, era00, epv00's barycentric velocity over c, with
// TT = UTC + 69.184 s. Regenerate with scripts/astrometry-reference.py.
const REFERENCES = [
  {
    date: '2000-01-01T12:00:00Z',
    matrix: [
      0.18155966330390946, -0.9833799307226497, -2.2647024198244047e-5, 0.9833799306142441, 0.1815596625565485, 3.1582851011112406e-5, -2.6946155767988303e-5,
      -2.800480088044344e-5, 0.9999999992448179,
    ],
    velocity: [-9.93516389315163e-5, -1.6778734898019383e-5, -7.274401859434636e-6],
    earthRotationAngle: 4.894961212823756,
  },
  {
    date: '2026-12-29T15:30:00Z',
    matrix: [
      0.8682469199247987, -0.49612707670652295, -0.0022824985738838476, 0.496125285626111, 0.8682499197348877, -0.0013333577054121326, 0.002643294064159885,
      2.5278463972766563e-5, 0.9999965061726414,
    ],
    velocity: [-0.00010007971485478457, -1.2267839986020674e-5, -5.314416996609564e-6],
    earthRotationAngle: 5.764052860765865,
  },
  {
    date: '1985-03-10T03:00:00Z',
    matrix: [
      -0.8393483578448243, -0.5435925506978893, -0.001213675804933072, 0.5435919332879032, -0.8393492348377586, 0.000819781427561059, -0.0014643249354343475,
      2.833781782673993e-5, 0.9999989274741506,
    ],
    velocity: [-1.9447360082440707e-5, -9.001781747535685e-5, -3.902606145429135e-5],
    earthRotationAngle: 3.716304010915927,
  },
  {
    date: '2049-07-04T21:15:30Z',
    matrix: [
      -0.4762753823809342, -0.8792932544792681, 0.0022655606706296046, 0.8792828433147839, -0.4762807685741396, -0.004279128263599936, 0.004841651594693818,
      -4.597482182977508e-5, 0.999988278079374,
    ],
    velocity: [9.539490255947597e-5, 1.9648627263010853e-5, 8.51454963024e-6],
    earthRotationAngle: 4.21596891069062,
  },
]

const ARCSECOND = Math.PI / (180 * 3600)

/** The largest angle, radians, by which two rotations (row-major) move any of the three axes apart. */
const largestAxisAngle = (matrix: Matrix3, reference: number[]): number => {
  let largest = 0

  for (let axis = 0; axis < 3; axis++) {
    const unit = new Vector3().setComponent(axis, 1)
    const ours = unit.clone().applyMatrix3(matrix)
    const theirs = new Vector3(reference[axis], reference[3 + axis], reference[6 + axis])

    largest = Math.max(largest, ours.angleTo(theirs))
  }

  return largest
}

describe('astrometry', () => {
  it.each(REFERENCES)('turns the celestial frame into the earth frame as SOFA does on $date', ({ date, matrix }) => {
    const ours = getCelestialToTerrestrialMatrix(new Date(date), new Matrix3())

    // IAU 2000B against 2000A and s = −XY/2: a few milliarcseconds.
    expect(largestAxisAngle(ours, matrix)).toBeLessThan(0.01 * ARCSECOND)
  })

  it.each(REFERENCES)('gives the Earth rotation angle on $date', ({ date, earthRotationAngle }) => {
    expect(getEarthRotationAngle(new Date(date))).toBeCloseTo(earthRotationAngle, 8)
  })

  it('turns 15 arcseconds per second of UT1 − UTC', () => {
    const date = new Date('2026-01-01T00:00:00Z')
    const turn = getEarthRotationAngle(date, 1) - getEarthRotationAngle(date)

    expect(turn / ARCSECOND).toBeCloseTo(15.041, 2)
  })

  it.each(REFERENCES)('aberrates a star as the barycentric velocity does on $date', ({ date, velocity }) => {
    const ours = getEarthVelocity(new Date(date), new Vector3())
    const theirs = new Vector3(...velocity)

    for (const star of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0.6, 0.8), new Vector3(-0.3, -0.4, 0.866).normalize()]) {
      const ourPlace = applyAberration(star.clone(), ours)
      const theirPlace = applyAberration(star.clone(), theirs)

      // The aberration itself is up to 20.5″; the velocity from the sun's orbit puts it within a few hundredths.
      expect(ourPlace.angleTo(theirPlace)).toBeLessThan(0.05 * ARCSECOND)
    }
  })
})
