import type { CloudBandShape } from '@earthkit/clouds'

import type { FrontKind } from './frontSettings.js'

/** The part of the sky a layer's base is in (WMO's étages): under 2 km, under 6 km, or over. */
export type FrontDeck = 'low' | 'middle' | 'high'

/** A band of a front: a `CloudBand`'s reach ahead of the front, and its cover. */
export type FrontBand = Pick<CloudBandShape, 'startMeters' | 'endMeters' | 'startFadeMeters' | 'endFadeMeters' | 'coverage'>

/** A reach in kilometres, its fades before and after it, and its cover. */
const band = ([start, end]: [number, number], [startFade, endFade]: [number, number], coverage: number): FrontBand => ({
  startMeters: start * 1000,
  endMeters: end * 1000,
  startFadeMeters: startFade * 1000,
  endFadeMeters: endFade * 1000,
  coverage,
})

/**
 * What each kind of front does to the clouds at each height, a later band over an earlier. Warm air climbs over the cold at about
 * 1 in 200, so ahead of a warm front come cirrus, 1000 km out, altostratus, then nimbostratus. A cold one is steep: cloud within
 * tens of kilometres of it, and dry air sinking behind (Wallace and Hobbs 2006, the Norwegian model; the covers are estimates).
 */
const FRONT_BANDS: Readonly<Record<FrontKind, Readonly<Record<FrontDeck, readonly FrontBand[]>>>> = {
  warm: {
    low: [band([-20, 250], [40, 120], 0.97)],
    middle: [band([-40, 500], [60, 200], 0.95)],
    high: [band([0, 800], [100, 300], 0.8)],
  },
  cold: {
    low: [band([-280, -60], [200, 40], 0.05), band([-45, 10], [30, 20], 0.95)],
    middle: [band([-350, -100], [200, 60], 0), band([-80, 30], [40, 40], 0.9)],
    high: [band([-400, -150], [200, 100], 0), band([-120, 120], [60, 100], 0.7)],
  },
}

/**
 * The deck of a layer whose base is this high.
 *
 * @internal
 */
export const frontDeckAt = (altitudeMeters: number): FrontDeck => (altitudeMeters < 2000 ? 'low' : altitudeMeters < 6000 ? 'middle' : 'high')

/**
 * The bands of cloud and of clear sky a front draws in a layer whose base is at `altitudeMeters`, metres ahead of where it meets the
 * ground (negative behind), a later one over an earlier: for an app that draws them its own way.
 *
 * @example
 * import { frontBandsAt } from '@earthkit/weather'
 *
 * const [altostratus] = frontBandsAt('warm', 4500)
 */
export const frontBandsAt = (kind: FrontKind, altitudeMeters: number): readonly FrontBand[] => FRONT_BANDS[kind][frontDeckAt(altitudeMeters)]
