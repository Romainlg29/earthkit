import { describe, expect, it, vi } from 'vitest'

import { Draw } from '../src/Draw.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import type { OverlayContent } from '../src/render/LiveOverlay.js'
import { bearingDegrees, createRectangle } from '../src/shapes.js'
import { baseAltitudeOf, featureCenter, featureRotationDegrees, rotateFeatureAroundAxis } from '../src/transform.js'
import type { DrawFeature } from '../src/types.js'
import {
  altitudes,
  dragOnScreen,
  expectBox,
  handleOnScreen,
  measure,
  rectangle,
  screenEvent,
  selectIn,
  topFace,
  vertexDistances,
} from './helpers/transformFixtures.js'
import { CENTER } from './helpers/positionFixtures.js'

describe('the gizmo of the select mode, its handles', () => {
  it('draws arrows, plane squares, the center ring, arcs, cubes and the outer ring, the same size at any zoom', () => {
    const { setup, mode } = selectIn([rectangle()], {}, true)
    const names = mode.gizmoHandles().map(each => each.handle)

    for (const handle of [
      'move-x',
      'move-y',
      'move-z',
      'move-xy',
      'move-free',
      'rotate-x',
      'rotate-y',
      'rotate-z',
      'scale-x',
      'scale-y',
      'scale-z',
      'scale-uniform',
    ] as const) {
      expect(names).toContain(handle)
    }

    const content: OverlayContent = { features: [], lines: [], handles: [], polygons: [] }

    mode.overlay(content)
    expect(content.lines.filter(line => line.arrowheadPixels !== undefined)).toHaveLength(3)
    expect(content.handles.filter(handle => handle.shape === 'square')).toHaveLength(3)
    expect(content.handles.filter(handle => handle.shape === 'ring')).toHaveLength(2)
    expect(content.polygons!.length).toBeGreaterThanOrEqual(1)
    // The east arrow is 80 px long on the screen; zoomed in twice as close, still 80 px.
    const center = mode.gizmoHandles().find(each => each.handle === 'move-free')!
    const east = handleOnScreen(mode, 'move-x')

    expect(Math.hypot(east.x - center.x, east.y - center.y) / 0.6).toBeLessThan(81)
    const project = setup.context.projectAtHeight

    setup.context.projectAtHeight = (position, height) => {
      const screen = project(position, height)

      return { x: screen!.x * 2, y: screen!.y * 2 }
    }
    const zoomedCenter = handleOnScreen(mode, 'move-free')
    const zoomedEast = handleOnScreen(mode, 'move-x')

    expect(Math.hypot(zoomedEast.x - zoomedCenter.x, zoomedEast.y - zoomedCenter.y)).toBeCloseTo(Math.hypot(east.x - center.x, east.y - center.y), 3)
  })
})

describe('the gizmo of the select mode, moving', () => {
  it('moves along the east arrow only, in one update, and undoes it', () => {
    const { setup, mode } = selectIn([rectangle()])
    const arrow = handleOnScreen(mode, 'move-x')

    expect(
      dragOnScreen(mode, arrow, [
        [10, 3],
        [40, 12],
      ]),
    ).toBe(true)
    expect(setup.updates).toHaveLength(1)
    const moved = setup.store.get('box')!

    expect(featureCenter(moved)[0]).toBeGreaterThan(CENTER[0] + 0.003)
    // East along a great circle: a few centimetres south of the parallel.
    expect(featureCenter(moved)[1]).toBeCloseTo(CENTER[1], 5)
    expect(altitudes(moved)).toEqual(altitudes(rectangle()))
    expectBox(moved)
    mode.undo()
    expect(featureCenter(setup.store.get('box')!)[0]).toBeCloseTo(CENTER[0], 9)
  })
  it('raises a box with the up arrow, and gives a flat polygon altitudes', () => {
    const { setup, mode } = selectIn([rectangle()])

    // 1 px up the screen is 10 m up: 30 px raise it 300 m.
    dragOnScreen(mode, handleOnScreen(mode, 'move-z'), [
      [0, -10],
      [0, -30],
    ])
    const raised = setup.store.get('box')!

    expect(Math.min(...altitudes(raised))).toBeCloseTo(300, 3)
    expect(Math.max(...altitudes(raised))).toBeCloseTo(600, 3)
    expect(featureCenter(raised)[0]).toBeCloseTo(CENTER[0], 9)
    const flat = selectIn([{ ...createRectangle(CENTER, 1000, 2000), id: 'flat' } as DrawFeature])

    dragOnScreen(flat.mode, handleOnScreen(flat.mode, 'move-z'), [[0, -20]])
    expect(baseAltitudeOf(flat.setup.store.get('flat')!)).toBeCloseTo(200, 3)
  })
  it('moves on the ground with the center ring and the east-north square, the center under the pointer', () => {
    for (const handle of ['move-free', 'move-xy'] as const) {
      const { setup, mode } = selectIn([rectangle()])
      const grab = handleOnScreen(mode, handle)

      dragOnScreen(mode, grab, [
        [30, 0],
        [100, -50],
      ])
      const center = featureCenter(setup.store.get('box')!)

      expect(center[0]).toBeCloseTo(CENTER[0] + 0.01, 4)
      expect(center[1]).toBeCloseTo(CENTER[1] + 0.005, 4)
      expect(altitudes(setup.store.get('box')!)).toEqual(altitudes(rectangle()))
    }
  })
})

describe('the gizmo of the select mode, turning and tilting', () => {
  it('turns the heading with the arc around up, and snaps with Shift only when snapping is on', () => {
    const turnBy = (options: ConstructorParameters<typeof SelectMode>[0], shiftKey: boolean) => {
      const { setup, mode } = selectIn([rectangle()], options)
      const center = handleOnScreen(mode, 'move-free')
      const grab = handleOnScreen(mode, 'rotate-z')
      const radius = Math.hypot(grab.x - center.x, grab.y - center.y)
      const start = Math.atan2(grab.y - center.y, grab.x - center.x)
      const path: Array<[number, number]> = [0.2, 0.5, 0.7].map(turn => [
        center.x + radius * Math.cos(start + turn) - grab.x,
        center.y + radius * Math.sin(start + turn) - grab.y,
      ])

      dragOnScreen(mode, grab, path, { shiftKey })
      expect(setup.updates).toHaveLength(1)
      const turned = setup.store.get('box')!

      expectBox(turned)
      expect(altitudes(turned)).toEqual(altitudes(rectangle()))

      return featureRotationDegrees(turned)
    }
    // 0.7 rad clockwise on the screen (north up) is clockwise seen from above.
    const free = turnBy({}, true)

    expect(free).toBeGreaterThan(20)
    expect(Math.abs(free - Math.round(free / 15) * 15)).toBeGreaterThan(0.01)
    const snapped = turnBy({ snapping: true }, true)

    expect(Math.abs(snapped - Math.round(snapped / 15) * 15)).toBeLessThan(1e-6)
    expect(snapped).not.toBe(0)
  })
  it('tilts with the arc around east: the top face is no longer level, distances are kept', () => {
    // Seen looking north the arc around east is edge on, on the arrows: it hides.
    expect(
      selectIn([rectangle()])
        .mode.gizmoHandles()
        .map(each => each.handle),
    ).not.toContain('rotate-x')
    const { setup, mode } = selectIn([rectangle()], {}, true)

    dragOnScreen(mode, handleOnScreen(mode, 'rotate-x'), [
      [3, -5],
      [10, -20],
    ])
    expect(setup.updates).toHaveLength(1)
    const tilted = setup.store.get('box')!

    expectBox(tilted)
    const top = topFace(tilted)

    expect(Math.max(...top) - Math.min(...top)).toBeGreaterThan(10)
    const before = vertexDistances(rectangle())

    vertexDistances(tilted).forEach((distance, index) => expect(distance).toBeCloseTo(before[index]!, 2))
  })
})

describe('the gizmo of the select mode, scaling and undo', () => {
  it('scales along one axis with its cube, and uniformly with the outer ring', () => {
    const { setup, mode } = selectIn([rectangle()])
    const cube = handleOnScreen(mode, 'scale-x')
    const center = handleOnScreen(mode, 'move-free')

    // Dragged as far again from the center: twice as wide.
    dragOnScreen(mode, cube, [
      [10, 0],
      [cube.x - center.x, 0],
    ])
    const wider = setup.store.get('box')!

    expect(measure(wider)).toMatchObject({ widthMeters: expect.closeTo(2000, -1) as unknown, lengthMeters: expect.closeTo(2000, 0) as unknown })
    expect(altitudes(wider)).toEqual(altitudes(rectangle()))
    const ring = mode.gizmoHandles().findLast(each => each.handle === 'scale-uniform')!

    dragOnScreen(mode, ring, [
      [10, 0],
      [ring.x - center.x, 0],
    ])
    const bigger = setup.store.get('box')!

    expect(measure(bigger).lengthMeters).toBeCloseTo(4000, -1)
    expect(Math.max(...altitudes(bigger))).toBeCloseTo(600, 0)
    expect(setup.updates).toHaveLength(2)
  })
  it('records nothing for a handle dragged back where it started, and still moves the body away from the handles', () => {
    const { setup, mode } = selectIn([rectangle()])
    const arrow = handleOnScreen(mode, 'move-x')

    dragOnScreen(mode, arrow, [
      [30, 0],
      [0, 0],
    ])
    expect(setup.updates).toHaveLength(0)
    expect(mode.status().canUndo).toBe(false)
    // Inside the box, south of the gizmo and out of reach of its handles: the body.
    expect(mode.pointerDown(screenEvent(-30, 95))).toBe(true)
    expect(mode.inspect()).toMatchObject({ drag: { kind: 'feature' } })
    mode.pointerCancel()
    expect(mode.pointerDown(screenEvent(5000, 0))).toBe(false)
  })
})

describe('the gizmo of the select mode, tools and local space', () => {
  it('shows only the picked tool, and turns handle groups off with options', () => {
    const { mode } = selectIn([rectangle()])
    const kinds = () => [...new Set(mode.gizmoHandles().map(each => each.handle.split('-')[0]))].sort()

    expect(kinds()).toEqual(['move', 'rotate', 'scale'])
    mode.setGizmoTool('move')
    expect(kinds()).toEqual(['move'])
    mode.setGizmoTool('rotate')
    expect(kinds()).toEqual(['rotate'])
    mode.setGizmoTool('scale')
    expect(kinds()).toEqual(['scale'])
    // With the scale tool the center ring scales too.
    expect(mode.gizmoHandles().filter(each => each.handle === 'scale-uniform')).toHaveLength(2)
    expect(() => mode.setGizmoTool('stretch' as never)).toThrow(/pick one of all, move, rotate, scale/)
    const limited = selectIn([rectangle()], { rotate: false, scale: false })

    expect([...new Set(limited.mode.gizmoHandles().map(each => each.handle.split('-')[0]))]).toEqual(['move'])
  })
  it('moves along the feature’s own axes in local space', () => {
    const turned = { ...createRectangle(CENTER, 1000, 2000, { rotationDegrees: 30, baseHeightMeters: 0, heightMeters: 10 }), id: 'box' } as DrawFeature
    const { setup, mode } = selectIn([turned], { gizmoSpace: 'local' })

    expect(mode.gizmoSpace).toBe('local')
    dragOnScreen(mode, handleOnScreen(mode, 'move-x'), [
      [5, 5],
      [30, 20],
    ])
    const moved = featureCenter(setup.store.get('box')!)

    // Along its width: 120° from north.
    expect(bearingDegrees(featureCenter(turned), moved)).toBeCloseTo(120, 0)
  })
  it('flips the horizontal arrows that point away from the camera, never a tilted local up', () => {
    const { setup, mode } = selectIn([rectangle()])
    const center = handleOnScreen(mode, 'move-free')

    // North runs away from this camera: its arrow points south, down the screen; up stays up.
    expect(handleOnScreen(mode, 'move-y').y).toBeGreaterThan(center.y)
    expect(handleOnScreen(mode, 'move-z').y).toBeLessThan(center.y)
    delete setup.context.depthAtHeight
    expect(selectIn([rectangle()]).mode.gizmoHandles().length).toBeGreaterThan(0)
    const tilted = rotateFeatureAroundAxis(rectangle(), { center: [...CENTER, 150], axis: [1, 0, 0], angleDegrees: 5 })
    const local = selectIn([tilted], { gizmoSpace: 'local' })

    expect(handleOnScreen(local.mode, 'move-z').y).toBeLessThan(handleOnScreen(local.mode, 'move-free').y)
    // Dragged up the screen it rises.
    dragOnScreen(local.mode, handleOnScreen(local.mode, 'move-z'), [
      [0, -10],
      [0, -20],
    ])
    expect(Math.min(...altitudes(local.setup.store.get('box')!))).toBeGreaterThan(Math.min(...altitudes(tilted)) + 100)
  })
})

describe('the gizmo of the select mode, touch and terrain sampling', () => {
  it('gives a finger the handles within its reach, inside the body too, and the body elsewhere', () => {
    const { mode } = selectIn([rectangle()], { gizmoTool: 'move' })
    const arrow = handleOnScreen(mode, 'move-x')

    // 12 px off the east arrow, over the box: within a finger's 22 px reach, so the arrow (a mouse's 10 px miss it).
    expect(mode.pointerDown(screenEvent(arrow.x + 5, arrow.y + 12))).toBe(true)
    expect(mode.inspect()).toMatchObject({ drag: { kind: 'feature' } })
    mode.pointerCancel()
    expect(mode.pointerDown(screenEvent(arrow.x + 5, arrow.y + 12, { pointerType: 'touch' }))).toBe(true)
    expect(mode.inspect()).toMatchObject({ drag: { kind: 'transform', handle: 'move-x' } })
    mode.pointerCancel()
    const small = selectIn([rectangle()], { gizmoSizePixels: 40 }).mode

    expect(small.pointerDown(screenEvent(-30, 90, { pointerType: 'touch' }))).toBe(true)
    expect(small.inspect()).toMatchObject({ drag: { kind: 'feature' } })
  })
  it('samples the terrain under a draped feature once per drag, not on every move', () => {
    const flat = { ...createRectangle(CENTER, 1000, 2000), id: 'flat' } as DrawFeature
    const { setup, mode } = selectIn([flat])
    const immediate = vi.fn()
    const heights = setup.context.heights as unknown as { heightAt: (...parameters: unknown[]) => number }

    heights.heightAt = (...parameters: unknown[]) => {
      if ((parameters[3] as { immediate?: boolean } | undefined)?.immediate === true) immediate()

      return 0
    }
    const knob = handleOnScreen(mode, 'move-z')

    mode.pointerDown(screenEvent(knob.x, knob.y))
    mode.pointerMove(screenEvent(knob.x, knob.y - 5))
    const sampled = immediate.mock.calls.length

    // The four corners (the ring closes on the first), each sampled once.
    expect(sampled).toBeGreaterThan(0)
    expect(sampled).toBeLessThanOrEqual(4)
    for (let step = 2; step <= 6; step++) mode.pointerMove(screenEvent(knob.x, knob.y - 5 * step))

    mode.pointerUp(screenEvent(knob.x, knob.y - 30))
    expect(setup.updates).toHaveLength(1)
    expect(immediate.mock.calls.length).toBe(sampled)
  })
})

describe('the gizmo of the select mode, caches and the up knob', () => {
  it('keeps the gizmo per view and feature version, and clears the hovered handle with the selection', () => {
    const { setup, mode } = selectIn([rectangle()])
    let view = 1

    setup.context.viewVersion = () => view
    const basisOf = () =>
      (mode as unknown as { state: { gizmo: { gizmoBasis(feature: DrawFeature): unknown } } }).state.gizmo.gizmoBasis(setup.store.get('box')!)
    const first = basisOf()

    expect(first).not.toBeNull()
    expect(basisOf()).toBe(first)
    view = 2
    expect(basisOf()).not.toBe(first)
    const arrow = handleOnScreen(mode, 'move-x')

    mode.hover(screenEvent(arrow.x, arrow.y))
    expect((mode as unknown as { state: { hoveredHandle: string | null } }).state.hoveredHandle).toBe('move-x')
    mode.setSelection([])
    expect((mode as unknown as { state: { hoveredHandle: string | null } }).state.hoveredHandle).toBeNull()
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
