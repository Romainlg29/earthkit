import { ViewMorph, type Earth } from '@earthkit/globe'
import type { PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, type Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import {
  createTerrainHeightQuery,
  LineOfSight,
  Viewshed,
  boundsAround,
  computeContourLines,
  computeCutAndFill,
  computeLineOfSight,
  computeSunHours,
  computeViewshed,
  ElevationGrid,
  getSunPosition,
  VIEWSHED_HIDDEN,
  VIEWSHED_VISIBLE,
  type HeightQuery,
} from '../src/index.js'

const METERS_PER_DEGREE = 111_195
const CENTER = [0, 0] as const

/** Heights by metres east and north of the centre, on the equator. */
const ground =
  (height: (east: number, north: number) => number): HeightQuery =>
  (longitude, latitude) =>
    height(longitude * METERS_PER_DEGREE, latitude * METERS_PER_DEGREE)

const createGrid = (radiusMeters: number, size: number, heightAt: HeightQuery): ElevationGrid =>
  new ElevationGrid({ bounds: boundsAround(CENTER, radiusMeters), columns: size, rows: size }).sample(heightAt)

const at = (metersEast: number, metersNorth: number): [number, number] => [metersEast / METERS_PER_DEGREE, metersNorth / METERS_PER_DEGREE]

describe('ElevationGrid', () => {
  it('reads heights between its points, and none outside', () => {
    const grid = createGrid(
      1000,
      21,
      ground((east, north) => east * 0.1 + north * 0.2),
    )

    expect(grid.heightAt(...at(333, -222))).toBeCloseTo(33.3 - 44.4, 1)
    expect(grid.heightAt(...at(1100, 0))).toBeNull()
    expect(grid.cellMeters(10)).toBeCloseTo(100, 1)
    expect(grid.rowMeters(10)).toBeCloseTo(100, 1)
  })

  it('keeps a height that is no longer known', () => {
    const grid = createGrid(1000, 4, () => 5)

    expect(grid.sampleRows(() => null, 0, 4)).toBe(false)
    expect(grid.missingShare).toBe(0)
  })

  it('spans the antimeridian', () => {
    const grid = new ElevationGrid({ bounds: [179, -1, 181, 1], columns: 3, rows: 3 }).sample(longitude => longitude)

    expect(grid.heightAt(-179.5, 0)).toBeCloseTo(180.5)
  })
})

describe('computeLineOfSight', () => {
  const observer = { position: at(0, 0), heightAboveGroundMeters: 10 }

  it('sees over flat ground until the Earth curves away', () => {
    // From 10 m to 10 m the horizon is about 2 × 12 km off, with the air bending light.
    expect(computeLineOfSight(observer, { position: at(20_000, 0), heightAboveGroundMeters: 10 }, () => 0).visible).toBe(true)
    expect(computeLineOfSight(observer, { position: at(30_000, 0), heightAboveGroundMeters: 10 }, () => 0).visible).toBe(false)
  })

  it('finds the hill in the way', () => {
    const hill = ground(east => (Math.abs(east - 1000) < 100 ? 50 : 0))
    const { visible, obstruction, clearanceMeters } = computeLineOfSight(observer, { position: at(2000, 0), heightAboveGroundMeters: 10 }, hill, {
      sampleCount: 401,
    })

    expect(visible).toBe(false)
    expect(obstruction?.distanceMeters).toBeCloseTo(905, -1)
    expect(clearanceMeters).toBeCloseTo(-40, 0)
  })

  it('says when part of the ground is not known', () => {
    const gap = (longitude: number) => (longitude > 0.005 && longitude < 0.006 ? null : 0)

    expect(computeLineOfSight(observer, { position: [0.01, 0] }, gap)).toMatchObject({ complete: false, visible: true })
    expect(() => computeLineOfSight(observer, { position: [0.0055, 0] }, gap)).toThrow(/must be known/)
  })
})

describe('computeViewshed', () => {
  it('hides what lies behind a wall and shows the rest', () => {
    // A wall 20 m high, 500 m east of the observer.
    const grid = createGrid(
      1000,
      101,
      ground(east => (Math.abs(east - 500) < 15 ? 20 : 0)),
    )
    const { cells, visibleShare } = computeViewshed(grid, { observer: CENTER, observerHeightMeters: 2 })
    const cell = (east: number, north: number) => cells[Math.round(grid.rowOf(at(0, north)[1])) * 101 + Math.round(grid.columnOf(at(east, 0)[0]))]

    expect(cell(400, 0)).toBe(VIEWSHED_VISIBLE)
    expect(cell(-900, 300)).toBe(VIEWSHED_VISIBLE)
    expect(cell(700, 0)).toBe(VIEWSHED_HIDDEN)
    expect(cell(900, -600)).toBe(VIEWSHED_HIDDEN)
    expect(visibleShare).toBeGreaterThan(0.7)
    expect(visibleShare).toBeLessThan(0.8)
  })

  it('sees a tall target over the wall', () => {
    const grid = createGrid(
      1000,
      101,
      ground(east => (Math.abs(east - 500) < 15 ? 20 : 0)),
    )
    const { visibleShare } = computeViewshed(grid, { observer: CENTER, observerHeightMeters: 2, targetHeightMeters: 60 })

    expect(visibleShare).toBe(1)
  })

  it('stops at the radius', () => {
    const { visibleAreaSquareMeters } = computeViewshed(
      createGrid(1000, 101, () => 0),
      { observer: CENTER, observerHeightMeters: 50, radiusMeters: 500 },
    )

    expect(visibleAreaSquareMeters / (Math.PI * 500 ** 2)).toBeCloseTo(1, 1)
  })
})

describe('sunshine', () => {
  it('finds the sun where it stands', () => {
    // Solar noon in Greenwich at the June solstice: due south, 90 - 51.48 + 23.44 up.
    const noon = getSunPosition([0, 51.48], new Date('2026-06-21T12:02:00Z'))

    expect(noon.azimuthDegrees).toBeCloseTo(180, 0)
    expect(noon.elevationDegrees).toBeCloseTo(61.96, 1)
    expect(getSunPosition([0, 0], new Date('2026-03-20T06:10:00Z')).azimuthDegrees).toBeCloseTo(90, 0)
  })

  it('gives a plain all the daylight', () => {
    const { hours, daylightHours, meanHours } = computeSunHours(
      createGrid(1000, 11, () => 0),
      { date: new Date('2026-03-20T12:00:00Z') },
    )

    expect(daylightHours).toBeCloseTo(12, 0)
    expect(meanHours).toBeCloseTo(daylightHours)
    expect(hours.every(value => value === hours[0])).toBe(true)
  })

  it('shades the morning west of a wall and the evening east of it', () => {
    const grid = createGrid(
      1000,
      101,
      ground(east => (Math.abs(east) < 15 ? 200 : 0)),
    )
    const { hours, daylightHours } = computeSunHours(grid, { date: new Date('2026-03-20T12:00:00Z'), stepMinutes: 5 })
    const read = (east: number) => hours[50 * 101 + Math.round(grid.columnOf(at(east, 0)[0]))]!

    // 200 m high and 200 m away: hidden until the sun is 45° up, at nine.
    expect(read(-200)).toBeCloseTo(daylightHours - 3, 0)
    expect(read(200)).toBeCloseTo(daylightHours - 3, 0)
    expect(read(-900)).toBeGreaterThan(read(-200))
    expect(read(0)).toBeCloseTo(daylightHours)
  })
})

describe('computeCutAndFill', () => {
  const side = 1000 / METERS_PER_DEGREE
  const plot = [
    [
      [0, 0],
      [side, 0],
      [side, side],
      [0, side],
      [0, 0],
    ],
  ]

  it('balances a slope at its mean height', () => {
    const result = computeCutAndFill(
      plot,
      ground(east => east * 0.1),
    )

    expect(result.targetHeightMeters).toBeCloseTo(50, 0)
    expect(result.areaSquareMeters / 1e6).toBeCloseTo(1, 2)
    // A triangle of 500 m × 50 m / 2, over 1000 m.
    expect(result.cutCubicMeters / 12.5e6).toBeCloseTo(1, 2)
    expect(result.fillCubicMeters).toBeCloseTo(result.cutCubicMeters, 0)
  })

  it('fills to a height given, leaving out a hole and unknown ground', () => {
    const quarter = side / 4
    const hole = [
      [quarter, quarter],
      [quarter * 3, quarter],
      [quarter * 3, quarter * 3],
      [quarter, quarter * 3],
    ]
    const result = computeCutAndFill([plot[0]!, hole], longitude => (longitude < side / 2 ? 10 : null), { targetHeightMeters: 12 })

    expect(result.areaSquareMeters / 0.75e6).toBeCloseTo(1, 1)
    expect(result.missingShare).toBeCloseTo(0.5, 1)
    expect(result.fillCubicMeters / (0.375e6 * 2)).toBeCloseTo(1, 1)
    expect(result.cutCubicMeters).toBe(0)
  })
})

describe('computeContourLines', () => {
  it('joins the lines around a hill into rings', () => {
    const grid = createGrid(
      1000,
      81,
      ground((east, north) => 100 - Math.hypot(east, north) / 10),
    )
    const { features } = computeContourLines(grid, { intervalMeters: 20 })
    const rings = features.filter(({ properties }) => properties.heightMeters >= 20 && properties.heightMeters < 100)

    expect(rings.map(({ properties }) => properties.heightMeters)).toEqual([20, 40, 60, 80])
    for (const { geometry, properties } of rings) {
      expect(geometry.coordinates[0]).toEqual(geometry.coordinates.at(-1))
      const [longitude, latitude] = geometry.coordinates[3]!

      expect(Math.hypot(longitude!, latitude!) * METERS_PER_DEGREE).toBeCloseTo((100 - properties.heightMeters) * 10, -1)
    }

    expect(features.find(({ properties }) => properties.heightMeters === 0)?.properties.major).toBe(true)
  })

  it('leaves lines open at the edge, whole', () => {
    const grid = createGrid(
      1000,
      41,
      ground(east => east / 10),
    )
    const { features } = computeContourLines(grid, { intervalMeters: 50 })
    const middle = features.filter(({ properties }) => Math.abs(properties.heightMeters) < 100)

    expect(middle).toHaveLength(3)
    expect(middle[0]!.geometry.coordinates).toHaveLength(41)
  })

  it('stops the lines at unknown ground', () => {
    const grid = createGrid(
      1000,
      41,
      ground((east, north) => (Math.abs(north) < 60 ? NaN : east / 10)),
    )
    const { features } = computeContourLines(grid, { intervalMeters: 50 })
    const middle = features.filter(({ properties }) => properties.heightMeters === 50)

    expect(middle).toHaveLength(2)
    for (const { geometry } of middle) expect(geometry.coordinates.length).toBeLessThan(21)
  })

  it('crosses every side of the grid whose ends stand either side of a height, once', () => {
    const grid = createGrid(
      1000,
      21,
      ground((east, north) => 37 * Math.sin(east / 90) * Math.cos(north / 70)),
    )
    const { columns, rows, heights } = grid
    let sides = 0

    for (let index = 0; index < columns * rows; index++) {
      const isAbove = heights[index]! >= 10

      if (index % columns < columns - 1 && isAbove !== heights[index + 1]! >= 10) sides++

      if (index < columns * (rows - 1) && isAbove !== heights[index + columns]! >= 10) sides++
    }

    const lines = computeContourLines(grid, { intervalMeters: 10 }).features.filter(({ properties }) => properties.heightMeters === 10)
    // A closed line comes back to its first point
    const crossed = lines.flatMap(({ geometry }) => {
      const places = geometry.coordinates.map(String)

      return places[0] === places.at(-1) ? places.slice(1) : places
    })

    expect(crossed).toHaveLength(sides)
    expect(new Set(crossed).size).toBe(sides)
  })
})

describe('the antimeridian and the poles', () => {
  const flat: HeightQuery = () => 100

  it('asks the terrain for longitudes it knows', () => {
    const longitudes: number[] = []
    const terrain = { exaggeration: 2, sampleElevation: (longitude: number) => (longitudes.push((longitude * 180) / Math.PI), 50) }
    const heightAt = createTerrainHeightQuery({ terrain } as unknown as Earth)

    expect(heightAt(190, 0)).toBe(25)
    heightAt(-181, 0)
    expect(longitudes[0]).toBeCloseTo(-170, 9)
    expect(longitudes[1]).toBeCloseTo(179, 9)
  })

  it('measures a polygon across the antimeridian in one piece', () => {
    const across = computeCutAndFill(
      [
        [
          [179.99, 0],
          [-179.99, 0],
          [-179.99, 0.02],
          [179.99, 0.02],
        ],
      ],
      flat,
    )
    const beside = computeCutAndFill(
      [
        [
          [9.99, 0],
          [10.01, 0],
          [10.01, 0.02],
          [9.99, 0.02],
        ],
      ],
      flat,
    )

    expect(across.areaSquareMeters).toBeCloseTo(beside.areaSquareMeters, -1)
  })

  it('leaves nothing to analyse where the map has ended', () => {
    const [, south, , north] = boundsAround([0, 89], 5000)

    expect(north).toBe(south)
    const viewshed = new Viewshed({ observer: [0, 89] })

    expect(() => viewshed.setSettings({ observer: [10, -89] })).not.toThrow()
    expect(viewshed.getState().status).toBe('idle')
  })
})

/** A map whose terrain is one height everywhere, or not in view. */
const createHost = () => {
  const terrain = {
    exaggeration: 1,
    visibleTilesVersion: 1,
    terrainEdits: [] as readonly string[],
    height: null as number | null,
    sampleElevation: () => terrain.height,
  }
  const camera = new PerspectiveCamera()
  const earth = {
    terrain,
    view: new ViewMorph(),
    atmosphere: null,
    requestFrame: () => {},
    camera: { viewportWidthPixels: 1, viewportHeightPixels: 1, toScenePosition: (_position: unknown, target: Vector3) => target.set(0, 0, 0) },
  }
  const updates: Array<(frame: PluginFrame) => boolean> = []
  const context = {
    earth,
    addObject: () => {},
    registerDrapedLayer: () => ({ invalidate: () => {} }),
    onUpdate: (update: (frame: PluginFrame) => boolean) => updates.push(update),
    onDispose: () => {},
  } as unknown as PluginContext

  camera.position.z = 1000
  camera.updateMatrixWorld()

  return {
    terrain,
    camera,
    context,
    load: (height: number | null) => {
      terrain.height = height
      terrain.visibleTilesVersion++
    },
    run: () => {
      for (let frame = 0; frame < 40; frame++) updates[0]!({ earth, camera, deltaSeconds: 0.1 } as unknown as PluginFrame)
    },
  }
}

describe('plugins over loading terrain', () => {
  it('reads the heights again as finer terrain loads, not as coarser does', () => {
    const { terrain, context, camera, load, run } = createHost()
    const viewshed = new Viewshed({ observer: [0, 0], radiusMeters: 100, resolution: 8 })
    const heightNow = () => viewshed.getState().grid?.heightAt(0, 0) ?? null

    viewshed.install(context)
    run()
    expect(viewshed.getState().status).toBe('waiting')
    load(100)
    run()
    expect(viewshed.getState().status).toBe('ready')
    expect(heightNow()).toBe(100)
    // The camera stays where it was.
    load(120)
    run()
    expect(heightNow()).toBe(120)
    camera.position.z = 5000
    camera.updateMatrixWorld()
    load(90)
    run()
    expect(heightNow()).toBe(120)
    // Unless the ground itself was reshaped.
    terrain.terrainEdits = ['dug']
    load(80)
    run()
    expect(heightNow()).toBe(80)
  })

  it('answers with the settings of now when an end has left the screen', () => {
    const { context, load, run } = createHost()
    const sight = { observer: { position: [0, 0], heightAboveGroundMeters: 10 }, target: { position: [0.01, 0] } } as const
    const lineOfSight = new LineOfSight({ sights: [sight] })
    const startHeight = () => lineOfSight.getState().results[0]?.samples[0]?.lineHeightMeters

    lineOfSight.install(context)
    run()
    expect(startHeight()).toBeUndefined()
    load(100)
    run()
    expect(startHeight()).toBe(110)
    load(null)
    run()
    expect(startHeight()).toBe(110)
    expect(lineOfSight.getState().results[0]?.complete).toBe(true)
    lineOfSight.setSights([{ ...sight, observer: { position: [0, 0], heightAboveGroundMeters: 40 } }])
    run()
    expect(startHeight()).toBe(140)
  })
})

describe('contours through the points of the grid', () => {
  it('have no piece without a length', () => {
    const grid = createGrid(
      400,
      9,
      ground(east => Math.round(east / 100) * 10),
    )
    const { features } = computeContourLines(grid, { intervalMeters: 10 })

    expect(features.length).toBeGreaterThan(0)
    for (const { geometry } of features) {
      expect(geometry.coordinates.length).toBeGreaterThan(1)
      expect(new Set(geometry.coordinates.map(String)).size).toBeGreaterThanOrEqual(geometry.coordinates.length - 1)
    }
  })
})
