import type { DrawFeature } from '@earthkit/draw'
import { unwrapLongitudeNear, wrapLongitude } from '@earthkit/draw/geometry'
import { describe, expect, it } from 'vitest'

import { formatArea, formatLength } from '../src/format.js'
import {
  densifyPath,
  geodesicDistanceMeters,
  geodesicMidpoint,
  geodesicPointAt,
  pathLengthMeters,
  polygonAreaSquareMeters,
  ringAreaSquareMeters,
  ringLabelPosition,
  ringPerimeterMeters,
} from '../src/geodesic.js'
import { measureFeature } from '../src/Measure.js'
import { elevationProfile } from '../src/profile.js'

/** WGS84: equatorial radius and flattening, for the closed-form checks. */
const equatorialRadiusMeters = 6_378_137
const flattening = 1 / 298.257223563
const eccentricitySquared = flattening * (2 - flattening)
const polarRadiusMeters = equatorialRadiusMeters * (1 - flattening)

/** The ellipsoid's area from the equator to a latitude, per radian of longitude (the exact zone formula). */
const zoneArea = (latitudeDegrees: number): number => {
  const sin = Math.sin((latitudeDegrees * Math.PI) / 180)
  const eccentricity = Math.sqrt(eccentricitySquared)

  return (
    ((polarRadiusMeters * polarRadiusMeters) / 2) *
    (sin / (1 - eccentricitySquared * sin * sin) + Math.log((1 + eccentricity * sin) / (1 - eccentricity * sin)) / (2 * eccentricity))
  )
}

describe('geodesics on WGS84', () => {
  it('measures distances as GeographicLib does', () => {
    // GeographicLib's documented example: JFK to LHR, 5551.759 km.
    expect(geodesicDistanceMeters([-73.8, 40.6], [-0.5, 51.6])).toBeCloseTo(5_551_759.4, 0)
    // A quarter meridian, pole to equator: 10 001 965.729 m.
    expect(geodesicDistanceMeters([0, 0], [0, 90])).toBeCloseTo(10_001_965.729, 2)
    // One degree of longitude on the equator: the equatorial radius, not the mean one.
    expect(geodesicDistanceMeters([0, 0], [1, 0])).toBeCloseTo((equatorialRadiusMeters * Math.PI) / 180, 3)
  })
})

describe('geodesics on WGS84, antimeridian', () => {
  it('crosses the antimeridian the short way', () => {
    expect(geodesicDistanceMeters([179.5, 0], [-179.5, 0])).toBeCloseTo((equatorialRadiusMeters * Math.PI) / 180, 3)
    expect(
      pathLengthMeters([
        [179.5, 0],
        [-179.5, 0],
        [-178.5, 0],
      ]),
    ).toBeCloseTo((2 * equatorialRadiusMeters * Math.PI) / 180, 3)
  })
})

describe('geodesics on WGS84, areas', () => {
  it('measures areas whatever the winding, open or closed, holes taken out', () => {
    // An octant of the ellipsoid: its sides are a meridian, the equator and a meridian, all geodesics.
    const octant = (4 * Math.PI * zoneArea(90)) / 8

    expect(
      ringAreaSquareMeters([
        [0, 0],
        [90, 0],
        [0, 90],
      ]),
    ).toBeCloseTo(octant, -3)
    expect(
      ringAreaSquareMeters([
        [0, 90],
        [90, 0],
        [0, 0],
        [0, 90],
      ]),
    ).toBeCloseTo(octant, -3)
    // A small cell: its north side is a geodesic, close to the parallel (relative error well under 1e-4).
    const cell = ((zoneArea(0.01) - zoneArea(0)) * 0.01 * Math.PI) / 180
    const ring = [
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
      [0, 0.01],
    ]

    expect(Math.abs(ringAreaSquareMeters(ring) / cell - 1)).toBeLessThan(1e-6)
    const hole = [
      [0.004, 0.004],
      [0.006, 0.004],
      [0.006, 0.006],
      [0.004, 0.006],
    ]

    expect(polygonAreaSquareMeters([ring, hole])).toBeCloseTo(ringAreaSquareMeters(ring) - ringAreaSquareMeters(hole), 3)
    expect(
      ringAreaSquareMeters([
        [0, 0],
        [1, 1],
      ]),
    ).toBe(0)
    expect(
      ringPerimeterMeters([
        [0, 0],
        [1, 0],
        [1, 1],
      ]),
    ).toBeCloseTo(
      pathLengthMeters([
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ]),
      6,
    )
  })
})

describe('geodesics on WGS84, midpoints', () => {
  it('finds midpoints and densifies along the geodesic, keeping every vertex', () => {
    const [longitude, latitude] = geodesicMidpoint([0, 0], [0, 10])

    expect(longitude).toBeCloseTo(0, 9)
    expect(latitude).toBeCloseTo(5, 1)
    const dense = densifyPath(
      [
        [-73.8, 40.6],
        [-0.5, 51.6],
      ],
      100_000,
    )

    expect(dense.length).toBe(57) // 5552 km in 56 steps of under 100 km
    expect(dense[0]).toEqual([-73.8, 40.6])
    expect(dense.at(-1)).toEqual([-0.5, 51.6])
    // The great-circle route bows north of both ends.
    expect(Math.max(...dense.map(([, latitude]) => latitude))).toBeGreaterThan(52)
    expect(() => densifyPath([[0, 0]], 0)).toThrow(/above 0/)
    // Across the antimeridian: continuous longitudes, the midpoint wrapped.
    const across = densifyPath(
      [
        [170, 0],
        [-170, 0],
      ],
      500_000,
    )

    expect(across.every((position, index) => index === 0 || Math.abs(position[0] - across[index - 1]![0]) < 10)).toBe(true)
    expect(across.at(-1)).toEqual([190, 0])
    expect(geodesicMidpoint([179, 0], [-177, 0])[0]).toBeCloseTo(-179, 6)
  })
})

describe('geodesics on WGS84, ring labels', () => {
  it('labels rings at their centroid, or inside a concave ring that does not hold it', () => {
    const [x, y] = ringLabelPosition([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ])

    expect(x).toBeCloseTo(1, 9)
    expect(y).toBeCloseTo(1, 9)
    // A thin U: its centroid falls in the gap between the arms.
    const thinU = [
      [0, 0],
      [10, 0],
      [10, 10],
      [9, 10],
      [9, 1],
      [1, 1],
      [1, 10],
      [0, 10],
    ]
    const label = ringLabelPosition(thinU)
    const insideArm = (label[0] > 0 && label[0] < 1) || (label[0] > 9 && label[0] < 10) || label[1] < 1

    expect(insideArm).toBe(true)
    // Across the antimeridian: the label stays between the vertices, wrapped.
    const [longitude] = ringLabelPosition([
      [179, 0],
      [-179, 0],
      [-179, 2],
      [179, 2],
    ])

    expect(Math.abs(longitude)).toBeCloseTo(180, 6)
  })
})

describe('elevation profiles', () => {
  it('samples evenly along the path, with the extremes, ascent and descent', () => {
    // A hill: 100 m at the ends, 600 m at longitude 0.5.
    const hill = (longitude: number) => 600 - 1000 * Math.abs(longitude - 0.5)
    const profile = elevationProfile(
      [
        [0, 0],
        [0.5, 0],
        [1, 0],
      ],
      longitude => hill(longitude),
      { sampleCount: 11 },
    )

    expect(profile.samples.length).toBe(11)
    expect(profile.lengthMeters).toBeCloseTo((equatorialRadiusMeters * Math.PI) / 180, 3)
    expect(profile.samples[0]!.distanceMeters).toBe(0)
    expect(profile.samples[10]!.distanceMeters).toBe(profile.lengthMeters)
    expect(profile.samples[5]!.longitudeDegrees).toBeCloseTo(0.5, 6)
    expect(profile.minimumHeightMeters).toBeCloseTo(100, 3)
    expect(profile.maximumHeightMeters).toBeCloseTo(600, 3)
    expect(profile.ascentMeters).toBeCloseTo(500, 3)
    expect(profile.descentMeters).toBeCloseTo(500, 3)
    expect(profile.complete).toBe(true)
  })

  it('reports samples off the loaded terrain as null, and the profile as incomplete', () => {
    const profile = elevationProfile(
      [
        [0, 0],
        [1, 0],
      ],
      longitude => (longitude < 0.5 ? 10 : null),
      { sampleCount: 5 },
    )

    expect(profile.samples.map(sample => sample.heightMeters)).toEqual([10, 10, null, null, null])
    expect(profile.complete).toBe(false)
    expect(profile.minimumHeightMeters).toBe(10)
    expect(() =>
      elevationProfile(
        [
          [0, 0],
          [1, 0],
        ],
        () => 0,
        { sampleCount: 1 },
      ),
    ).toThrow(/2 or more/)
    expect(elevationProfile([], () => 0).samples).toEqual([])
  })
})

describe('formatting', () => {
  it('switches from metres to nautical miles at one nautical mile', () => {
    const options = { unitSystem: 'nautical', locale: 'en-US' } as const

    expect(formatLength(1851, options)).toBe('1,851 m')
    expect(formatLength(1851.7, options)).toBe('1 nm')
    expect(formatLength(1852, options)).toBe('1 nm')
    expect(formatLength(-2778, { ...options, locale: 'fr-FR' })).toBe('-1,5 nm')
    expect(formatLength(5000, { ...options, significantDigits: 2 })).toBe('2.7 nm')
  })

  it('switches from square metres to square nautical miles at one square nautical mile', () => {
    const options = { unitSystem: 'nautical', locale: 'en-US' } as const
    const squareMile = 1852 * 1852

    expect(formatArea(squareMile - 1, options)).toBe('3,429,903 m²')
    expect(formatArea(squareMile - 0.3, options)).toBe('1 nm²')
    expect(formatArea(squareMile, options)).toBe('1 nm²')
    expect(formatArea(-1.5 * squareMile, options)).toBe('-1.5 nm²')
  })

  it('writes lengths and areas in metric or imperial units, in the locale', () => {
    expect(formatLength(850.4, { locale: 'en-US' })).toBe('850 m')
    expect(formatLength(999.7, { locale: 'en-US' })).toBe('1 km')
    expect(formatLength(12_345, { locale: 'en-US' })).toBe('12.3 km')
    expect(formatLength(1234, { locale: 'fr-FR' })).toMatch(/^1,23\skm$/)
    expect(formatLength(300, { unitSystem: 'imperial', locale: 'en-US' })).toBe('984 ft')
    expect(formatLength(5000, { unitSystem: 'imperial', locale: 'en-US' })).toBe('3.11 mi')
    expect(formatArea(950, { locale: 'en-US' })).toBe('950 m²')
    expect(formatArea(42_000, { locale: 'en-US' })).toBe('4.2 ha')
    expect(formatArea(12_345_678, { locale: 'en-US' })).toBe('12.3 km²')
    expect(formatArea(10_000, { unitSystem: 'imperial', locale: 'en-US' })).toBe('2.47 ac')
    expect(formatArea(9999.7, { locale: 'en-US' })).toBe('1 ha')
    expect(() => formatLength(Number.NaN)).toThrow(/finite/)
    expect(() => formatLength(1, { significantDigits: 0 })).toThrow(/1 to 21/)
  })
})

/** Paths for the solved-once checks: one crosses the antimeridian, one has a tiny segment and one a repeated point. */
const paths: [number, number][][] = [
  [
    [-73.8, 40.6],
    [-0.5, 51.6],
    [139.7, 35.7],
  ],
  [
    [179.5, 10],
    [-179.2, 12],
    [-170, 20],
  ],
  [
    [0, 0],
    [0.001, 0.001],
  ],
  [
    [6.6, 46.4],
    [6.6, 46.4],
    [7, 47],
  ],
]

describe('geodesics solved once', () => {
  it('densifies as one geodesic per segment, with the points the per-point solve gave', () => {
    for (const path of paths) {
      for (const spacing of [1000, 50_000, 1_000_000]) {
        const old: [number, number][] = []

        path.forEach((position, index) => {
          if (index === 0) return void old.push([position[0], position[1]])

          const previous = old.at(-1)!
          const target: [number, number] = [unwrapLongitudeNear(position[0], previous[0]), position[1]]
          const length = geodesicDistanceMeters(previous, target)
          const steps = Math.ceil(length / spacing)

          for (let step = 1; step < steps; step++) old.push(geodesicPointAt(previous, target, (length * step) / steps))

          old.push(target)
        })
        const first: [number, number] = [path[0]![0], path[0]![1]]

        if (old.length === 0) old.push(first)

        expect(densifyPath(path, spacing)).toEqual(old)
      }
    }
  })
})

describe('geodesics solved once, midpoints', () => {
  it('finds a midpoint from one solve, where the two-solve way did', () => {
    for (const path of paths) {
      for (let index = 1; index < path.length; index++) {
        const [from, to] = [path[index - 1]!, path[index]!]
        const [oldLongitude, oldLatitude] = geodesicPointAt(from, to, geodesicDistanceMeters(from, to) / 2)
        const [longitude, latitude] = geodesicMidpoint(from, to)

        expect(longitude).toBeCloseTo(wrapLongitude(oldLongitude), 9)
        expect(latitude).toBeCloseTo(oldLatitude, 9)
      }
    }
  })

  it('measures a path whose length is the sum of its segments, exactly', () => {
    for (const path of paths) {
      const feature: DrawFeature = { type: 'Feature', id: 'p', properties: {}, geometry: { type: 'LineString', coordinates: path } }
      const measurement = measureFeature(feature)!

      if (measurement.kind !== 'distance') throw new Error('expected a distance')

      expect(measurement.lengthMeters).toBe(pathLengthMeters(path))
    }
  })
})
