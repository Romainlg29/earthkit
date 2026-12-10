import { describe, expect, it, vi } from 'vitest'

import { FeatureStore } from '../src/FeatureStore.js'
import { type DrawModeContext } from '../src/modes/DrawMode.js'
import { LineStringMode, PointMode, PolygonMode } from '../src/modes/PathModes.js'
import type { OverlayContent } from '../src/render/LiveOverlay.js'
import { DEFAULT_DRAW_STYLE } from '../src/style.js'
import type { DrawFeature, DrawPointerEvent } from '../src/types.js'

/** A mode context whose projection puts longitude, latitude at x = longitude × 100, y = latitude × 100 pixels. */
const createContext = () => {
  const created: DrawFeature[] = []
  let ids = 0
  const context: DrawModeContext = {
    earth: null as never,
    store: new FeatureStore(),
    heights: { remember: vi.fn(), heightAt: () => 0 } as never,
    style: () => DEFAULT_DRAW_STYLE,
    createId: () => `feature-${++ids}`,
    project: ([longitude, latitude]) => ({ x: longitude * 100, y: latitude * 100 }),
    changed: vi.fn(),
    create: features => void created.push(...features),
    update: vi.fn(),
    projectAtHeight: ([longitude, latitude]) => ({ x: longitude * 100, y: latitude * 100 }),
    remove: vi.fn(),
    setCursor: vi.fn(),
    holdDoubleClickZoom: vi.fn(),
    releaseDoubleClickZoom: vi.fn(),
  }

  return { context, created }
}
const tap = (longitude: number, latitude: number, pointerType = 'mouse'): DrawPointerEvent => {
  return { screen: { xPixels: longitude * 100, yPixels: latitude * 100 }, geographic: [longitude, latitude, 0], pointerType, originalEvent: {} as MouseEvent }
}
const key = (name: string): KeyboardEvent => {
  return { key: name } as KeyboardEvent
}

describe('placement modes, points and lines', () => {
  it('places a point per tap, holding double-click zoom off', () => {
    const { context, created } = createContext()
    const mode = new PointMode({ properties: { kind: 'pin' } })

    mode.enter(context)
    mode.click(tap(1, 2))
    expect(context.holdDoubleClickZoom).toHaveBeenCalled()
    expect(created).toEqual([{ type: 'Feature', id: 'feature-1', properties: { kind: 'pin' }, geometry: { type: 'Point', coordinates: [1, 2] } }])
  })
  it('draws a line string, finishing on a tap on its last vertex', () => {
    const { context, created } = createContext()
    const mode = new LineStringMode()

    mode.enter(context)
    mode.click(tap(0, 0))
    // A second tap on the only vertex is a double tap: nothing to finish yet, and nothing placed.
    mode.click(tap(0.01, 0))
    expect(mode.status()).toEqual({ drawing: true, vertexCount: 1, canFinish: false, canUndo: true })
    mode.click(tap(1, 1))
    mode.click(tap(1.05, 1)) // 5 pixels from the last vertex
    expect(created).toHaveLength(1)
    expect(created[0]!.geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    })
    expect(mode.status().drawing).toBe(false)
  })
})

describe('placement modes, closing polygons and keyboard', () => {
  it('closes a polygon on a tap on its first vertex, with wider tolerance for fingers', () => {
    const { context, created } = createContext()
    const mode = new PolygonMode()

    mode.enter(context)
    for (const [longitude, latitude] of [
      [0, 0],
      [1, 0],
      [1, 1],
    ] as const) {
      mode.click(tap(longitude, latitude, 'touch'))
    }

    mode.click(tap(0.15, 0.1, 'touch')) // 18 pixels away: a finger's tap still hits
    expect(created[0]!.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    })
  })
  it('undoes, cancels and finishes from the keyboard', () => {
    const { context, created } = createContext()
    const mode = new PolygonMode()

    mode.enter(context)
    for (const [longitude, latitude] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const) {
      mode.click(tap(longitude, latitude))
    }

    expect(mode.keyDown(key('Backspace'))).toBe(true)
    expect(mode.status().vertexCount).toBe(3)
    expect(mode.keyDown(key('Enter'))).toBe(true)
    expect(created).toHaveLength(1)
    mode.click(tap(5, 5))
    expect(mode.keyDown(key('Escape'))).toBe(true)
    expect(mode.status().drawing).toBe(false)
    expect(created).toHaveLength(1)
  })
})

describe('placement modes, the live preview', () => {
  it('draws the feature in progress through the mouse, with its vertices as handles', () => {
    const { context } = createContext()
    const mode = new PolygonMode()

    mode.enter(context)
    mode.click(tap(0, 0))
    mode.click(tap(1, 0))
    mode.hover(tap(1, 1))
    const content: OverlayContent = { features: [], lines: [], handles: [] }

    mode.overlay(content)
    expect(content.features[0]!.feature.geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    })
    expect(content.handles.map(handle => handle.position)).toEqual([
      [0, 0],
      [1, 0],
    ])
  })
})
