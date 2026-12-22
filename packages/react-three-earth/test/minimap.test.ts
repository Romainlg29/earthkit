// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MinimapControl } from '../src/controls/MinimapControl.js'
import { fitMinimapView, footprintPolygon, minimapTiles, projectOnMinimap, unprojectOnMinimap } from '../src/controls/minimapView.js'
import { createFakeEarth } from './helpers/mapControlsHelpers.js'

const view = { longitudeDegrees: 0, latitudeDegrees: 0, zoom: 1, widthPixels: 200, heightPixels: 100 }

describe('the overview of a minimap', () => {
  it('projects and unprojects positions around its centre', () => {
    const moved = { ...view, longitudeDegrees: 170, latitudeDegrees: 45, zoom: 3 }
    const [x, y] = projectOnMinimap(moved, 185, 50)

    expect(x).toBeCloseTo(100 + (15 / 360) * 4096)
    expect(y).toBeLessThan(50)
    const [longitude, latitude] = unprojectOnMinimap(moved, x, y)

    expect(longitude).toBeCloseTo(-175)
    expect(latitude).toBeCloseTo(50)
  })

  it('covers its canvas with tiles, wrapped sideways', () => {
    // The world is 1024 px wide: 4 tiles of 256 across at a pixel ratio of 1.
    const tiles = minimapTiles({ ...view, longitudeDegrees: 180 }, 256, 1, 18)

    expect(new Set(tiles.map(({ level }) => level))).toEqual(new Set([2]))
    expect(tiles.map(({ x, y }) => [x, y])).toEqual([
      [3, 1],
      [3, 2],
      [0, 1],
      [0, 2],
    ])
    expect(Math.min(...tiles.map(({ left }) => left))).toBeLessThanOrEqual(0)
    expect(minimapTiles(view, 256, 1, 1)[0]!.level).toBe(1)
  })

  it('stays inside the map: never shorter than its canvas, never past a pole', () => {
    const fitted = fitMinimapView({ ...view, zoom: -4, latitudeDegrees: 80, heightPixels: 256 })

    expect(fitted.zoom).toBe(-1)
    expect(fitted.latitudeDegrees).toBeCloseTo(0)
  })

  it('outlines what the camera shows across the antimeridian, and around a pole', () => {
    const outline = footprintPolygon({ ...view, longitudeDegrees: 179 }, [
      [175, 5],
      [-175, 5],
      [-175, -5],
      [175, -5],
    ])

    expect(Math.max(...outline.map(([across]) => across)) - Math.min(...outline.map(([across]) => across))).toBeCloseTo((10 / 360) * 1024)
    const aroundPole = footprintPolygon(
      { ...view, latitudeDegrees: 60 },
      Array.from({ length: 12 }, (_unused, index) => [index * 30 - 180, 50] as [number, number]),
    )

    // The outline, closed along the map's northern edge over its whole width.
    expect(Math.max(...aroundPole.map(([across]) => across)) - Math.min(...aroundPole.map(([across]) => across))).toBeCloseTo(1024)
    expect(aroundPole).toHaveLength(15)
    expect(footprintPolygon(view, [])).toEqual([])
  })
})

const calls: string[] = []
const context = new Proxy({} as Record<string, unknown>, {
  get:
    (_target, name) =>
    (...parameters: unknown[]) =>
      calls.push(`${String(name)}(${parameters.length})`),
  set: () => true,
})

beforeEach(() => {
  calls.length = 0
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(200)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const start = () => {
  const { earth, state, camera } = createFakeEarth()
  const jumpTo = vi.fn()

  Object.assign(camera, {
    jumpTo,
    readEllipsoidView: camera.getView,
    getFootprint: () => [
      [-5, 5],
      [5, 5],
      [5, -5],
      [-5, -5],
    ],
  })
  const canvas = document.createElement('canvas')

  canvas.setPointerCapture = () => {}
  const minimap = new MinimapControl({ earth, url: 'https://tiles.test/{z}/{x}/{y}.png' })

  return { earth, state, camera, jumpTo, canvas, minimap, detach: minimap.attachCanvas(canvas) }
}

const press = (canvas: HTMLCanvasElement, type: string, offsetX: number, offsetY: number) =>
  canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, offsetX, offsetY }))

describe('MinimapControl', () => {
  it('draws once a frame, however often the camera moves, and stops when detached', () => {
    const { earth, state, minimap, detach } = start()

    vi.advanceTimersToNextFrame()
    expect(calls.filter(call => call.startsWith('clearRect'))).toHaveLength(1)
    expect(minimap.getState()).toMatchObject({ visible: true, zoom: 1, accessibleLabel: 'Overview map' })
    state.zoom = 8
    earth.dispatchEvent({ type: 'move' } as never)
    earth.dispatchEvent({ type: 'rotate' } as never)
    vi.advanceTimersToNextFrame()
    expect(calls.filter(call => call.startsWith('clearRect'))).toHaveLength(2)
    expect(minimap.getState().zoom).toBe(4)
    detach()
    earth.dispatchEvent({ type: 'rotate' } as never)
    vi.advanceTimersToNextFrame()
    expect(calls.filter(call => call.startsWith('clearRect'))).toHaveLength(2)
  })

  it('goes where it is clicked, and pulls the map along when dragged', () => {
    const { camera, jumpTo, canvas } = start()

    press(canvas, 'pointerdown', 151.2, 50)
    press(canvas, 'pointerup', 151.2, 50)
    const { center } = (camera.easeTo.mock.calls as unknown as Array<[{ center: [number, number] }]>)[0]![0]

    expect(center[0]).toBeCloseTo((51.2 / 1024) * 360)
    expect(center[1]).toBeCloseTo(0)

    press(canvas, 'pointerdown', 100, 50)
    press(canvas, 'pointermove', 120, 50)
    press(canvas, 'pointerup', 120, 50)
    expect((jumpTo.mock.calls[0] as [{ center: [number, number] }])[0].center[0]).toBeCloseTo((-20 / 1024) * 360)
    expect(camera.easeTo).toHaveBeenCalledTimes(1)
  })
})

describe('the life of a MinimapControl', () => {
  it('appears with the first view of a camera that never moves', () => {
    const { earth, camera, minimap } = start()

    Object.assign(camera, { ready: false })
    const late = new MinimapControl({ earth, url: 'https://tiles.test/{z}/{x}/{y}.png' })
    const changed = vi.fn()

    late.subscribe(changed)
    earth.dispatchEvent({ type: 'update' } as never)
    expect(late.getState().visible).toBe(false)
    Object.assign(camera, { ready: true })
    earth.dispatchEvent({ type: 'update' } as never)
    expect(late.getState().visible).toBe(true)
    earth.dispatchEvent({ type: 'update' } as never)
    expect(changed).toHaveBeenCalledTimes(1)
    minimap.dispose()
  })

  it('needs a tile template', () => {
    expect(() => new MinimapControl({ earth: createFakeEarth().earth, url: 'https://tiles.test/' })).toThrow(/{z}, {x} and {y}/)
  })
})
