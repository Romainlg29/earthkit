import { describe, expect, it, vi } from 'vitest'

import { Draw } from '../src/Draw.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import type { OverlayContent } from '../src/render/LiveOverlay.js'
import { featureCenter, featureRotationDegrees, rotateFeature } from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import { distanceMeters, CENTER, rectangle, altitudes, screenEvent, handleOnScreen, dragOnScreen, selectIn, key } from './helpers/transformHelpers.js'

describe('the gizmo of the select mode (7 of 7)', () => {
  it('keeps the gizmo per view and feature version, and clears the hovered handle with the selection', () => {
    const { setup, mode } = selectIn([rectangle()])
    let view = 1

    setup.context.viewVersion = () => view
    const basisOf = () => (mode as unknown as { gizmoBasis(feature: DrawFeature): unknown }).gizmoBasis(setup.store.get('box')!)
    const first = basisOf()

    expect(first).not.toBeNull()
    expect(basisOf()).toBe(first)
    view = 2
    expect(basisOf()).not.toBe(first)
    const arrow = handleOnScreen(mode, 'move-x')

    mode.hover(screenEvent(arrow.x, arrow.y))
    expect((mode as unknown as { hoveredHandle: string | null }).hoveredHandle).toBe('move-x')
    mode.setSelection([])
    expect((mode as unknown as { hoveredHandle: string | null }).hoveredHandle).toBeNull()
  })
  it('raises with a knob up the screen when seen from straight above', () => {
    const { setup, mode } = selectIn([rectangle()])

    setup.context.projectAtHeight = position => setup.toScreen(position, 0)
    const knob = handleOnScreen(mode, 'move-z')
    const center = handleOnScreen(mode, 'move-free')

    expect(knob.x).toBeCloseTo(center.x, 6)
    expect(center.y - knob.y).toBeCloseTo(68, 0)
    dragOnScreen(mode, knob, [
      [0, -10],
      [0, -40],
    ])
    expect(Math.min(...altitudes(setup.store.get('box')!))).toBeGreaterThan(100)
  })
})

describe('gizmo settings of a Draw', () => {
  it('sets the tool and the space on its select modes, in its state', () => {
    const select = new SelectMode({ gizmoTool: 'rotate' })
    const draw = new Draw({ modes: [select], mode: 'select' })

    expect(draw.getState().gizmoTool).toBe('rotate')
    const states: string[] = []

    draw.subscribe(state => states.push(`${state.gizmoTool} ${state.gizmoSpace}`))
    draw.setGizmoTool('scale')
    draw.setGizmoSpace('local')
    expect(states).toEqual(['scale world', 'scale local'])
    expect([select.gizmoTool, select.gizmoSpace]).toEqual(['scale', 'local'])
    expect(() => draw.setGizmoTool('stretch' as never)).toThrow(/Draw.setGizmoTool: "stretch" is no gizmo tool/)
    expect(() => draw.setGizmoSpace('screen' as never)).toThrow(/pick 'world' or 'local'/)
  })
})

describe('keyboard transforms (1 of 2)', () => {
  it('is off by default in a Draw', () => {
    expect(new Draw().keyboard).toBe(false)
    expect(new Draw({ keyboard: true }).keyboard).toBe(true)
    expect(new Draw().getState()).toMatchObject({ gizmoTool: 'all', gizmoSpace: 'world' })
  })
  it('moves with G under the pointer, locks to east with X, and confirms with Enter in one update', () => {
    const { setup, mode } = selectIn([rectangle()])

    mode.hover(screenEvent(0, 0))
    expect(mode.keyDown(key('g'))).toBe(true)
    expect(mode.transforming).toBe('move')
    mode.hover(screenEvent(50, -40))
    expect(setup.updates).toHaveLength(0)
    expect(mode.keyDown(key('x'))).toBe(true)
    expect(mode.keyDown(key('Enter'))).toBe(true)
    expect(setup.updates).toHaveLength(1)
    const moved = featureCenter(setup.store.get('box')!)

    expect(moved[0]).toBeCloseTo(CENTER[0] + 0.005, 4)
    expect(moved[1]).toBeCloseTo(CENTER[1], 5)
    expect(mode.transforming).toBeNull()
  })
})

describe('keyboard transforms (2 of 2)', () => {
  it('turns with R and scales up with S then Z; Escape and a right click cancel, a click confirms', () => {
    const { setup, mode } = selectIn([rectangle()])

    mode.hover(screenEvent(60, 0))
    mode.keyDown(key('r'))
    mode.hover(screenEvent(0, 60))
    expect(mode.keyDown(key('Escape'))).toBe(true)
    expect(setup.updates).toHaveLength(0)
    mode.hover(screenEvent(60, 0))
    mode.keyDown(key('r'))
    mode.hover(screenEvent(0, 60))
    expect(mode.secondaryPress()).toBe(true)
    expect(setup.updates).toHaveLength(0)
    expect(mode.secondaryPress()).toBe(false)
    mode.hover(screenEvent(60, 0))
    mode.keyDown(key('r'))
    mode.hover(screenEvent(0, 60))
    mode.click(screenEvent(0, 60))
    expect(setup.updates).toHaveLength(1)
    expect(Math.abs(featureRotationDegrees(setup.store.get('box')!))).toBeGreaterThan(1)
    // Twice as far from the gizmo's center: twice as tall.
    const center = handleOnScreen(mode, 'move-free')

    mode.hover(screenEvent(center.x + 30, center.y))
    mode.keyDown(key('s'))
    mode.keyDown(key('z'))
    expect(mode.pointerDown(screenEvent(center.x + 60, center.y))).toBe(true)
    mode.pointerUp(screenEvent(center.x + 60, center.y))
    expect(setup.updates).toHaveLength(2)
    const scaled = setup.store.get('box')!

    expect(Math.max(...altitudes(scaled))).toBeCloseTo(600, 0)
    expect(Math.min(...altitudes(scaled))).toBeCloseTo(0, 3)
  })
})

describe('keyboard transform edge cases (1 of 2)', () => {
  it('starts from where the last drag left the pointer', () => {
    const { setup, mode } = selectIn([rectangle()])

    // A body drag 100 px east, then G without moving the pointer.
    mode.pointerDown(screenEvent(-30, 95))
    mode.pointerMove(screenEvent(20, 95))
    mode.pointerMove(screenEvent(70, 95))
    mode.pointerUp(screenEvent(70, 95))
    const after = featureCenter(setup.store.get('box')!)

    expect(after[0]).toBeCloseTo(CENTER[0] + 0.01, 4)
    mode.keyDown(key('g'))
    mode.keyDown(key('x'))
    mode.hover(screenEvent(120, 95))
    mode.keyDown(key('Enter'))
    expect(featureCenter(setup.store.get('box')!)[0]).toBeCloseTo(after[0] + 0.005, 4)
  })
  it('follows the pointer on the new view after a zoom', () => {
    const { setup, mode } = selectIn([rectangle()])
    let view = 1
    let zoom = 1

    setup.context.viewVersion = () => view
    setup.context.projectAtHeight = (position, heightMeters) => {
      const screen = setup.toScreen(position, heightMeters)

      return { x: screen.x * zoom, y: screen.y * zoom }
    }
    const center = handleOnScreen(mode, 'move-free')

    mode.hover(screenEvent(center.x, center.y))
    mode.keyDown(key('g'))
    mode.hover(screenEvent(center.x + 50, center.y))
    zoom = 2
    view = 2
    mode.overlay({ features: [], lines: [], handles: [], polygons: [] } as OverlayContent)
    mode.keyDown(key('Enter'))
    // 50 px is half as far on the zoomed view.
    expect(featureCenter(setup.store.get('box')!)[0]).toBeCloseTo(CENTER[0] + 0.0025, 4)
  })
})

describe('keyboard transform edge cases (2 of 2)', () => {
  it('cancels when the focus leaves, leaves Ctrl and Cmd shortcuts alone, and refuses an axis pointing at the camera', () => {
    const { setup, mode } = selectIn([rectangle()])

    mode.hover(screenEvent(0, 0))
    expect(mode.keyDown({ key: 'g', ctrlKey: true } as KeyboardEvent)).toBe(false)
    expect(mode.keyDown({ key: 's', metaKey: true } as KeyboardEvent)).toBe(false)
    expect(mode.transforming).toBeNull()
    mode.keyDown(key('g'))
    mode.hover(screenEvent(40, 0))
    mode.focusLost()
    expect(mode.transforming).toBeNull()
    expect(setup.updates).toHaveLength(0)
    // Seen along east (east collapses on the screen): X cannot lock a move, which stays free.
    setup.context.projectAtHeight = ([, latitude], heightMeters) => ({ x: heightMeters / 20, y: (CENTER[1] - latitude) * 10_000 - heightMeters / 10 })
    mode.keyDown(key('g'))
    expect(mode.keyDown(key('x'))).toBe(true)
    expect(mode.inspect()).toMatchObject({ keyboardTransform: { kind: 'move', axis: null } })
    expect(mode.keyDown(key('y'))).toBe(true)
    expect(mode.inspect()).toMatchObject({ keyboardTransform: { axis: 'y' } })
    mode.keyDown(key('Escape'))
    // Seen from straight above, up points at the camera: Z locks it as the knob does, up the screen raising it.
    setup.context.projectAtHeight = position => setup.toScreen(position, 0)
    mode.hover(screenEvent(0, 0))
    mode.keyDown(key('g'))
    mode.keyDown(key('z'))
    mode.hover(screenEvent(0, -20))
    mode.keyDown(key('Enter'))
    expect(Math.min(...altitudes(setup.store.get('box')!))).toBeGreaterThan(10)
  })
})

describe('right-click cancel in a Draw', () => {
  it('swallows the release and the menu of the press that cancelled, until the next press or a second', () => {
    type Handlers = {
      swallowContextMenu: boolean
      swallowContextMenuUntil: number
      onSecondaryPress(event: unknown): void
      onSecondaryRelease(event: unknown): void
      onContextMenu(event: unknown): void
    }
    const draw = new Draw({ keyboard: true }) as unknown as Handlers
    const event = (button = 2) => ({ button, stopPropagation: vi.fn(), preventDefault: vi.fn() })
    const swallow = () => {
      draw.swallowContextMenu = true
      draw.swallowContextMenuUntil = performance.now() + 1000
    }

    swallow()
    const release = event()

    draw.onSecondaryRelease(release)
    expect(release.preventDefault).toHaveBeenCalled()
    expect(release.stopPropagation).toHaveBeenCalled()
    const menu = event()

    draw.onContextMenu(menu)
    expect(menu.preventDefault).toHaveBeenCalled()
    // Only once: the next menu is the browser's.
    const next = event()

    draw.onContextMenu(next)
    expect(next.preventDefault).not.toHaveBeenCalled()
    // No menu came (a touch pad, another browser): the next press ends the swallowing.
    swallow()
    draw.onSecondaryPress(event(0))
    const later = event()

    draw.onContextMenu(later)
    expect(later.preventDefault).not.toHaveBeenCalled()
    // Nor after a second.
    swallow()
    draw.swallowContextMenuUntil = performance.now() - 1
    const stale = event()

    draw.onSecondaryRelease(stale)
    draw.onContextMenu(stale)
    expect(stale.preventDefault).not.toHaveBeenCalled()
  })
})

describe('free-form pivots', () => {
  it('turns a polygon around its vertex average, which stays put', () => {
    const triangle: DrawFeature = {
      type: 'Feature',
      id: 't',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [6.6, 46.45],
            [6.62, 46.45],
            [6.6, 46.47],
            [6.6, 46.45],
          ],
        ],
      },
    }
    const center = featureCenter(triangle)

    expect(center[0]).toBeCloseTo(6.6 + 0.02 / 3, 9)
    expect(center[1]).toBeCloseTo(46.45 + 0.02 / 3, 9)
    const after = featureCenter(rotateFeature(triangle, center, 40))

    expect(distanceMeters(center, after)).toBeLessThan(5)
  })
})
