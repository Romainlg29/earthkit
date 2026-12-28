import { albersEqualArea, lambertConformalConic, type ConicParameters } from './conicProjections.js'
import { lambertAzimuthalEqualArea, polarStereographic, type EqualAreaParameters, type PolarParameters } from './azimuthalProjections.js'
import { onDatum, type DatumShift } from './datumShift.js'
import { AIRY_1830, BESSEL_1841 } from './ellipsoid.js'
import { obliqueStereographic, swissObliqueMercator, type ObliqueParameters } from './obliqueProjections.js'
import type { GeoTiffProjection } from './projections.js'
import { transverseMercator, type TransverseMercatorParameters } from './transverseMercator.js'

// The grids built in, by EPSG code. All but the last few are on a datum within a couple of metres of WGS 84, taken for it.
// Coordinates are easting first, as GeoTIFF stores them.

const UTM_SCALE = 0.9996
const UTM_FALSE_EASTING_METERS = 500_000
const UTM_SOUTH_FALSE_NORTHING_METERS = 10_000_000

/** Codes that follow one another, each with a grid a step on from the last. */
interface GridFamily {
  first: number
  last: number
  grid(index: number): TransverseMercatorParameters
}

const utmZones = (first: number, last: number, firstZone: number, hemisphere: 'north' | 'south' = 'north'): GridFamily => ({
  first,
  last,
  grid: index => ({
    centralMeridianDegrees: (firstZone + index) * 6 - 183,
    scale: UTM_SCALE,
    falseEastingMeters: UTM_FALSE_EASTING_METERS,
    falseNorthingMeters: hemisphere === 'south' ? UTM_SOUTH_FALSE_NORTHING_METERS : 0,
  }),
})

/** Longitude and latitude of the origins of Japan's plane rectangular systems I to XIX. */
const JAPAN_ORIGINS_DEGREES = [
  [129.5, 33],
  [131, 33],
  [132 + 1 / 6, 36],
  [133.5, 33],
  [134 + 1 / 3, 36],
  [136, 36],
  [137 + 1 / 6, 36],
  [138.5, 36],
  [139 + 5 / 6, 36],
  [140 + 5 / 6, 40],
  [140.25, 44],
  [142.25, 44],
  [144.25, 44],
  [142, 26],
  [127.5, 26],
  [124, 26],
  [131, 26],
  [136, 20],
  [154, 26],
] as const

const japanPlaneRectangular = (first: number): GridFamily => ({
  first,
  last: first + JAPAN_ORIGINS_DEGREES.length - 1,
  grid: index => {
    const [centralMeridianDegrees, originLatitudeDegrees] = JAPAN_ORIGINS_DEGREES[index]!

    return { centralMeridianDegrees, originLatitudeDegrees, scale: 0.9999, falseEastingMeters: 0, falseNorthingMeters: 0 }
  },
})

/** Gauss-Krüger zones at true scale; `zonePrefix` is the first zone's number, for the grids that write it before the easting. */
const gaussKruger = ([first, last]: readonly [number, number], firstMeridianDegrees: number, zoneWidthDegrees: number, zonePrefix?: number): GridFamily => ({
  first,
  last,
  grid: index => ({
    centralMeridianDegrees: firstMeridianDegrees + index * zoneWidthDegrees,
    scale: 1,
    falseEastingMeters: 500_000 + (zonePrefix === undefined ? 0 : (zonePrefix + index) * 1_000_000),
    falseNorthingMeters: 0,
  }),
})

const swedenLocalZones = (first: number, last: number, firstMeridianDegrees: number): GridFamily => ({
  first,
  last,
  grid: index => ({ centralMeridianDegrees: firstMeridianDegrees + index * 1.5, scale: 1, falseEastingMeters: 150_000, falseNorthingMeters: 0 }),
})

const TRANSVERSE_MERCATOR_FAMILIES: readonly GridFamily[] = [
  // WGS 84.
  utmZones(32601, 32660, 1),
  utmZones(32701, 32760, 1, 'south'),
  // ETRS89 (Europe), NAD83, NAD83(2011) and NAD83(CSRS) (North America).
  utmZones(25828, 25838, 28),
  utmZones(26901, 26923, 1),
  utmZones(6330, 6348, 1),
  utmZones(2955, 2957, 11),
  utmZones(2958, 2962, 17),
  utmZones(3154, 3157, 7),
  utmZones(3158, 3160, 14),
  utmZones(3761, 3761, 22),
  utmZones(9709, 9709, 23),
  utmZones(9713, 9713, 24),
  // GDA94 and GDA2020 (Australia), SIRGAS 2000 (Latin America), JGD2000 and JGD2011 (Japan).
  utmZones(28348, 28358, 48, 'south'),
  utmZones(7846, 7859, 46, 'south'),
  utmZones(31965, 31976, 11),
  utmZones(6210, 6211, 23),
  utmZones(31977, 31985, 17, 'south'),
  utmZones(5396, 5396, 26, 'south'),
  utmZones(3097, 3101, 51),
  utmZones(6688, 6692, 51),
  japanPlaneRectangular(2443),
  japanPlaneRectangular(6669),
  // CGCS2000 (China), in zones of 6° then 3°, each with the zone's number before the easting and without.
  gaussKruger([4491, 4501], 75, 6, 13),
  gaussKruger([4502, 4512], 75, 6),
  gaussKruger([4513, 4533], 75, 3, 25),
  gaussKruger([4534, 4554], 75, 3),
  // Finland's GK19FIN to GK31FIN.
  gaussKruger([3873, 3885], 19, 1, 19),
  swedenLocalZones(3007, 3011, 12),
  swedenLocalZones(3012, 3018, 14.25),
  // Norway's NTM zones 5 to 30.
  {
    first: 5105,
    last: 5130,
    grid: index => ({
      centralMeridianDegrees: 5.5 + index,
      originLatitudeDegrees: 58,
      scale: 1,
      falseEastingMeters: 100_000,
      falseNorthingMeters: 1_000_000,
    }),
  },
  // Poland's CS2000 zones 5 to 8.
  {
    first: 2176,
    last: 2179,
    grid: index => ({ centralMeridianDegrees: 15 + index * 3, scale: 0.999923, falseEastingMeters: 5_500_000 + index * 1_000_000, falseNorthingMeters: 0 }),
  },
  // South Korea's West, Central, East and East Sea belts.
  {
    first: 5185,
    last: 5188,
    grid: index => ({
      centralMeridianDegrees: 125 + index * 2,
      originLatitudeDegrees: 38,
      scale: 1,
      falseEastingMeters: 200_000,
      falseNorthingMeters: 600_000,
    }),
  },
]

const TRANSVERSE_MERCATOR_GRIDS = new Map<number, TransverseMercatorParameters>([
  // New Zealand, Sweden, Finland and Poland.
  [2193, { centralMeridianDegrees: 173, scale: 0.9996, falseEastingMeters: 1_600_000, falseNorthingMeters: 10_000_000 }],
  [3006, { centralMeridianDegrees: 15, scale: 0.9996, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  [3067, { centralMeridianDegrees: 27, scale: 0.9996, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  [2180, { centralMeridianDegrees: 19, scale: 0.9993, falseEastingMeters: 500_000, falseNorthingMeters: -5_300_000 }],
  // Ireland, Portugal, Latvia, Lithuania, Slovenia and Croatia.
  [2157, { centralMeridianDegrees: -8, originLatitudeDegrees: 53.5, scale: 0.99982, falseEastingMeters: 600_000, falseNorthingMeters: 750_000 }],
  [
    3763,
    {
      centralMeridianDegrees: -(8 + 7 / 60 + 59.19 / 3600),
      originLatitudeDegrees: 39 + 40 / 60 + 5.73 / 3600,
      scale: 1,
      falseEastingMeters: 0,
      falseNorthingMeters: 0,
    },
  ],
  [3059, { centralMeridianDegrees: 24, scale: 0.9996, falseEastingMeters: 500_000, falseNorthingMeters: -6_000_000 }],
  [3346, { centralMeridianDegrees: 24, scale: 0.9998, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  [3794, { centralMeridianDegrees: 15, scale: 0.9999, falseEastingMeters: 500_000, falseNorthingMeters: -5_000_000 }],
  [3765, { centralMeridianDegrees: 16.5, scale: 0.9999, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  // Singapore and South Korea.
  [
    3414,
    {
      centralMeridianDegrees: 103 + 5 / 6,
      originLatitudeDegrees: 1 + 11 / 30,
      scale: 1,
      falseEastingMeters: 28_001.642,
      falseNorthingMeters: 38_744.572,
    },
  ],
  [5179, { centralMeridianDegrees: 127.5, originLatitudeDegrees: 38, scale: 0.9996, falseEastingMeters: 1_000_000, falseNorthingMeters: 2_000_000 }],
])

const cone = (
  [originLongitudeDegrees, originLatitudeDegrees]: readonly [number, number],
  standardParallelsDegrees: readonly [number, number],
  [falseEastingMeters, falseNorthingMeters]: readonly [number, number] = [0, 0],
): ConicParameters => ({ originLongitudeDegrees, originLatitudeDegrees, standardParallelsDegrees, falseEastingMeters, falseNorthingMeters })

const FRANCE = cone([3, 46.5], [49, 44], [700_000, 6_600_000])
const CANADA_ATLAS = cone([-95, 49], [49, 77])
const AUSTRALIA_LAMBERT = cone([134, 0], [-18, -36])

const CONFORMAL_CONIC_GRIDS = new Map<number, ConicParameters>([
  // France: Lambert-93, on each version of its datum, then the nine zones CC42 to CC50.
  [2154, FRANCE],
  [9793, FRANCE],
  [9794, FRANCE],
  ...Array.from({ length: 9 }, (_unused, index): [number, ConicParameters] => {
    const latitude = 42 + index

    return [3942 + index, cone([3, latitude], [latitude - 0.75, latitude + 0.75], [1_700_000, 1_200_000 + index * 1_000_000])]
  }),
  // Belgium, Estonia, Iceland (1993, 2004 and 2016) and the whole of Europe.
  [3812, cone([4 + 21 / 60 + 33.177 / 3600, 50 + 47 / 60 + 52.134 / 3600], [49 + 5 / 6, 51 + 1 / 6], [649_328, 665_262])],
  [3301, cone([24, 57 + 31 / 60 + 3.19415 / 3600], [59 + 1 / 3, 58], [500_000, 6_375_000])],
  [3057, cone([-19, 65], [64.25, 65.75], [500_000, 500_000])],
  [5325, cone([-19, 65], [64.25, 65.75], [1_700_000, 300_000])],
  [8088, cone([-19, 65], [64.25, 65.75], [2_700_000, 300_000])],
  [3034, cone([10, 52], [35, 65], [4_000_000, 2_800_000])],
  // Canada (two atlas codes, then Statistics Canada's), Mexico and Australia.
  [3978, CANADA_ATLAS],
  [3979, CANADA_ATLAS],
  [3347, cone([-(91 + 52 / 60), 63.390675], [49, 77], [6_200_000, 3_000_000])],
  [6372, cone([-102, 12], [17.5, 29.5], [2_500_000, 0])],
  [3112, AUSTRALIA_LAMBERT],
  [7845, AUSTRALIA_LAMBERT],
])

const UNITED_STATES = cone([-96, 23], [29.5, 45.5])
const BRITISH_COLUMBIA = cone([-126, 45], [50, 58.5], [1_000_000, 0])
const CALIFORNIA = cone([-120, 0], [34, 40.5], [0, -4_000_000])
const AUSTRALIA_ALBERS = cone([132, 0], [-18, -36])

const EQUAL_AREA_CONIC_GRIDS = new Map<number, ConicParameters>([
  // The United States on each version of NAD83, California, Alaska, British Columbia and Australia.
  [5070, UNITED_STATES],
  [5071, UNITED_STATES],
  [5072, UNITED_STATES],
  [6350, UNITED_STATES],
  [3310, CALIFORNIA],
  [6414, CALIFORNIA],
  [3338, cone([-154, 50], [55, 65])],
  [3005, BRITISH_COLUMBIA],
  [3153, BRITISH_COLUMBIA],
  [3577, AUSTRALIA_ALBERS],
  [9473, AUSTRALIA_ALBERS],
])

const EQUAL_AREA_GRIDS = new Map<number, EqualAreaParameters>([
  // Europe's statistical grid, of the Copernicus land products.
  [3035, { originLongitudeDegrees: 10, originLatitudeDegrees: 52, falseEastingMeters: 4_321_000, falseNorthingMeters: 3_210_000 }],
])

const POLAR_GRIDS = new Map<number, PolarParameters>([
  // The Arctic: NSIDC sea ice, the general one, and IBCAO's sea floor.
  [3413, { verticalMeridianDegrees: -45, trueScaleLatitudeDegrees: 70 }],
  [3995, { verticalMeridianDegrees: 0, trueScaleLatitudeDegrees: 71 }],
  [3996, { verticalMeridianDegrees: 0, trueScaleLatitudeDegrees: 75 }],
  // The Antarctic: the general one, and NSIDC sea ice.
  [3031, { verticalMeridianDegrees: 0, trueScaleLatitudeDegrees: -71 }],
  [3976, { verticalMeridianDegrees: 0, trueScaleLatitudeDegrees: -70 }],
])

// The shifts are EPSG's most accurate ones without a correction grid: 1314 (OSGB36), 4833 (Amersfoort), and 1676 (CH1903+),
// which 1766 applies to the older CH1903 as well.
const OSGB36: DatumShift = {
  ellipsoid: AIRY_1830,
  translationMeters: [446.448, -125.157, 542.06],
  rotationArcSeconds: [0.15, 0.247, 0.842],
  scalePartsPerMillion: -20.489,
}
const AMERSFOORT: DatumShift = {
  ellipsoid: BESSEL_1841,
  translationMeters: [565.4171, 50.3319, 465.5524],
  rotationArcSeconds: [-0.398957388243134, 0.343987817378283, -1.87740163998045],
  scalePartsPerMillion: 4.0725,
}
const CH1903: DatumShift = {
  ellipsoid: BESSEL_1841,
  translationMeters: [674.374, 15.056, 405.346],
  rotationArcSeconds: [0, 0, 0],
  scalePartsPerMillion: 0,
}

const BRITISH_NATIONAL_GRID: TransverseMercatorParameters = {
  centralMeridianDegrees: -2,
  originLatitudeDegrees: 49,
  scale: 0.9996012717,
  falseEastingMeters: 400_000,
  falseNorthingMeters: -100_000,
}
const DUTCH_NEW: ObliqueParameters = {
  originLongitudeDegrees: 5 + 23 / 60 + 15.5 / 3600,
  originLatitudeDegrees: 52 + 9 / 60 + 22.178 / 3600,
  scale: 0.9999079,
  falseEastingMeters: 155_000,
  falseNorthingMeters: 463_000,
}
/** Centred on Bern's old observatory. */
const swissGrid = (falseEastingMeters: number, falseNorthingMeters: number): GeoTiffProjection =>
  onDatum(
    CH1903,
    swissObliqueMercator(
      {
        originLongitudeDegrees: 7 + 26 / 60 + 22.5 / 3600,
        originLatitudeDegrees: 46 + 57 / 60 + 8.66 / 3600,
        scale: 1,
        falseEastingMeters,
        falseNorthingMeters,
      },
      BESSEL_1841,
    ),
  )

/** Makes the grids on an older datum, tens to hundreds of metres from WGS 84. */
const SHIFTED_GRIDS = new Map<number, () => GeoTiffProjection>([
  [27700, () => onDatum(OSGB36, transverseMercator(BRITISH_NATIONAL_GRID, AIRY_1830))],
  [28992, () => onDatum(AMERSFOORT, obliqueStereographic(DUTCH_NEW, BESSEL_1841))],
  // Switzerland's and Liechtenstein's LV95, then the LV03 it replaced.
  [2056, () => swissGrid(2_600_000, 1_200_000)],
  [21781, () => swissGrid(600_000, 200_000)],
])

const transverseMercatorGrid = (code: number): TransverseMercatorParameters | undefined => {
  const family = TRANSVERSE_MERCATOR_FAMILIES.find(({ first, last }) => code >= first && code <= last)

  return family === undefined ? TRANSVERSE_MERCATOR_GRIDS.get(code) : family.grid(code - family.first)
}

/**
 * The projection of a UTM zone or a national, continental or polar grid, or null when its code is not built in.
 *
 * @internal
 */
export const gridOfCode = (code: number): GeoTiffProjection | null => {
  const mercator = transverseMercatorGrid(code)

  if (mercator !== undefined) return transverseMercator(mercator)

  const conformalConic = CONFORMAL_CONIC_GRIDS.get(code)

  if (conformalConic !== undefined) return lambertConformalConic(conformalConic)

  const equalAreaConic = EQUAL_AREA_CONIC_GRIDS.get(code)

  if (equalAreaConic !== undefined) return albersEqualArea(equalAreaConic)

  const equalArea = EQUAL_AREA_GRIDS.get(code)

  if (equalArea !== undefined) return lambertAzimuthalEqualArea(equalArea)

  const polar = POLAR_GRIDS.get(code)

  if (polar !== undefined) return polarStereographic(polar)

  return SHIFTED_GRIDS.get(code)?.() ?? null
}
