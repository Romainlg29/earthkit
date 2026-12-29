import { StarCatalogue, type StarEntry } from './StarCatalogue.js'

/** Options of `createRandomStarCatalogue`. */
export interface RandomStarCatalogueOptions {
  /** The faintest star made, V magnitude: about 9 000 stars to 6.5, three times more for each magnitude fainter. Default: 6.5. */
  faintestMagnitude?: number
  /** The brightest star made, V magnitude. Default: −1.5 (Sirius). */
  brightestMagnitude?: number
  /** The Milky Way is 1 + this times as dense as its poles: 0 is a uniform sky. Default: 2. */
  milkyWayConcentration?: number
  /** The same seed makes the same sky. Default: 1. */
  seed?: number
}

/** Stars to magnitude 6.5 in the real sky, and how their count grows per magnitude (log10): the Bright Star Catalogue's 9 096. */
const STARS_TO_NAKED_EYE_LIMIT = 9000
const NAKED_EYE_LIMIT_MAGNITUDE = 6.5
const COUNT_GROWTH_PER_MAGNITUDE = 0.5
/** How thick the Milky Way's band is, as the sine of the galactic latitude. */
const MILKY_WAY_THICKNESS = 0.25
/** ICRS to galactic (Hipparcos' definition): its rows are the galactic x, y, z axes in ICRS, so its transpose goes back. */
const EQUATORIAL_TO_GALACTIC = [
  [-0.054_875_56, -0.873_437_09, -0.483_835_02],
  [0.494_109_43, -0.444_829_63, 0.746_982_24],
  [-0.867_666_15, -0.198_076_37, 0.455_983_78],
] as const
const DEGREES = 180 / Math.PI

/**
 * A made-up but believable sky for `Stars`, so an app can show stars without a catalogue file: as many stars per
 * magnitude as the real sky, thicker along a Milky Way, in the real stars' mix of blue-white and orange colours. Seeded,
 * so a seed always makes the same sky; no star is a real one.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { createRandomStarCatalogue, Stars } from '@earthkit/stars'
 *
 * declare const earth: Earth
 *
 * earth.addPlugin(new Stars({ catalogue: createRandomStarCatalogue({ seed: 7 }), faintestMagnitude: 6.5 }))
 * ```
 */
export const createRandomStarCatalogue = ({
  faintestMagnitude = NAKED_EYE_LIMIT_MAGNITUDE,
  brightestMagnitude = -1.5,
  milkyWayConcentration = 2,
  seed = 1,
}: RandomStarCatalogueOptions = {}): StarCatalogue => {
  if (!(milkyWayConcentration >= 0)) throw new Error(`createRandomStarCatalogue: milkyWayConcentration is ${milkyWayConcentration}; pass 0 or more.`)

  const random = createRandom(seed)
  const brightestShare = 10 ** (COUNT_GROWTH_PER_MAGNITUDE * (brightestMagnitude - faintestMagnitude))
  const count = Math.round(
    STARS_TO_NAKED_EYE_LIMIT * 10 ** (COUNT_GROWTH_PER_MAGNITUDE * (faintestMagnitude - NAKED_EYE_LIMIT_MAGNITUDE)) * (1 - brightestShare),
  )
  const stars: StarEntry[] = []

  for (let index = 0; index < count; index++) {
    // The cumulative count, 10^(growth × m), inverted.
    const share = brightestShare + random() * (1 - brightestShare)
    const magnitude = faintestMagnitude + Math.log10(share) / COUNT_GROWTH_PER_MAGNITUDE
    const [rightAscensionDegrees, declinationDegrees] = randomPlace(random, milkyWayConcentration)

    stars.push({ number: index + 1, rightAscensionDegrees, declinationDegrees, magnitude, colorIndex: randomColorIndex(random) })
  }

  return StarCatalogue.fromStars(stars)
}

/** A direction on the sphere, kept more often near the galactic plane; right ascension and declination, degrees. */
const randomPlace = (random: () => number, concentration: number): [number, number] => {
  for (;;) {
    const galacticZ = random() * 2 - 1
    const longitude = random() * 2 * Math.PI
    const across = Math.sqrt(1 - galacticZ * galacticZ)

    if (random() * (1 + concentration) > 1 + concentration * Math.exp(-Math.abs(galacticZ) / MILKY_WAY_THICKNESS)) continue

    const galactic = [across * Math.cos(longitude), across * Math.sin(longitude), galacticZ]
    const [x, y, z] = [0, 1, 2].map(axis => EQUATORIAL_TO_GALACTIC.reduce((sum, row, column) => sum + row[axis]! * galactic[column]!, 0)) as [
      number,
      number,
      number,
    ]

    return [(((Math.atan2(y, x) * DEGREES) % 360) + 360) % 360, Math.asin(Math.max(-1, Math.min(1, z))) * DEGREES]
  }
}

/** B − V from the two families of naked-eye stars: hot blue-white ones near 0, cool orange giants near 1.1. */
const randomColorIndex = (random: () => number): number => {
  const hot = random() < 0.45
  const gaussian = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())

  return Math.max(-0.35, Math.min(2, hot ? 0.05 + 0.15 * gaussian : 1.1 + 0.25 * gaussian))
}

/** mulberry32: a small seeded generator, numbers in [0, 1). */
const createRandom = (seed: number): (() => number) => {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)

    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}
