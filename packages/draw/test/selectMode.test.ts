import type { LineString, Polygon } from 'geojson'
import { describe, expect, it, vi } from 'vitest'
import { featureMidpoints, featureVertices, groundBox, groundBoxWithinReach } from '../src/editing.js'
import { SelectMode } from '../src/modes/SelectMode.js'
import type { DrawFeature, DrawPointerEvent } from '../src/types.js'
import { createContext, line, pointer, square } from './helpers/editFixtures.js'

describe('select mode, double-click zoom hold', () => {
  it('holds the double-click zoom while something is selected and releases it when the selection is deleted', () => {
    const { context } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    expect(context.holdDoubleClickZoom).toHaveBeenCalledTimes(1)
    expect(context.releaseDoubleClickZoom).not.toHaveBeenCalled()
    expect(mode.deleteSelection()).toBe(true)
    expect(context.releaseDoubleClickZoom).toHaveBeenCalledTimes(1)
  })
  it('releases it when the selected features are removed elsewhere', () => {
    const { context, store } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    store.remove(['square'])
    expect(mode.selectedFeatureIds()).toEqual([])
    expect(context.releaseDoubleClickZoom).toHaveBeenCalledTimes(1)
  })
})

describe('select mode, hover and handle caches', () => {
  it('tests one hover against one hit input per event and view, and keeps vertex handles per feature version', () => {
    const { context, store } = createContext([square()])
    let view = 0

    context.viewVersion = () => view
    const mode = new SelectMode()

    mode.enter(context)
    const internals = (
      mode as unknown as { state: { hitTesting: { hitInput(event: DrawPointerEvent): unknown; vertexHandlesOf(feature: DrawFeature): unknown } } }
    ).state.hitTesting
    const event = pointer(50, 50)
    const input = internals.hitInput(event)

    expect(internals.hitInput(event)).toBe(input)
    // Another event, or the camera moved: made anew.
    expect(internals.hitInput(pointer(50, 50))).not.toBe(input)
    const again = internals.hitInput(event)

    expect(again).not.toBe(input)
    view++
    expect(internals.hitInput(event)).not.toBe(again)
    mode.exit()
    mode.enter(context)
    const afterExit = internals.hitInput(event)

    expect(afterExit).toBe(internals.hitInput(event))
    // Without a view version, nothing kept.
    context.viewVersion = undefined
    expect(internals.hitInput(event)).not.toBe(internals.hitInput(event))
    const feature = store.get('square')!
    const handles = internals.vertexHandlesOf(feature)

    expect(internals.vertexHandlesOf(feature)).toBe(handles)
    expect(handles).toEqual({ vertices: featureVertices(feature), midpoints: featureMidpoints(feature) })
    expect(internals.vertexHandlesOf({ ...feature })).not.toBe(handles)
  })
})

describe('select mode, selecting with a tap', () => {
  it('selects with a tap, prefers a line over the polygon under it, and clears on the empty map', () => {
    const { context } = createContext([
      square(),
      {
        ...line(),
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.2, 0.5],
            [0.8, 0.5],
          ],
        },
      },
    ])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(50, 52))
    expect(mode.selectedFeatureIds()).toEqual(['road'])
    mode.click(pointer(50, 80))
    expect(mode.selectedFeatureIds()).toEqual(['square'])
    const selection = mode.selectedFeatureIds()

    expect(mode.selectedFeatureIds()).toBe(selection) // the same array until it changes
    mode.click(pointer(300, 300))
    expect(mode.selectedFeatureIds()).toEqual([])
  })
})

describe('select mode, draped features near a tap', () => {
  it('projects only the draped features near a tap, so a tap on a large data set stays cheap', () => {
    const far = Array.from({ length: 500 }, (_value, index): DrawFeature<Polygon> => ({
      ...square(),
      id: `far-${index}`,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [20, 20],
            [21, 20],
            [21, 21],
            [20, 21],
            [20, 20],
          ],
        ],
      },
    }))
    const across: DrawFeature<LineString> = {
      ...line(),
      id: 'across',
      geometry: {
        type: 'LineString',
        coordinates: [
          [179.9, 0],
          [180.1, 0],
        ],
      },
    }
    const { context } = createContext([...far, square()])
    const project = vi.spyOn(context, 'project')
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(50, 50))
    expect(mode.selectedFeatureIds()).toEqual(['square'])
    expect(project.mock.calls.length).toBeLessThan(50)
    // A box past 180° is within reach of a tap at -179.95°; features with altitudes are always tested
    expect(groundBoxWithinReach(groundBox(across)!, [-179.95, 0], 0.01, 0.01)).toBe(true)
    expect(groundBoxWithinReach(groundBox(across)!, [-179.5, 0], 0.01, 0.01)).toBe(false)
    expect(groundBox(line())).toBeNull()
  })
})

describe('select mode, taps in a tilted view and near edges', () => {
  it('tests every feature when a tap in a tilted view found none near the tapped ground', () => {
    // A view squashed 3 times north-south: tilted. A ridge trail 2° north is drawn 6 px from the tap.
    const ridge: DrawFeature<LineString> = {
      ...line(),
      id: 'ridge',
      geometry: {
        type: 'LineString',
        coordinates: [
          [-1, 2],
          [1, 2],
        ],
      },
    }
    const { context } = createContext([ridge])

    context.project = ([longitude, latitude]) => ({ x: longitude * 100, y: latitude * 3 })
    const mode = new SelectMode()

    mode.enter(context)
    // The ray hits the ground far beyond the ridge, as past a crest.
    mode.click({ ...pointer(0, 0, 'mouse'), geographic: [0, -40, 0] })
    expect(mode.selectedFeatureIds()).toEqual(['ridge'])
  })
  it('selects the polygon that contains a tap over a neighbour whose edge is near', () => {
    const left = square()
    const right: DrawFeature<Polygon> = {
      ...square(),
      id: 'right',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [1, 0],
            [2, 0],
            [2, 1],
            [1, 1],
            [1, 0],
          ],
        ],
      },
    }
    const { context } = createContext([right, left])
    const mode = new SelectMode()

    mode.enter(context)
    mode.click(pointer(110, 50)) // 10 px inside the right one, within a finger's reach of the left one's edge
    expect(mode.selectedFeatureIds()).toEqual(['right'])
  })
})

describe('select mode, points inside a selection and the camera', () => {
  it('selects a point inside the selected polygon with a tap on it', () => {
    const { context } = createContext([square(), { type: 'Feature', id: 'well', properties: {}, geometry: { type: 'Point', coordinates: [0.5, 0.5] } }])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(52, 50))).toBe(true) // a press inside the selection may be a drag
    mode.pointerUp(pointer(52, 50))
    expect(mode.selectedFeatureIds()).toEqual(['well'])
  })
  it('forgets the picked vertex and the undo history when the feature changes elsewhere, and drops a drag on it', () => {
    const { context, store } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    mode.setSelection(['square'])
    mode.setEditingVertices(true)
    mode.pointerDown(pointer(50, 0)) // insert a vertex: one edit to undo
    mode.pointerUp(pointer(50, 0))
    mode.pointerDown(pointer(100, 100))
    mode.pointerUp(pointer(100, 100))
    expect(mode.status().canUndo).toBe(true)
    store.set([square()]) // replaced by the app
    expect(mode.status().canUndo).toBe(false)
    // The pick was on the old version, so it is gone: Delete removes nothing, never another vertex (nor the feature
    // in edit mode).
    expect(mode.inspect()).toMatchObject({ picked: null, pickedElements: [] })
    expect(mode.deleteSelection()).toBe(false)
    expect((store.get('square')!.geometry as Polygon).coordinates[0]).toHaveLength(5)
    mode.pointerDown(pointer(100, 100))
    store.set([{ ...square(), properties: { name: 'renamed' } }])
    mode.pointerMove(pointer(150, 150))
    mode.pointerUp(pointer(150, 150))
    expect((store.get('square')!.geometry as Polygon).coordinates[0]![2]).toEqual([1, 1])
    expect(store.get('square')!.properties).toEqual({ name: 'renamed' })
  })
  it('leaves presses off the selection to the camera, so one finger still pans', () => {
    const { context } = createContext([square()])
    const mode = new SelectMode()

    mode.enter(context)
    expect(mode.pointerDown(pointer(50, 50))).toBe(false) // nothing selected yet
    mode.setSelection(['square'])
    expect(mode.pointerDown(pointer(300, 300))).toBe(false)
  })
})
