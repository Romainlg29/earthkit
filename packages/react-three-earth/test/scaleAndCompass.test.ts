// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONTROLS_LOCALE, resolveLocale } from '../src/controls/locale.js'
import { compassIsReset, compassRotation, compassTransform } from '../src/controls/navigation.js'
import { computeScaleBar, formatScaleBar, roundScaleLength } from '../src/controls/scale.js'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('roundScaleLength', () => {
  it('uses 1, 2, 3 and 5 times a power of ten, rounding down', () => {
    const cases: Array<[number, number]> = [
      [1, 1],
      [1.9, 1],
      [2, 2],
      [2.9, 2],
      [3, 3],
      [4.99, 3],
      [5, 5],
      [9.9, 5],
      [10, 10],
      [29, 20],
      [31, 30],
      [999, 500],
      [1000, 1000],
      [0.7, 0.5],
      [0.25, 0.2],
      [0.03, 0.03],
      [123456, 100000],
    ]

    for (const [value, expected] of cases) expect(roundScaleLength(value)).toBe(expected)
  })

  it('is 0 for values with no scale', () => {
    for (const value of [0, -4, NaN, Infinity]) expect(roundScaleLength(value)).toBe(0)
  })
})

describe('computeScaleBar', () => {
  it('fits the bar inside the maximum width and labels it', () => {
    const bar = computeScaleBar(10, 100, 'metric')

    // 1000 m at most: 1 km exactly, over the full width
    expect(bar).toEqual({ widthPixels: 100, length: 1, unitKey: 'unitKilometers' })
    const small = computeScaleBar(7, 100, 'metric')

    // 700 m at most: 500 m
    expect(small.length).toBe(500)
    expect(small.unitKey).toBe('unitMeters')
    expect(small.widthPixels).toBeCloseTo(500 / 7)
    expect(formatScaleBar(small, DEFAULT_CONTROLS_LOCALE)).toBe('500 m')
  })

  it('never exceeds the maximum width', () => {
    for (const unit of ['metric', 'imperial', 'nautical'] as const) {
      for (let metersPerPixel = 0.03; metersPerPixel < 1e6; metersPerPixel *= 1.7) {
        const bar = computeScaleBar(metersPerPixel, 120, unit)

        expect(bar.widthPixels).toBeLessThanOrEqual(120 + 1e-9)
        expect(bar.widthPixels).toBeGreaterThan(120 / 10 / 1.01)
      }
    }
  })

  it('switches to feet and miles for imperial, and to nautical miles', () => {
    expect(computeScaleBar(1, 100, 'imperial')).toMatchObject({ unitKey: 'unitFeet', length: 300 })
    expect(computeScaleBar(100, 100, 'imperial')).toMatchObject({ unitKey: 'unitMiles', length: 5 })
    expect(computeScaleBar(100, 100, 'nautical')).toMatchObject({ unitKey: 'unitNauticalMiles', length: 5 })
  })

  it('draws nothing without a scale', () => {
    expect(computeScaleBar(0, 100, 'metric').widthPixels).toBe(0)
    expect(computeScaleBar(NaN, 100, 'metric').widthPixels).toBe(0)
  })
})

describe('compass', () => {
  it('turns the needle against the heading and tilts it with the pitch only when asked', () => {
    expect(compassRotation(30, -90, false)).toEqual({ rotateDegrees: -30, tiltDegrees: 0 })
    expect(compassRotation(30, -45, true)).toEqual({ rotateDegrees: -30, tiltDegrees: 45 })
    expect(compassRotation(0, 10, true).tiltDegrees).toBe(90)
    expect(compassTransform(90, -90, false)).toBe('rotate(-90deg)')
    expect(compassTransform(0, -60, true)).toContain('rotateX(30deg)')
  })

  it('knows when there is nothing to reset', () => {
    expect(compassIsReset(0, -90, true)).toBe(true)
    expect(compassIsReset(360, -45, false)).toBe(true)
    expect(compassIsReset(-720, -90, true)).toBe(true)
    expect(compassIsReset(0, -45, true)).toBe(false)
    expect(compassIsReset(12, -90, false)).toBe(false)
  })
})

describe('resolveLocale', () => {
  it('lays a partial translation over the defaults', () => {
    expect(resolveLocale({ zoomIn: 'Agrandir' })).toEqual({ ...DEFAULT_CONTROLS_LOCALE, zoomIn: 'Agrandir' })
    const props: { locale?: { zoomIn: string } } = {}

    expect(resolveLocale(props.locale)).toBe(DEFAULT_CONTROLS_LOCALE)
  })
})
