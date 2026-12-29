import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { StarCatalogue } from '../src/StarCatalogue.js'
import { writeStarColor } from '../src/starColor.js'
import { buildStarGrid, getStarCell } from '../src/starGrid.js'

const MILLIARCSECOND = Math.PI / (180 * 3600 * 1000)

describe('StarCatalogue', () => {
  const catalogue = StarCatalogue.fromStars([
    { rightAscensionDegrees: 279.2347, declinationDegrees: 38.7837, magnitude: 0.03, colorIndex: 0, number: 91262 },
    {
      rightAscensionDegrees: 269.4521,
      declinationDegrees: 4.6934,
      magnitude: 9.54,
      colorIndex: 1.57,
      properMotionRightAscensionMilliarcsecondsPerYear: -798.58,
      properMotionDeclinationMilliarcsecondsPerYear: 10_328.12,
      number: 87937,
    },
    { rightAscensionDegrees: 101.2872, declinationDegrees: -16.7161, magnitude: -1.46, number: 32349 },
  ])

  it('sorts the stars brightest first and finds them by their number', () => {
    expect([...catalogue.magnitudes]).toEqual([expect.closeTo(-1.46, 5), expect.closeTo(0.03, 5), expect.closeTo(9.54, 5)])
    expect(catalogue.findNumber(91262)).toBe(1)
    expect(catalogue.findNumber(1)).toBe(-1)
    expect(Number.isNaN(catalogue.colorIndices[0]!)).toBe(true)
  })

  it('reads back what it writes', () => {
    const copy = StarCatalogue.parse(catalogue.serialize())

    expect(copy.count).toBe(3)
    expect(copy.epoch).toBe(2000)
    expect([...copy.directions]).toEqual([...catalogue.directions])
    expect([...copy.properMotions]).toEqual([...catalogue.properMotions])
    expect([...copy.catalogueNumbers]).toEqual([32349, 91262, 87937])
    expect(copy.magnitudes[2]).toBeCloseTo(9.54, 3)
    expect(Number.isNaN(copy.colorIndices[0]!)).toBe(true)
    expect(copy.colorIndices[2]).toBeCloseTo(1.57, 3)
  })

  it('refuses another file, stating the fix', () => {
    expect(() => StarCatalogue.parse(new ArrayBuffer(32))).toThrow(/decompressed/)
  })

  it('moves a star by its proper motion, east and north', () => {
    const barnards = catalogue.findNumber(87937)
    const at2000 = catalogue.getDirection(barnards, 2000, new Vector3())
    const at2100 = catalogue.getDirection(barnards, 2100, new Vector3())
    const declination = (direction: Vector3): number => Math.asin(direction.z)
    const rightAscension = (direction: Vector3): number => Math.atan2(direction.y, direction.x)

    // 10.3″ a year north and 0.8″ west: a century moves it 17.3′ (first order, to a fraction of an arcsecond).
    expect((declination(at2100) - declination(at2000)) / MILLIARCSECOND).toBeCloseTo(1_032_812, -3)
    expect(((rightAscension(at2100) - rightAscension(at2000)) * Math.cos(declination(at2000))) / MILLIARCSECOND).toBeCloseTo(-79_858, -3)
  })
})

describe('star colours', () => {
  it('draws a sun-like star white, a hot one blue and a cool one orange, all of luminance 1', () => {
    const color = new Float32Array(9)

    writeStarColor(0.65, color, 0)
    writeStarColor(-0.2, color, 3)
    writeStarColor(1.85, color, 6)
    for (let star = 0; star < 3; star++) {
      expect(0.2126 * color[star * 3]! + 0.7152 * color[star * 3 + 1]! + 0.0722 * color[star * 3 + 2]!).toBeCloseTo(1, 5)
    }

    expect(color[0]).toBeCloseTo(1, 1)
    expect(color[2]).toBeCloseTo(1, 1)
    expect(color[5]).toBeGreaterThan(color[3]! * 1.5)
    expect(color[6]).toBeGreaterThan(color[8]! * 2)
  })
})

describe('buildStarGrid', () => {
  it('lists every star in every cell its image may reach, across the faces too', () => {
    const count = 2000
    const directions = new Float32Array(count * 3)
    let seed = 7
    const random = (): number => ((seed = (seed * 16_807) % 2_147_483_647) - 1) / 2_147_483_646

    for (let star = 0; star < count; star++) {
      const z = random() * 2 - 1
      const azimuth = random() * 2 * Math.PI
      const horizontal = Math.sqrt(1 - z * z)

      directions.set([horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), z], star * 3)
    }

    const cellsPerFace = 32
    const margin = 0.6 * (Math.PI / 180)
    const grid = buildStarGrid(directions, cellsPerFace, margin)
    const probe = new Vector3()
    const star = new Vector3()

    // Points within the margin of each star, in random directions: their cell must list it.
    for (let index = 0; index < count; index++) {
      star.fromArray(directions, index * 3)
      const side = new Vector3(0, 0, 1).cross(star).normalize()
      const up = star.clone().cross(side)
      const angle = random() * 2 * Math.PI
      const distance = random() * margin * 0.999

      probe
        .copy(star)
        .multiplyScalar(Math.cos(distance))
        .addScaledVector(side, Math.sin(distance) * Math.cos(angle))
        .addScaledVector(up, Math.sin(distance) * Math.sin(angle))
      const cell = getStarCell(probe.x, probe.y, probe.z, cellsPerFace)
      const listed = grid.records.subarray(grid.starts[cell], grid.starts[cell]! + grid.counts[cell]!)

      expect(listed).toContain(index)
    }
  })

  it('lists each cell in the order given, once per star', () => {
    const directions = new Float32Array([1, 0, 0, 1, 1e-4, 0, 1, 0, 1e-4])
    const grid = buildStarGrid(directions, 8, 0.01, new Uint32Array([2, 0, 1]))
    const cell = getStarCell(1, 0, 0, 8)

    expect([...grid.records.subarray(grid.starts[cell], grid.starts[cell]! + grid.counts[cell]!)]).toEqual([2, 0, 1])
  })
})
