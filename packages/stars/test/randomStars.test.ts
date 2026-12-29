import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { createRandomStarCatalogue } from '../src/randomStars.js'

/** The north galactic pole in ICRS. */
const GALACTIC_POLE = new Vector3(-0.867_666_15, -0.198_076_37, 0.455_983_78)

describe('createRandomStarCatalogue', () => {
  const sky = createRandomStarCatalogue()

  it('makes as many stars per magnitude as the real sky, within the bounds asked', () => {
    expect(sky.count).toBeGreaterThan(8500)
    expect(sky.count).toBeLessThan(9500)
    const magnitudes = [...sky.magnitudes]

    expect(Math.min(...magnitudes)).toBeGreaterThanOrEqual(-1.5)
    expect(Math.max(...magnitudes)).toBeLessThanOrEqual(6.5)
    // The real sky has 93 stars brighter than 2.5.
    expect(magnitudes.filter(magnitude => magnitude < 2.5).length).toBeGreaterThan(60)
    expect(magnitudes.filter(magnitude => magnitude < 2.5).length).toBeLessThan(130)
  })

  it('crowds the Milky Way, and makes the same sky for the same seed', () => {
    const direction = new Vector3()
    let inBand = 0

    for (let star = 0; star < sky.count; star++) if (Math.abs(direction.fromArray(sky.directions, star * 3).dot(GALACTIC_POLE)) < 0.25) inBand++

    // A uniform sky puts a quarter of its stars there.
    expect(inBand / sky.count).toBeGreaterThan(0.35)
    expect([...createRandomStarCatalogue().directions.subarray(0, 30)]).toEqual([...sky.directions.subarray(0, 30)])
    expect([...createRandomStarCatalogue({ seed: 2 }).directions.subarray(0, 3)]).not.toEqual([...sky.directions.subarray(0, 3)])
  })

  it('mixes blue-white and orange stars', () => {
    const colors = [...sky.colorIndices]

    expect(colors.filter(color => color < 0.3).length / sky.count).toBeGreaterThan(0.3)
    expect(colors.filter(color => color > 0.9).length / sky.count).toBeGreaterThan(0.3)
  })
})
