import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { StarCatalogue } from '../src/StarCatalogue.js'
import { Stars } from '../src/Stars.js'

const ARCSECOND = Math.PI / (180 * 3600)

// Their J2000 places and proper motions in the Bright Star Catalogue (HR numbers), and HR 4550, its fastest star.
const CATALOGUE = StarCatalogue.fromStars([
  {
    number: 424,
    rightAscensionDegrees: 37.952917,
    declinationDegrees: 89.264167,
    magnitude: 2.02,
    colorIndex: 0.6,
    properMotionRightAscensionMilliarcsecondsPerYear: 38,
    properMotionDeclinationMilliarcsecondsPerYear: -15,
  },
  {
    number: 2491,
    rightAscensionDegrees: 101.287083,
    declinationDegrees: -16.716111,
    magnitude: -1.46,
    colorIndex: 0,
    properMotionRightAscensionMilliarcsecondsPerYear: -553,
    properMotionDeclinationMilliarcsecondsPerYear: -1205,
  },
  {
    number: 4550,
    rightAscensionDegrees: 178.245,
    declinationDegrees: 37.718611,
    magnitude: 6.45,
    colorIndex: 0.75,
    properMotionRightAscensionMilliarcsecondsPerYear: 4003,
    properMotionDeclinationMilliarcsecondsPerYear: -5813,
  },
  {
    number: 5340,
    rightAscensionDegrees: 213.915417,
    declinationDegrees: 19.1825,
    magnitude: -0.04,
    colorIndex: 1.23,
    properMotionRightAscensionMilliarcsecondsPerYear: -1093,
    properMotionDeclinationMilliarcsecondsPerYear: -1998,
  },
  {
    number: 7001,
    rightAscensionDegrees: 279.234583,
    declinationDegrees: 38.783611,
    magnitude: 0.03,
    colorIndex: 0,
    properMotionRightAscensionMilliarcsecondsPerYear: 202,
    properMotionDeclinationMilliarcsecondsPerYear: 286,
  },
])

// ERFA's apparent places (scripts/apparent-place-reference.py), in the earth's frame without polar motion.
const PLACES = [
  { number: 2491, name: 'Sirius', date: '2026-12-29T22:00:00Z', direction: [0.8010530112339794, 0.5246172632527815, -0.28825474894637193] },
  { number: 424, name: 'Polaris', date: '2026-12-29T22:00:00Z', direction: [0.010056422669901113, -0.0039018433251476504, 0.9999418202984364] },
  { number: 5340, name: 'Arcturus', date: '2041-06-15T03:30:00Z', direction: [-0.1950916911399611, -0.9253477654255738, 0.3250703694126045] },
  { number: 7001, name: 'Vega', date: '1995-02-01T00:00:00Z', direction: [-0.6643793655655552, 0.4078490733567696, 0.6263059890921806] },
]

describe('Stars', () => {
  const stars = new Stars({ catalogue: CATALOGUE })

  it.each(PLACES)('places $name where ERFA does on $date', ({ number, date, direction }) => {
    stars.update(new Date(date))
    const ours = stars.getApparentDirection(stars.catalogue.findNumber(number), new Vector3())

    // Light deflection by the sun (milliarcseconds this far from it) and our model's few hundredths.
    expect(ours.angleTo(new Vector3(...direction))).toBeLessThan(0.1 * ARCSECOND)
  })

  it('reports what it draws', () => {
    stars.update(new Date('2026-01-01T00:00:00Z'))
    const writes = stars.inspect()

    expect(writes).toMatchObject({ stars: 5, faintestMagnitude: 100 })
  })

  it('warns once when the date is too far for its fastest stars to stay in their cells', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const far = new Stars({ catalogue: CATALOGUE })

    far.update(new Date('2090-01-01T00:00:00Z'))
    expect(warn).not.toHaveBeenCalled()
    far.update(new Date('2110-01-01T00:00:00Z'))
    far.update(new Date('2120-01-01T00:00:00Z'))
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    far.dispose()
  })
})
