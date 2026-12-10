import type { LineString, MultiPolygon, Polygon, Position } from 'geojson'
import { expect, vi } from 'vitest'

import { FeatureStore } from '../../src/FeatureStore.js'
import { distanceMeters as distanceBetween } from '../../src/geometry/positions.js'
import { prismMesh } from '../../src/mesh.js'
import type { DrawModeContext } from '../../src/modes/DrawMode.js'
import type { SelectMode } from '../../src/modes/SelectMode.js'
import { DEFAULT_DRAW_STYLE } from '../../src/style.js'
import type { DrawFeature, DrawPointerEvent } from '../../src/types.js'

export const distanceMeters = (from: Position, to: Position): number => distanceBetween([from[0]!, from[1]!], [to[0]!, to[1]!])

export const square = (): DrawFeature<Polygon> => ({
  type: 'Feature',
  id: 'square',
  properties: { name: 'field' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [0, 0],
      ],
    ],
  },
})
export const line = (): DrawFeature<LineString> => ({
  type: 'Feature',
  id: 'road',
  properties: {},
  geometry: {
    type: 'LineString',
    coordinates: [
      [0, 0, 100],
      [1, 0, 300],
    ],
  },
})

/** A context over a real store, projecting longitude, latitude to x = longitude × 100, y = latitude × 100 pixels. */
export const createContext = (features: DrawFeature[]) => {
  const store = new FeatureStore()

  store.set(features)
  const events: string[] = []
  const context: DrawModeContext = {
    earth: null as never,
    store,
    heights: { remember: vi.fn(), heightAt: () => 0 } as never,
    style: () => DEFAULT_DRAW_STYLE,
    createId: () => 'new',
    project: ([longitude, latitude]) => ({ x: longitude * 100, y: latitude * 100 }),
    // Heights rise up the screen, 1 px per kilometre.
    projectAtHeight: ([longitude, latitude], heightMeters) => ({ x: longitude * 100, y: latitude * 100 - heightMeters / 1000 }),
    changed: vi.fn(),
    create: created => {
      store.set(created)
      events.push(`create ${created.map(feature => feature.id).join()}`)
    },
    update: updated => {
      store.set(updated)
      events.push(`update ${updated.map(feature => feature.id).join()}`)
    },
    remove: ids => {
      store.remove(ids)
      events.push(`delete ${ids.join()}`)
    },
    setCursor: vi.fn(),
    holdDoubleClickZoom: vi.fn(),
    releaseDoubleClickZoom: vi.fn(),
  }

  return { context, store, events }
}

export const pointer = (x: number, y: number, pointerType = 'touch'): DrawPointerEvent => {
  return { screen: { xPixels: x, yPixels: y }, geographic: [x / 100, y / 100, 0], pointerType, originalEvent: {} as MouseEvent }
}

/** A box mesh 30 km tall over 0.2° to 0.8° east and north. */
export const box = (): DrawFeature<MultiPolygon> => ({
  type: 'Feature',
  id: 'box',
  properties: {},
  geometry: prismMesh(
    [
      [
        [0.2, 0.2],
        [0.8, 0.2],
        [0.8, 0.8],
        [0.2, 0.8],
      ],
    ],
    0,
    30_000,
  ),
})
/** Seen from the south and above, north up the screen: x = longitude × 100, y = -latitude × 100, heights 1 px per kilometre up. */
export const northUp = (features: DrawFeature[]) => {
  const created = createContext(features)

  created.context.project = ([longitude, latitude]) => ({ x: longitude * 100, y: -latitude * 100 })
  created.context.projectAtHeight = ([longitude, latitude], heightMeters) => ({ x: longitude * 100, y: -latitude * 100 - heightMeters / 1000 })

  return created
}
export const at = (x: number, y: number, pointerType = 'mouse'): DrawPointerEvent => ({
  screen: { xPixels: x, yPixels: y },
  geographic: [x / 100, -y / 100, 0],
  pointerType,
  originalEvent: {} as MouseEvent,
})
export const drag = (mode: SelectMode, from: { x: number; y: number }, to: { x: number; y: number }) => {
  expect(mode.pointerDown(at(from.x, from.y))).toBe(true)
  mode.pointerMove(at((from.x + to.x) / 2, (from.y + to.y) / 2))
  mode.pointerMove(at(to.x, to.y))
  mode.pointerUp(at(to.x, to.y))
}
export const altitudes = (feature: DrawFeature) => (feature.geometry as MultiPolygon).coordinates.flat(2).map(position => position[2]!)

/** Seen from the south-east and above: up goes up and right on the screen, so it never lies on north. */
export const slanted = (features: DrawFeature[]) => {
  const created = createContext(features)

  created.context.project = ([longitude, latitude]) => ({ x: longitude * 100, y: -latitude * 100 })
  created.context.projectAtHeight = ([longitude, latitude], heightMeters) => ({
    x: longitude * 100 + heightMeters / 2000,
    y: -latitude * 100 - heightMeters / 1000,
  })

  return created
}
export const shift = (x: number, y: number): DrawPointerEvent => ({ ...at(x, y), originalEvent: { shiftKey: true } as MouseEvent })
export const tapAt = (mode: SelectMode, event: DrawPointerEvent) => {
  mode.pointerDown(event)
  mode.pointerUp(event)
}
export const road = (): DrawFeature<LineString> => ({
  type: 'Feature',
  id: 'road',
  properties: {},
  geometry: {
    type: 'LineString',
    coordinates: [
      [0.2, 0.2],
      [0.5, 0.2],
      [0.8, 0.2],
      [0.8, 0.5],
    ],
  },
})
