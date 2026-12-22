import { greatCircleDistanceMeters } from '@earthkit/globe/geodesy'
import type { Earth } from '@earthkit/globe'
import { PerspectiveCamera } from 'three'
import { describe, expect, it } from 'vitest'

import { chooseSpacingDegrees, findGridCrossing, formatGraticuleAngle, regionSpacingDegrees, turnTowards } from '../src/graticuleGrid.js'
import { createGreatCircle, readGreatCircle } from '../src/greatCircle.js'
import { Arcs, Columns, FlowLines, Graticule, GridVectorField } from '../src/index.js'

const point = () => ({ longitudeDegrees: 0, latitudeDegrees: 0 })

describe('great circle', () => {
  it('goes from one end to the other, evenly', () => {
    const circle = createGreatCircle([2.35, 48.86], [-74.01, 40.71])
    const start = readGreatCircle(circle, 0, point())
    const middle = readGreatCircle(circle, 0.5, point())
    const end = readGreatCircle(circle, 1, point())

    expect(start.longitudeDegrees).toBeCloseTo(2.35, 9)
    expect(end.latitudeDegrees).toBeCloseTo(40.71, 9)
    // New York is reached far north of the straight line on a map.
    expect(middle.latitudeDegrees).toBeGreaterThan(50)
    const half = circle.angle * 0.5 * 6_371_008.8

    expect(greatCircleDistanceMeters([2.35, 48.86], [middle.longitudeDegrees, middle.latitudeDegrees])).toBeCloseTo(half, -2)
  })

  it('goes over a pole between opposite ends of the Earth', () => {
    const middle = readGreatCircle(createGreatCircle([10, 0], [-170, 0]), 0.5, point())

    expect(middle.latitudeDegrees).toBeCloseTo(90, 6)
  })
})

describe('GridVectorField', () => {
  const values = (columns: number, rows: number, read: (column: number, row: number) => number): Float32Array =>
    Float32Array.from({ length: columns * rows }, (_unused, index) => read(index % columns, Math.floor(index / columns)))

  it('reads between its points, from the north-west', () => {
    const field = new GridVectorField({
      columns: 3,
      rows: 3,
      bounds: [0, 0, 2, 2],
      east: values(3, 3, column => column),
      north: values(3, 3, (_column, row) => row),
    })
    const target = { east: 0, north: 0 }

    expect(field.sample(0.5, 1.75, target)).toBe(true)
    expect(target.east).toBeCloseTo(0.5)
    expect(target.north).toBeCloseTo(0.25)
    expect(field.sample(2, 0, target)).toBe(true)
    expect(target).toEqual({ east: 2, north: 2 })
    expect(field.sample(2.1, 1, target)).toBe(false)
    expect(field.sample(-0.1, 1, target)).toBe(false)
  })

  it('joins across the antimeridian when it spans the Earth', () => {
    const field = new GridVectorField({ columns: 4, rows: 2, east: values(4, 2, column => (column === 0 ? 10 : 20)), north: values(4, 2, () => 0) })
    const target = { east: 0, north: 0 }

    expect(field.sample(135, 0, target)).toBe(true)
    expect(target.east).toBeCloseTo(15)
    expect(field.sample(-225, 0, target)).toBe(true)
    expect(target.east).toBeCloseTo(15)
  })

  it('has no flow next to missing values', () => {
    const field = GridVectorField.fromImage(
      { width: 2, height: 2, data: new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]) },
      { eastRange: [-10, 10], northRange: [-5, 5], bounds: [0, 0, 1, 1] },
    )
    const target = { east: 0, north: 0 }

    expect(field.sample(0.2, 0.5, target)).toBe(false)
    expect(field.sample(1, 1, target)).toBe(true)
    expect(target).toEqual({ east: 10, north: -5 })
  })
})

describe('Arcs', () => {
  class TestArcs extends Arcs {
    readVertices(arc: Parameters<Arcs['vertices']>[0]) {
      return this.vertices(arc)
    }
  }

  it('rises in the middle by a share of the distance', () => {
    const arcs = new TestArcs({ heightRatio: 0.1, segments: 10 })
    const vertices = arcs.readVertices({ from: [0, 0, 50], to: [10, 0, 150] })

    expect(vertices).toHaveLength(11)
    expect(vertices[0]!.heightMeters).toBeCloseTo(50)
    expect(vertices[10]!.heightMeters).toBeCloseTo(150)
    expect(vertices[5]!.heightMeters).toBeCloseTo(100 + 111_195, -2)
  })

  it('keeps a setting passed as undefined', () => {
    const arcs = new Arcs({ color: undefined, segments: 8 })

    expect(arcs.settings.color).toBe('#4dabf7')
    expect(() => arcs.setSettings({ segments: 0 })).toThrow(/segments/)
  })
})

describe('FlowLines', () => {
  class TestFlowLines extends FlowLines {
    readVertices(line: Parameters<FlowLines['vertices']>[0]) {
      return this.vertices(line)
    }
  }

  it('cuts long sides and measures along the line', () => {
    const lines = new TestFlowLines({ maximumSegmentMeters: 50_000, heightOffsetMeters: 0 })
    const vertices = lines.readVertices({
      coordinates: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    })

    expect(vertices).toHaveLength(7)
    expect(vertices[6]!.value).toBeCloseTo(2 * 111_195, -2)
    expect(vertices.every((vertex, index) => index === 0 || vertex.value > vertices[index - 1]!.value)).toBe(true)
  })
})

describe('graticule', () => {
  it('draws fewer of its lines in regions far away, always lines of the same grid', () => {
    const second = 1 / 3600

    expect(regionSpacingDegrees(second, 18)).toBe(second)
    const far = regionSpacingDegrees(second, 8)

    expect(Math.log2(far / second) % 1).toBe(0)
    expect((far * 512 * 2 ** 8) / 360).toBeGreaterThanOrEqual(6)
    expect((far * 512 * 2 ** 8) / 360).toBeLessThan(12)
    expect(regionSpacingDegrees(30, 0)).toBe(30)
  })

  it('picks closer lines as the zoom grows', () => {
    expect(chooseSpacingDegrees(0, 110)).toBe(30)
    expect(chooseSpacingDegrees(2, 110)).toBe(30)
    expect(chooseSpacingDegrees(6, 110)).toBe(2)
    expect(chooseSpacingDegrees(12, 110)).toBeCloseTo(2 / 60)
    expect(chooseSpacingDegrees(24, 110)).toBeCloseTo(1 / 3600)
  })

  it('writes angles as maps do', () => {
    expect(formatGraticuleAngle(-4.5, 'longitude', 0.5)).toBe('4° 30′ W')
    expect(formatGraticuleAngle(30, 'latitude', 30)).toBe('30° N')
    expect(formatGraticuleAngle(0, 'latitude', 30)).toBe('0°')
    expect(formatGraticuleAngle(180, 'longitude', 30)).toBe('180°')
    expect(formatGraticuleAngle(48 + 5 / 3600, 'latitude', 5 / 3600)).toBe('48° 00′ 05″ N')
  })

  it('finds the line between two samples', () => {
    const crossing = findGridCrossing(9, 11, 5)

    expect(crossing?.degrees).toBe(10)
    expect(crossing?.share).toBeCloseTo(0.5)
    expect(findGridCrossing(11, 14, 5)).toBeNull()
    expect(findGridCrossing(179, -179, 5)).toBeNull()
  })
})

describe('the ground under a layer', () => {
  const terrain = {
    height: 250 as number | null,
    longitudes: [] as number[],
    sampleElevation: (longitude: number) => (terrain.longitudes.push(longitude), terrain.height),
  }
  const earth = { terrain } as unknown as Earth

  it('stays as last seen once it leaves the screen', () => {
    const columns = new Columns({ columns: [{ position: [190, 0], heightMeters: 10 }], heightReference: 'ground' })
    const flows = new FlowLines({
      lines: [
        {
          coordinates: [
            [190, 0],
            [190.001, 0],
          ],
        },
      ],
      heightReference: 'ground',
    })
    const under = columns as unknown as { earth: Earth; readGroundUnder(index: number, longitude: number, latitude: number): number }
    const along = flows as unknown as { earth: Earth; vertices(line: unknown): Array<{ heightMeters: number }> }

    under.earth = earth
    along.earth = earth
    terrain.height = null
    expect(under.readGroundUnder(0, 190, 0)).toBe(0)
    terrain.height = 250
    const [seen] = along.vertices(flows.flowLines[0])

    expect(under.readGroundUnder(0, 190, 0)).toBe(250)
    // Past 180° the terrain is asked for the longitude it knows.
    expect(terrain.longitudes.at(-1)).toBeCloseTo((-170 * Math.PI) / 180, 9)
    terrain.height = null
    expect(under.readGroundUnder(0, 190, 0)).toBe(250)
    expect(along.vertices(flows.flowLines[0])[0]).toEqual(seen)
  })
})

describe('the numbers of a graticule', () => {
  it('goes on across the antimeridian', () => {
    expect(formatGraticuleAngle(190, 'longitude', 10)).toBe('170° W')
    expect(formatGraticuleAngle(-190, 'longitude', 10)).toBe('170° E')
    expect(formatGraticuleAngle(-180, 'longitude', 10)).toBe('180°')
    expect(findGridCrossing(179, turnTowards(-179, 179), 10)?.degrees).toBe(180)
  })

  it('is worked out again when the canvas is resized', () => {
    const graticule = new Graticule() as unknown as { hasViewChanged(view: unknown): boolean }
    const camera = new PerspectiveCamera()
    const viewOf = (viewportWidthPixels: number) => ({ camera, earth: { camera: { viewportWidthPixels, viewportHeightPixels: 100 } } })

    expect(graticule.hasViewChanged(viewOf(200))).toBe(true)
    expect(graticule.hasViewChanged(viewOf(200))).toBe(false)
    expect(graticule.hasViewChanged(viewOf(300))).toBe(true)
    camera.fov = 20
    camera.updateProjectionMatrix()
    expect(graticule.hasViewChanged(viewOf(300))).toBe(true)
  })
})
