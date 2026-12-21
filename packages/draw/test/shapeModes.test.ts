import type { MultiPolygon, Polygon } from 'geojson'
import { describe, expect, it } from 'vitest'

import { meshAltitudeRange, meshTop } from '../src/mesh.js'
import { LineStringMode, PolygonMode } from '../src/modes/PathModes.js'
import { CircleMode, RectangleMode, SphereMode } from '../src/modes/ShapeModes.js'
import { HeightSampler } from '../src/render/HeightSampler.js'
import { type OverlayContent } from '../src/render/LiveOverlay.js'
import { isSolidFeature } from '../src/render/SolidFeatures.js'
import type { DrawFeature } from '../src/types.js'
import { createContext, expectClosedOutwards, tap } from './helpers/shapeFixtures.js'
import { distanceMeters } from './helpers/positionFixtures.js'

describe('shape modes, circles, rectangles and spheres', () => {
  it('draws a circle from its center and a point on its edge, ignoring a second tap on the center', () => {
    const { context, created } = createContext()
    const mode = new CircleMode({ heightMeters: 120 })

    mode.enter(context)
    mode.click(tap(6.6, 46.45))
    expect(mode.status()).toMatchObject({ drawing: true, canUndo: true })
    mode.click(tap(6.6001, 46.45)) // a double tap's second tap, within 10 px
    expect(created).toHaveLength(0)
    mode.click(tap(6.62, 46.45))
    expect(created).toHaveLength(1)
    expect(created[0]!.id).toBe('feature-1')
    // A cylinder mesh: 64 walls, a top and a bottom, on the terrain (0 m here), its top 120 m up.
    const cylinder = created[0]!.geometry as MultiPolygon

    expect(cylinder.type).toBe('MultiPolygon')
    expect(cylinder.coordinates).toHaveLength(66)
    expectClosedOutwards(cylinder)
    const radius = distanceMeters([6.6, 46.45], [6.62, 46.45])

    for (const position of cylinder.coordinates[0]![0]!) {
      expect(distanceMeters([6.6, 46.45], position)).toBeCloseTo(radius, 3)
      expect(position[2]).toBe(120)
    }

    expect(created[0]!.properties).toEqual({})
    expect(mode.status().drawing).toBe(false)
  })
  it('draws flat rectangles between two corners and sphere meshes from a center and radius, and cancels with Escape', () => {
    const { context, created } = createContext()
    const rectangle = new RectangleMode()

    rectangle.enter(context)
    rectangle.click(tap(6.6, 46.45))
    rectangle.click(tap(6.62, 46.47))
    const ring = (created[0]!.geometry as Polygon).coordinates[0]!

    expect(Math.min(...ring.map(position => position[0]!))).toBeCloseTo(6.6, 3)
    expect(Math.max(...ring.map(position => position[1]!))).toBeCloseTo(46.47, 3)
    rectangle.click(tap(6.7, 46.5))
    expect(rectangle.keyDown({ key: 'Escape' } as KeyboardEvent)).toBe(true)
    expect(rectangle.status().drawing).toBe(false)
    const sphere = new SphereMode()

    sphere.enter(context)
    sphere.click(tap(6.6, 46.45))
    sphere.click(tap(6.6, 46.47))
    expect(created[0]!.geometry.type).toBe('Polygon')
    expect(created[1]!.geometry.type).toBe('MultiPolygon')
    expect(isSolidFeature(created[1]!)).toBe(true)
    expectClosedOutwards(created[1]!.geometry as MultiPolygon)
  })
})

describe('shape modes, rectangles over the antimeridian and boxes', () => {
  it('draws a rectangle across the antimeridian where it was tapped', () => {
    const { context, created } = createContext()

    context.project = ([longitude, latitude]) => ({ x: longitude * 1000, y: latitude * 1000 })
    const mode = new RectangleMode()

    mode.enter(context)
    mode.click(tap(179.9, 10))
    mode.click(tap(-179.9, 10.1))
    const ring = (created[0]!.geometry as Polygon).coordinates[0]!

    for (const [longitude] of ring) expect(Math.abs(Math.abs(longitude!) - 180)).toBeLessThan(0.2)
  })
  it('draws a box resting on the terrain under each corner, the tap heights standing in where it is not known', () => {
    const { context, created } = createContext()
    const relief = (longitude: number) => 400 + (longitude - 6.6) * 10_000

    context.heights.heightAt = ((longitude: number, _latitude: number, fallback = 0, options?: { immediate?: boolean }) =>
      options?.immediate === true ? relief(longitude) : fallback) as never
    const mode = new RectangleMode({ heightMeters: 50, properties: { kind: 'shed' } })

    mode.enter(context)
    mode.click(tap(6.6, 46.45))
    mode.click(tap(6.61, 46.46))
    const box = created[0]!

    expect(box.properties).toEqual({ kind: 'shed' })
    const geometry = box.geometry as MultiPolygon

    expect(geometry.coordinates).toHaveLength(6)
    expectClosedOutwards(geometry)
    for (const position of geometry.coordinates[1]![0]!) expect(position[2]).toBeCloseTo(relief(position[0]!), 6)

    expect(meshTop(geometry)!.topMeters).toBeCloseTo(relief(6.61) + 50, 1)
  })
})

describe('shape modes, the preview and terrain changes', () => {
  it('keeps a preview while nothing changes, and builds it again while the terrain under it is loading', () => {
    const { context } = createContext()
    let loaded = false
    const sampler = new HeightSampler({ queryTerrainElevation: () => (loaded ? 700 : null) } as never)

    ;(context as { heights: HeightSampler }).heights = sampler
    const mode = new CircleMode({ heightMeters: 50 })

    mode.enter(context)
    mode.click(tap(6.6, 46.45))
    mode.hover(tap(6.61, 46.45))
    const draw = () => {
      sampler.startFrame()
      const content: OverlayContent = { features: [], lines: [], handles: [] }

      mode.overlay(content)

      return { feature: content.features[0]!.feature as DrawFeature<MultiPolygon>, pending: sampler.pending }
    }
    const first = draw()

    // The terrain is not loaded: the base stands at the tap's height, and the overlay asks to be drawn again.
    expect(first.pending).toBe(true)
    expect(meshAltitudeRange(first.feature.geometry).maximumMeters).toBe(50)
    loaded = true
    // Loaded: drawn again until every height is sampled (24 a frame), the base then on the terrain (but under the
    // hovered point, whose height is remembered from the pointer).
    let second = draw()

    expect(second.feature).not.toBe(first.feature)
    for (let frame = 0; frame < 5 && second.pending; frame++) second = draw()

    expect(second.pending).toBe(false)
    expect(meshAltitudeRange(second.feature.geometry).maximumMeters).toBe(750)
    // Settled: the camera moving redraws the overlay with the same preview, so its solid is not rebuilt.
    expect(draw().feature).toBe(second.feature)
    mode.heightMeters = 80
    expect(draw().feature).not.toBe(second.feature)
  })
})

describe('shape modes, prisms and walls from heightMeters', () => {
  it('makes prisms of polygons and walls of lines drawn with heightMeters, flat features without', () => {
    const { context, created } = createContext()
    const prisms = new PolygonMode({ heightMeters: 40 })

    prisms.enter(context)
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
      [6.62, 46.47],
    ] as const) {
      prisms.click(tap(longitude, latitude))
    }

    prisms.finish()
    expect(created[0]!.properties).toEqual({})
    expect((created[0]!.geometry as MultiPolygon).coordinates).toHaveLength(2 + 3)
    expectClosedOutwards(created[0]!.geometry as MultiPolygon)
    const walls = new LineStringMode({ heightMeters: 3 })

    walls.enter(context)
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
      [6.62, 46.47],
    ] as const) {
      walls.click(tap(longitude, latitude))
    }

    walls.finish()
    expect((created[1]!.geometry as MultiPolygon).coordinates).toHaveLength(2)
    walls.heightMeters = undefined
    for (const [longitude, latitude] of [
      [6.6, 46.45],
      [6.62, 46.45],
    ] as const) {
      walls.click(tap(longitude, latitude))
    }

    walls.finish()
    expect(created[2]!.geometry.type).toBe('LineString')
  })
})
