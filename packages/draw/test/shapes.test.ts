import type { MultiPolygon, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import {
  indexMesh,
  isClosedMesh,
  isMeshFeature,
  meshEdges,
  meshFaces,
  meshFromIndexed,
  meshSharpEdges,
  meshTop,
  prismMesh,
  setMeshTop,
  sphereMesh,
  wallMesh,
} from '../src/mesh.js'
import { buildSolidGeometry, isSolidFeature, LocalFrame } from '../src/render/SolidFeatures.js'
import { bearingDegrees, createCircle, createEllipse, createRectangle, createRegularPolygon, createSphere, destination } from '../src/shapes.js'
import type { DrawFeature } from '../src/types.js'
import { distanceMeters, CENTER, signedArea, expectClosedOutwards, square, feature, square2D } from './helpers/shapesHelpers.js'

describe('shape builders (1 of 3)', () => {
  it('moves along the ground by distance and bearing, and back', () => {
    const east = destination(CENTER, 10_000, 90)

    expect(distanceMeters(CENTER, east)).toBeCloseTo(10_000, 3)
    expect(bearingDegrees(CENTER, east)).toBeCloseTo(90, 0)
    expect(destination(CENTER, 5000, 0)[0]).toBeCloseTo(CENTER[0], 9)
  })
  it('builds flat circles whose vertices are the radius from the center, counter-clockwise and closed, with plain properties', () => {
    const circle = createCircle(CENTER, 2500, { steps: 32, properties: { name: 'tank' } })
    const ring = (circle.geometry as Polygon).coordinates[0]!

    expect(circle.geometry.type).toBe('Polygon')
    expect(ring).toHaveLength(33)
    expect(ring[0]).toEqual(ring[32])
    for (const position of ring) expect(distanceMeters(CENTER, position)).toBeCloseTo(2500, 3)

    expect(signedArea(ring)).toBeGreaterThan(0)
    expect(circle.properties).toEqual({ name: 'tank' })
  })
  it('builds rectangles, ellipses and regular polygons in metres, turned clockwise from north', () => {
    const rectangle = createRectangle(CENTER, 1000, 4000, { rotationDegrees: 90 })
    const corners = (rectangle.geometry as Polygon).coordinates[0]!

    // Turned a quarter: 4000 m east-west, 1000 m north-south.
    expect(distanceMeters(corners[0]!, corners[1]!)).toBeCloseTo(1000, 0)
    expect(distanceMeters(corners[1]!, corners[2]!)).toBeCloseTo(4000, 0)
    expect(Math.abs(corners[1]![1]! - corners[2]![1]!)).toBeLessThan(1e-3)
    expect(signedArea(corners)).toBeGreaterThan(0)
    const ellipse = createEllipse(CENTER, 3000, 1000, { steps: 4 })

    expect(distanceMeters(CENTER, (ellipse.geometry as Polygon).coordinates[0]![1]!)).toBeCloseTo(3000, 0) // the major axis points north
    const hexagon = createRegularPolygon(CENTER, 500, 6)

    expect((hexagon.geometry as Polygon).coordinates[0]).toHaveLength(7)
    expect(() => createRegularPolygon(CENTER, 500, 2)).toThrow(/3 or more/)
    expect(() => createCircle(CENTER, 0)).toThrow(/positive number of metres/)
  })
  it('writes a base height as the third coordinate of a flat polygon, from a number or the terrain under each vertex', () => {
    const floating = createRectangle(CENTER, 100, 100, { baseHeightMeters: 1200 })

    expect((floating.geometry as Polygon).coordinates[0]!.every(position => position[2] === 1200)).toBe(true)
    const relief = (longitude: number) => (longitude - CENTER[0]) * 10_000
    const draped = createRectangle(CENTER, 1000, 1000, { baseHeightMeters: relief })

    for (const position of (draped.geometry as Polygon).coordinates[0]!) expect(position[2]).toBeCloseTo(relief(position[0]!), 9)
  })
})

describe('shape builders (2 of 3)', () => {
  it('makes a box mesh with a height: six faces, closed, wound outwards, its top level above the highest base vertex', () => {
    const relief = (longitude: number) => 400 + (longitude - CENTER[0]) * 10_000
    const box = createRectangle(CENTER, 1000, 2000, {
      rotationDegrees: 30,
      baseHeightMeters: relief,
      heightMeters: 300,
      id: 'box',
      properties: { name: 'hall' },
    })

    expect(box).toMatchObject({ id: 'box', properties: { name: 'hall' }, geometry: { type: 'MultiPolygon' } })
    expect(box.properties).not.toHaveProperty('shape')
    expect(box.properties).not.toHaveProperty('extrusionHeightMeters')
    const geometry = box.geometry as MultiPolygon

    expect(geometry.coordinates).toHaveLength(6)
    expectClosedOutwards(geometry)
    const mesh = indexMesh(geometry)

    expect(mesh.vertices).toHaveLength(8)
    expect(meshEdges(mesh)).toHaveLength(12)
    // The top first, counter-clockwise from above; the bottom clockwise from above (facing down), on the terrain.
    const [top, bottom] = geometry.coordinates

    expect(signedArea(top![0]!)).toBeGreaterThan(0)
    expect(signedArea(bottom![0]!)).toBeLessThan(0)
    for (const position of bottom![0]!) expect(position[2]).toBeCloseTo(relief(position[0]!), 9)

    const highestBase = Math.max(...bottom![0]!.map(position => position[2]!))

    for (const position of top![0]!) expect(position[2]).toBeCloseTo(highestBase + 300, 9)

    expect(isMeshFeature(box)).toBe(true)
    expect(meshTop(geometry)).toEqual({ topMeters: highestBase + 300, belowMeters: highestBase })
    // Measured from its vertices: 1000 m by 2000 m.
    const corners = top![0]!

    expect(distanceMeters(corners[0]!, corners[1]!)).toBeCloseTo(1000, 0)
    expect(distanceMeters(corners[1]!, corners[2]!)).toBeCloseTo(2000, 0)
    // Without a base, the base is 0.
    expect(Math.min(...(createCircle(CENTER, 100, { heightMeters: 10 }).geometry as MultiPolygon).coordinates.flat(2).map(position => position[2]!))).toBe(0)
  })
})

describe('shape builders (3 of 3)', () => {
  it('makes a resting sphere mesh: closed, wound outwards, its vertices the radius from its center', () => {
    const sphere = createSphere(CENTER, 80, { id: 'ball', baseHeightMeters: 500, segments: 16, rings: 8 })

    expect(sphere).toMatchObject({ id: 'ball', geometry: { type: 'MultiPolygon' } })
    const geometry = sphere.geometry

    expect(geometry.coordinates).toHaveLength(16 * 8)
    expectClosedOutwards(geometry)
    const mesh = indexMesh(geometry)

    expect(mesh.vertices).toHaveLength(2 + 16 * 7)
    const frame = new LocalFrame(CENTER[0], CENTER[1], 580)

    for (const position of mesh.vertices) expect(Math.hypot(...frame.toLocal(position[0]!, position[1]!, position[2]!))).toBeCloseTo(80, 6)

    const altitudes = mesh.vertices.map(position => position[2]!)

    expect(Math.min(...altitudes)).toBeCloseTo(500, 6)
    expect(Math.max(...altitudes)).toBeCloseTo(660, 6)
    // Smooth all round: no level top face, no sharp edges.
    expect(meshTop(geometry)).toBeNull()
    expect(meshSharpEdges(mesh, 30)).toHaveLength(0)
    expect(() => sphereMesh(CENTER, 10, 0, { segments: 2 })).toThrow(/at least 3 segments/)
  })
})

describe('meshes (1 of 2)', () => {
  it('builds prisms facing outwards whatever the winding, with holes as inner walls', () => {
    for (const ring of [square, [...square].reverse()]) {
      const prism = prismMesh([ring], 100, 50)

      expect(prism.coordinates).toHaveLength(2 + 4)
      expectClosedOutwards(prism)
    }

    const hole: Position[] = [
      [0.004, 0.004],
      [0.006, 0.004],
      [0.006, 0.006],
      [0.004, 0.006],
    ]
    const ringed = prismMesh([square, hole], 0, 20)

    // The top and bottom each with their hole, four outer and four inner walls.
    expect(ringed.coordinates).toHaveLength(2 + 4 + 4)
    expect(ringed.coordinates[0]).toHaveLength(2)
    expectClosedOutwards(ringed)
    expect(() => prismMesh([square], 0, 0)).toThrow(/positive number of metres/)
  })
  it('builds walls along a line, their top following the base', () => {
    const wall = wallMesh(
      [
        [0, 0],
        [0.01, 0],
        [0.01, 0.01],
      ],
      position => 100 + position[0]! * 1000,
      5,
    )

    expect(wall.coordinates).toHaveLength(2)
    const mesh = indexMesh(wall)

    expect(mesh.vertices).toHaveLength(6)
    expect(isClosedMesh(mesh)).toBe(false)
    expect(wall.coordinates[0]![0]!.map(position => position[2])).toEqual([100, 110, 115, 105, 100])
    expect(meshTop(wall)).toBeNull()
  })
  it('shares vertices between faces by equal coordinates, and rebuilds the multipolygon from them', () => {
    const prism = prismMesh([square], 0, 10)
    const mesh = indexMesh(prism)

    expect(mesh.faces.map(face => face[0]!.length)).toEqual([4, 4, 4, 4, 4, 4])
    expect(meshFromIndexed(mesh)).toEqual(prism)
    expect(meshFaces(prism)[0]![0]).toHaveLength(4)
    // A box's twelve edges are sharp; a mesh with a face turned inside out is no longer consistently closed.
    expect(meshSharpEdges(mesh)).toHaveLength(12)
    const flipped = { ...mesh, faces: mesh.faces.map((face, index) => (index === 0 ? face.map(ring => [...ring].reverse()) : face)) }

    expect(isClosedMesh(flipped)).toBe(false)
  })
})

describe('meshes (2 of 2)', () => {
  it('moves the top face of a prism, never closer than the gap to the rest', () => {
    const prism = prismMesh([square], position => (position[0] === 0 ? 100 : 120), 30)

    expect(meshTop(prism)).toEqual({ topMeters: 150, belowMeters: 120 })
    const raised = setMeshTop(prism, 400)

    expect(meshTop(raised)!.topMeters).toBe(400)
    expect(raised.coordinates[1]![0]!.map(position => position[2])).toEqual(prism.coordinates[1]![0]!.map(position => position[2]))
    expect(meshTop(setMeshTop(prism, 0))!.topMeters).toBe(121)
    expectClosedOutwards(setMeshTop(prism, 0))
  })
})

describe('solids (1 of 7)', () => {
  it('tells 3D features from draped ones', () => {
    expect(isSolidFeature(feature(createCircle(CENTER, 100).geometry))).toBe(false)
    expect(isSolidFeature(feature(createCircle(CENTER, 100, { heightMeters: 20 }).geometry))).toBe(true)
    expect(isSolidFeature(feature(createRectangle(CENTER, 100, 100, { baseHeightMeters: 50 }).geometry))).toBe(true)
    expect(isSolidFeature({ ...createSphere(CENTER, 10), id: 's' } as DrawFeature)).toBe(true)
    expect(isSolidFeature(feature({ type: 'Point', coordinates: [6, 46, 300] }))).toBe(false)
    // A multipolygon without altitudes is draped, polygon by polygon.
    expect(isSolidFeature(feature({ type: 'MultiPolygon', coordinates: [[square2D()]] }))).toBe(false)
  })
  it('converts positions to the east-north-up frame, following the curve of the Earth', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const [east, north, up] = frame.toLocal(...destination(CENTER, 10_000, 90), 0)

    // destination() walks a sphere, the frame is WGS84: they differ by about 0.3%.
    expect(Math.abs(east - 10_000)).toBeLessThan(50)
    expect(Math.abs(north)).toBeLessThan(20)
    // 10 km away, the ground is about 8 m below the tangent plane.
    expect(up).toBeCloseTo(-7.85, 0)
    expect(frame.toLocal(CENTER[0], CENTER[1], 250)[2]).toBeCloseTo(250, 6)
  })
  it('converts back from the east-north-up frame to positions', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 300)
    const [longitude, latitude, height] = frame.toGeographic(...frame.toLocal(6.7, 46.5, 1234.5))

    expect(longitude).toBeCloseTo(6.7, 10)
    expect(latitude).toBeCloseTo(46.5, 10)
    expect(height).toBeCloseTo(1234.5, 5)
  })
})

describe('solids (2 of 7)', () => {
  it('builds a box mesh into a closed solid: two triangles per face, every one facing outwards', () => {
    const box = createRectangle(CENTER, 1000, 1000, { baseHeightMeters: 0, heightMeters: 200 }).geometry
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const { faces, line, closed } = buildSolidGeometry(feature(box), frame)

    expect(line).toBeNull()
    expect(closed).toBe(true)
    const positions = faces!.getAttribute('position')

    expect(positions.count).toBe(6 * 2 * 3)
    for (let index = 0; index < positions.count; index += 3) {
      const [firstVertex, secondVertex, thirdVertex] = [0, 1, 2].map(corner => [
        positions.getX(index + corner),
        positions.getY(index + corner),
        positions.getZ(index + corner),
      ])
      const firstEdge = [secondVertex![0]! - firstVertex![0]!, secondVertex![1]! - firstVertex![1]!, secondVertex![2]! - firstVertex![2]!]
      const secondEdge = [thirdVertex![0]! - firstVertex![0]!, thirdVertex![1]! - firstVertex![1]!, thirdVertex![2]! - firstVertex![2]!]
      const normal = [
        firstEdge[1]! * secondEdge[2]! - firstEdge[2]! * secondEdge[1]!,
        firstEdge[2]! * secondEdge[0]! - firstEdge[0]! * secondEdge[2]!,
        firstEdge[0]! * secondEdge[1]! - firstEdge[1]! * secondEdge[0]!,
      ]
      // From the middle of the box (100 m up) to the triangle's centroid.
      const outwards = [0, 1, 2].map(axis => (firstVertex![axis]! + secondVertex![axis]! + thirdVertex![axis]!) / 3 - (axis === 2 ? 100 : 0))

      expect(normal[0]! * outwards[0]! + normal[1]! * outwards[1]! + normal[2]! * outwards[2]!).toBeGreaterThan(0)
    }

    // Sharp edges keep flat normals: the top's point straight up.
    const normals = faces!.getAttribute('normal')
    let up = 0

    for (let index = 0; index < normals.count; index++) if (normals.getZ(index) > 0.999) up++

    expect(up).toBe(6)
    // An open mesh (a wall) is drawn from both sides.
    expect(buildSolidGeometry(feature(wallMesh([CENTER, destination(CENTER, 100, 90)], 0, 10)), frame).closed).toBe(false)
  })
  it('shades a sphere mesh smoothly: normals point away from its center', () => {
    const sphere = createSphere(CENTER, 100, { baseHeightMeters: 0 }).geometry
    const frame = new LocalFrame(CENTER[0], CENTER[1], 100)
    const { faces, closed } = buildSolidGeometry(feature(sphere), frame)

    expect(closed).toBe(true)
    const positions = faces!.getAttribute('position')
    const normals = faces!.getAttribute('normal')

    for (let index = 0; index < positions.count; index++) {
      const length = Math.hypot(positions.getX(index), positions.getY(index), positions.getZ(index))
      const alignment =
        (positions.getX(index) * normals.getX(index) + positions.getY(index) * normals.getY(index) + positions.getZ(index) * normals.getZ(index)) / length

      expect(alignment).toBeGreaterThan(0.99)
    }
  })
})

describe('solids (3 of 7)', () => {
  it('splits wide faces into small triangles, so they bend with the Earth instead of cutting under it', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const { faces } = buildSolidGeometry(feature(createRectangle(CENTER, 100_000, 100_000, { baseHeightMeters: 0, heightMeters: 500 }).geometry), frame)
    const positions = faces!.getAttribute('position')
    let longest = 0

    for (let index = 0; index < positions.count; index += 3) {
      for (let corner = 0; corner < 3; corner++) {
        const next = index + ((corner + 1) % 3)

        longest = Math.max(longest, Math.hypot(positions.getX(index + corner) - positions.getX(next), positions.getY(index + corner) - positions.getY(next)))
      }
    }

    // Triangles about 2 km wide sag a few centimetres; one triangle across 100 km would sag 200 m.
    expect(longest).toBeLessThan(4000)
    // Every vertex is between the ground and 500 m above it (on the walls), the ground falling away from the tangent
    // plane with the curve; those of the top and bottom faces exactly on them.
    let level = 0
    let lowest = Infinity
    let highest = -Infinity

    for (let index = 0; index < positions.count; index++) {
      const [east, north, up] = [positions.getX(index), positions.getY(index), positions.getZ(index)]
      const aboveGround = up + (east * east + north * north) / (2 * 6_378_137)

      lowest = Math.min(lowest, aboveGround)
      highest = Math.max(highest, aboveGround)
      if (Math.min(Math.abs(aboveGround), Math.abs(aboveGround - 500)) < 5) level++
    }

    expect(lowest).toBeGreaterThan(-5)
    expect(highest).toBeLessThan(505)
    expect(level / positions.count).toBeGreaterThan(0.5)
  })
})
