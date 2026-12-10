import type { MultiPolygon, Polygon, Position } from 'geojson'
import { expect, vi } from 'vitest'

import { FeatureStore } from '../../src/FeatureStore.js'
import { distanceMeters as distanceBetween } from '../../src/geometry/positions.js'
import { indexMesh, isClosedMesh, meshVolume } from '../../src/mesh.js'
import type { DrawModeContext } from '../../src/modes/DrawMode.js'
import { createRectangle, destination } from '../../src/shapes.js'
import { DEFAULT_DRAW_STYLE } from '../../src/style.js'
import type { DrawFeature, DrawPointerEvent } from '../../src/types.js'

export const distanceMeters = (from: Position, to: Position): number => distanceBetween([from[0]!, from[1]!], [to[0]!, to[1]!])

export const CENTER: [number, number] = [6.6, 46.45]

/** Twice the signed area in degrees: positive for counter-clockwise rings. */
export const signedArea = (ring: number[][]): number => {
  let area = 0

  for (let index = 0; index + 1 < ring.length; index++) area += ring[index]![0]! * ring[index + 1]![1]! - ring[index + 1]![0]! * ring[index]![1]!

  return area
}

/** Expects a mesh closed, wound outwards (counter-clockwise seen from outside), every ring closed and every position with an altitude. */
export const expectClosedOutwards = (geometry: MultiPolygon): void => {
  for (const face of geometry.coordinates) {
    for (const ring of face) {
      expect(ring[0]).toEqual(ring.at(-1))
      for (const position of ring) expect(position).toHaveLength(3)
    }
  }

  const mesh = indexMesh(geometry)

  expect(isClosedMesh(mesh)).toBe(true)
  expect(meshVolume(mesh)).toBeGreaterThan(0)
}

export const square: Position[] = [
  [0, 0],
  [0.01, 0],
  [0.01, 0.01],
  [0, 0.01],
]

export const feature = (geometry: DrawFeature['geometry'], properties: Record<string, unknown> = {}): DrawFeature => ({
  type: 'Feature',
  id: 'f',
  properties,
  geometry,
})

/** A mode context whose projection puts longitude, latitude at x = longitude × 1000, y = latitude × 1000 pixels. */
export const createContext = () => {
  const created: DrawFeature[] = []
  let ids = 0
  const context: DrawModeContext = {
    earth: null as never,
    store: new FeatureStore(),
    heights: { remember: vi.fn(), heightAt: () => 0 } as never,
    style: () => DEFAULT_DRAW_STYLE,
    createId: () => `feature-${++ids}`,
    project: ([longitude, latitude]) => ({ x: longitude * 1000, y: latitude * 1000 }),
    changed: vi.fn(),
    create: features => void created.push(...features),
    update: vi.fn(),
    remove: vi.fn(),
    projectAtHeight: ([longitude, latitude]) => ({ x: longitude * 1000, y: latitude * 1000 }),
    setCursor: vi.fn(),
    holdDoubleClickZoom: vi.fn(),
    releaseDoubleClickZoom: vi.fn(),
  }

  return { context, created }
}

export const tap = (longitude: number, latitude: number): DrawPointerEvent => {
  return {
    screen: { xPixels: longitude * 1000, yPixels: latitude * 1000 },
    geographic: [longitude, latitude, 0],
    pointerType: 'mouse',
    originalEvent: {} as MouseEvent,
  }
}

export const square2D = (): Position[] => {
  return [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ]
}

export const store = new FeatureStore()
export const meshFeature = (geometry: DrawFeature['geometry']): DrawFeature => ({ type: 'Feature', id: 'f', properties: {}, geometry })
export const flatPair = (): DrawFeature => ({
  type: 'Feature',
  id: 'pair',
  properties: {},
  geometry: {
    type: 'MultiPolygon',
    coordinates: [
      (createRectangle(CENTER, 1000, 1000).geometry as Polygon).coordinates,
      (createRectangle(destination(CENTER, 3000, 90), 1000, 1000).geometry as Polygon).coordinates,
    ],
  },
})
