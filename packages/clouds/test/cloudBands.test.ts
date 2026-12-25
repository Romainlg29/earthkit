import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { CloudBands, MOST_CLOUD_BANDS } from '../src/cloudBands.js'

const RADIUS_METERS = 6_371_000
/** A point `east` and `north` metres (small ones) of 0° N 0° E. */
const at = (east: number, north = 0): Vector3 => new Vector3(1, east / RADIUS_METERS, north / RADIUS_METERS).normalize().multiplyScalar(RADIUS_METERS)

const withBand = (fields: object = {}) => {
  const bands = new CloudBands()
  const band = bands.create()

  band.position.copy(at(0))
  Object.assign(band, { headingDegrees: 90, startMeters: 0, endMeters: 200_000, startFadeMeters: 50_000, endFadeMeters: 50_000, coverage: 0.9, ...fields })
  bands.update()

  return { bands, band }
}

describe('CloudBands', () => {
  it('covers from its start to its end ahead of its line, and fades past them', () => {
    const { bands } = withBand()

    expect(bands.coverAt(at(-60_000), 0.2)).toBeCloseTo(0.2)
    expect(bands.coverAt(at(-25_000), 0.2)).toBeCloseTo(0.55, 2)
    expect(bands.coverAt(at(1000), 0.2)).toBeCloseTo(0.9)
    expect(bands.coverAt(at(190_000, 900_000), 0.2)).toBeCloseTo(0.9)
    expect(bands.coverAt(at(260_000), 0.2)).toBeCloseTo(0.2)
    // The far side of the globe, where the line comes round again.
    expect(bands.coverAt(at(10_000).negate(), 0.2)).toBe(0.2)
  })

  it('turns with its heading, clears with a cover of 0, comes in with its strength and ends along its line', () => {
    expect(withBand({ headingDegrees: 0 }).bands.coverAt(at(0, 100_000), 0.2)).toBeCloseTo(0.9)
    expect(withBand({ headingDegrees: 0 }).bands.coverAt(at(0, -100_000), 0.2)).toBeCloseTo(0.2)
    expect(withBand({ coverage: 0 }).bands.coverAt(at(100_000), 0.6)).toBeCloseTo(0)
    expect(withBand({ strength: 0.5 }).bands.coverAt(at(100_000), 0.1)).toBeCloseTo(0.5)
    expect(withBand({ halfLengthMeters: 300_000 }).bands.coverAt(at(100_000, 200_000), 0.1)).toBeCloseTo(0.9)
    expect(withBand({ halfLengthMeters: 300_000 }).bands.coverAt(at(100_000, 310_000), 0.1)).toBeCloseTo(0.1)
  })

  it('goes on for ever with Infinity, fading out before the far side of the globe', () => {
    const { bands } = withBand({ endMeters: Infinity })
    const around = (degrees: number) =>
      bands.coverAt(new Vector3(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0).multiplyScalar(RADIUS_METERS), 0.2)
    const alongside = (degrees: number) => bands.coverAt(new Vector3(Math.cos((degrees * Math.PI) / 180), 0.01, Math.sin((degrees * Math.PI) / 180)), 0.2)

    expect(around(80)).toBeCloseTo(0.9)
    expect(around(89.99)).toBeCloseTo(0.2, 2)
    expect(alongside(70)).toBeCloseTo(0.9)
    expect(alongside(89.9)).toBeCloseTo(0.2, 2)
    // Between the two axes, where neither end of the band is near.
    expect(bands.coverAt(new Vector3(0.01, 1, 1), 0.2)).toBeCloseTo(0.2, 1)
    expect(bands.coverAt(new Vector3(0.2, 1, 1), 0.2)).toBeCloseTo(0.9)
  })
})

describe('the bands of a layer', () => {
  it('has the layer drawn for a band with cloud in a clear sky, and not for one that clears it', () => {
    expect(withBand().bands.drawnCoverage(0)).toBeGreaterThan(0)
    expect(withBand({ coverage: 0 }).bands.drawnCoverage(0)).toBe(0)
    expect(new CloudBands().drawnCoverage(0.4)).toBe(0.4)
  })

  it('leaves out one not placed, not a number or disposed, and counts changes only when something moved', () => {
    const { bands, band } = withBand()

    expect(bands.update()).toBe(false)
    band.startMeters += 100
    expect(bands.update()).toBe(true)
    const { changes } = bands

    // Wide fades too: 400 km more of one.
    band.startFadeMeters = 600_000
    bands.update()
    band.startFadeMeters = 1_000_000
    bands.update()
    expect(bands.changes - changes).toBeGreaterThan(900)
    band.startFadeMeters = 50_000
    band.endMeters = Number.NaN
    expect(bands.update()).toBe(true)
    expect(bands.coverAt(at(100_000), 0.2)).toBe(0.2)
    band.endMeters = 200_000
    bands.create()
    bands.update()
    expect(bands.coverAt(at(100_000), 0.2)).toBeCloseTo(0.9)
    band.startMeters = Infinity
    bands.update()
    expect(bands.update()).toBe(false)
    band.dispose()
    expect(bands.update()).toBe(true)
    expect(bands.coverAt(at(100_000), 0.2)).toBe(0.2)
  })

  it('draws the first ones, and a later over an earlier', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { bands } = withBand()

    for (let index = 0; index < MOST_CLOUD_BANDS; index++) Object.assign(bands.create(), { coverage: 0.1 * index }).position.copy(at(0))

    bands.update()
    expect(bands.coverAt(at(100_000), 0.5)).toBeCloseTo(0.1 * (MOST_CLOUD_BANDS - 2))
    expect(withBand({ startMeters: Infinity, startFadeMeters: 2e6 }).bands.coverAt(new Vector3(0.1, 1, 0), 0)).toBe(0)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
