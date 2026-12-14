import { DEFAULT_DRAW_STYLE, FeatureStore, type DrawFeature, type DrawModeContext, type DrawPointerEvent } from '@earthkit/draw'
import { describe, expect, it, vi } from 'vitest'

import { geodesicDistanceMeters, pathLengthMeters, ringAreaSquareMeters } from '../src/geodesic.js'
import { LIVE_MEASUREMENT_ID, Measure, measureFeature } from '../src/Measure.js'
import type { AreaMode } from '../src/modes.js'
import { DistanceMode } from '../src/modes.js'

const createContext = () => {
  const context: DrawModeContext = {
    earth: null as never,
    store: new FeatureStore(),
    heights: { remember: vi.fn(), heightAt: () => 0 } as never,
    style: () => DEFAULT_DRAW_STYLE,
    createId: () => 'created',
    project: ([longitude, latitude]) => ({ x: longitude * 10_000, y: latitude * 10_000 }),
    projectAtHeight: ([longitude, latitude]) => ({ x: longitude * 10_000, y: latitude * 10_000 }),
    changed: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setCursor: vi.fn(),
    holdDoubleClickZoom: vi.fn(),
    releaseDoubleClickZoom: vi.fn(),
  }

  return context
}

const pointer = (longitude: number, latitude: number): DrawPointerEvent => {
  return {
    screen: { xPixels: longitude * 10_000, yPixels: latitude * 10_000 },
    geographic: [longitude, latitude, 0],
    pointerType: 'mouse',
    originalEvent: {} as MouseEvent,
  }
}

const line = (id: string, coordinates: number[][]): DrawFeature => ({ type: 'Feature', id, properties: {}, geometry: { type: 'LineString', coordinates } })

/** WGS84's equatorial radius, metres. */
const EQUATORIAL_RADIUS_METERS = 6_378_137

describe('Measure', () => {
  it('measures loaded line strings and polygons, skipping other geometries', () => {
    const measure = new Measure({
      features: [
        line('road', [
          [0, 0],
          [1, 0],
          [1, 1],
        ]),
        {
          type: 'Feature',
          id: 'field',
          properties: {},
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [0.01, 0],
                [0.01, 0.01],
                [0, 0.01],
                [0, 0],
              ],
            ],
          },
        },
        { type: 'Feature', id: 'pin', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } },
      ],
    })
    const [road, field] = measure.getState().measurements

    expect(measure.getState().measurements.length).toBe(2)
    expect(road?.kind).toBe('distance')
    expect(road?.kind === 'distance' && road.lengthMeters).toBeCloseTo(
      pathLengthMeters([
        [0, 0],
        [1, 0],
        [1, 1],
      ]),
      6,
    )
    expect(road?.segmentLengthsMeters.length).toBe(2)
    expect(road?.labelPosition).toEqual([1, 1])
    expect(field?.kind).toBe('area')
    expect(field?.positions.length).toBe(4) // the closing position dropped
    expect(field?.segmentLengthsMeters.length).toBe(4) // the closing side included
    expect(field?.kind === 'area' && field.areaSquareMeters).toBeCloseTo(
      ringAreaSquareMeters([
        [0, 0],
        [0.01, 0],
        [0.01, 0.01],
        [0, 0.01],
      ]),
      3,
    )
    expect(measureFeature({ type: 'Feature', id: 'p', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } })).toBeNull()
  })
})

describe('Measure, change tracking', () => {
  it('keeps measurements by identity until their feature changes, and fires change', () => {
    const measure = new Measure({
      features: [
        line('a', [
          [0, 0],
          [1, 0],
        ]),
        line('b', [
          [0, 0],
          [0, 1],
        ]),
      ],
    })
    const [first, second] = measure.getState().measurements
    const changes = vi.fn()

    measure.addEventListener('change', changes)
    measure.draw.addFeatures([
      line('b', [
        [0, 0],
        [0, 2],
      ]),
    ])
    const [a2, b2] = measure.getState().measurements

    expect(a2).toBe(first)
    expect(b2).not.toBe(second)
    expect(changes).toHaveBeenCalledTimes(1)
    measure.remove(['a'])
    expect(measure.getMeasurements().map(measurement => measurement.id)).toEqual(['b'])
    measure.clear()
    expect(measure.getMeasurements()).toEqual([])
    expect(changes).toHaveBeenCalledTimes(3)
  })
})

describe('Measure, drawing', () => {
  it('measures the path being drawn live, through the pointer', () => {
    const measure = new Measure({ mode: 'distance' })
    const states: unknown[] = []

    measure.subscribe(state => states.push(state.live))
    const mode = measure.draw.getMode() as DistanceMode

    expect(mode).toBeInstanceOf(DistanceMode)
    // Entered by hand: the measure is not installed on an earth here.
    mode.enter(createContext())
    mode.click(pointer(0, 0))
    expect(measure.getState().live).toMatchObject({ id: LIVE_MEASUREMENT_ID, kind: 'distance', lengthMeters: 0 })
    mode.hover(pointer(1, 0))
    const live = measure.getState().live

    expect(live?.kind === 'distance' && live.lengthMeters).toBeCloseTo((EQUATORIAL_RADIUS_METERS * Math.PI) / 180, 3)
    expect(live?.positions).toEqual([
      [0, 0],
      [1, 0],
    ])
    mode.cancel()
    expect(measure.getState().live).toBeNull()
    expect(states.length).toBeGreaterThanOrEqual(3)
  })

  it('measures the area being drawn live', () => {
    const measure = new Measure({ mode: 'area' })
    const mode = measure.draw.getMode() as AreaMode

    mode.enter(createContext())
    mode.click(pointer(0, 0))
    mode.hover(pointer(0.01, 0))
    // Two positions: the open path, not twice the segment.
    const two = measure.getState().live

    expect(two?.kind === 'area' && two.perimeterMeters).toBeCloseTo(geodesicDistanceMeters([0, 0], [0.01, 0]), 6)
    for (const [longitude, latitude] of [
      [0.01, 0],
      [0.01, 0.01],
    ] as const) {
      mode.click(pointer(longitude, latitude))
    }

    mode.hover(pointer(0, 0.01))
    const live = measure.getState().live

    expect(live?.kind).toBe('area')
    expect(live?.kind === 'area' && live.areaSquareMeters).toBeCloseTo(
      ringAreaSquareMeters([
        [0, 0],
        [0.01, 0],
        [0.01, 0.01],
        [0, 0.01],
      ]),
      3,
    )
  })

  it('needs an earth for elevation profiles, and says how to install it', () => {
    const measure = new Measure({
      features: [
        line('a', [
          [0, 0],
          [1, 0],
        ]),
      ],
    })

    expect(() => measure.elevationProfile('a')).toThrow(/earth\.addPlugin\(measure\)/)
  })
})
