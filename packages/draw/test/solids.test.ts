import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME } from '@earthkit/globe/rendering'
import type { Polygon } from 'geojson'
import { Object3D, type LineSegments, type Mesh } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { wallMesh } from '../src/mesh.js'
import { buildSolidGeometry, isSolidFeature, LocalFrame, refineTriangles, SolidFeatures } from '../src/render/SolidFeatures.js'
import { createCircle, createRectangle, createSphere, destination } from '../src/shapes.js'
import { DEFAULT_DRAW_STYLE } from '../src/style.js'
import type { DrawFeature } from '../src/types.js'
import { feature, square2D } from './helpers/shapeFixtures.js'
import { CENTER } from './helpers/positionFixtures.js'

describe('solids, the east-north-up frame', () => {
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

describe('solids, closed solids and shading', () => {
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

describe('solids, splitting wide faces', () => {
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

describe('solids, watertight wide solids', () => {
  it('builds wide solids watertight with about as many triangles as their size needs, coarser for previews', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const cylinder = feature(createCircle(CENTER, 40_000, { baseHeightMeters: 0, heightMeters: 500 }).geometry)

    for (const coarseness of [1, 4]) {
      const { faces, edges, closed } = buildSolidGeometry(cylinder, frame, 0, { coarseness })

      expect(closed).toBe(true)
      const positions = faces!.getAttribute('position')
      // Every triangle edge (by its ends, to the millimetre) is used once each way: no cracks, no T-junctions.
      const key = (index: number) => [positions.getX(index), positions.getY(index), positions.getZ(index)].map(value => Math.round(value * 1000)).join(',')
      const directed = new Map<string, number>()

      for (let index = 0; index < positions.count; index += 3) {
        for (let corner = 0; corner < 3; corner++) {
          const edge = `${key(index + corner)}|${key(index + ((corner + 1) % 3))}`

          directed.set(edge, (directed.get(edge) ?? 0) + 1)
        }
      }

      for (const [edge, count] of directed) {
        expect(count).toBe(1)
        const [from, to] = edge.split('|')

        expect(directed.get(`${to}|${from}`)).toBe(1)
      }

      // Two caps of 5000 km² in triangles of about 2 km (8 km for a preview), and the walls.
      const triangles = positions.count / 3

      if (coarseness === 1) expect(triangles).toBeLessThan(7000)
      else expect(triangles).toBeLessThan(1000)

      // The outline: both rims of 64 edges (3.9 km long: in halves at 2 km), no seams down the wall.
      expect(edges!.getAttribute('position').count).toBe(2 * 2 * 64 * (coarseness === 1 ? 2 : 1))
    }
  })
})

describe('solids, refining without cracks', () => {
  it('refines triangles without cracks: inner edges are shared by two triangles, outline edges stay on the outline', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const corners = (createRectangle(CENTER, 9000, 9000).geometry as Polygon).coordinates[0]!.slice(0, 4).map(
      ([longitude, latitude]) => [longitude!, latitude!, 0] as [number, number, number],
    )
    const local = corners.map(([longitude, latitude, height]) => frame.toLocal(longitude, latitude, height))
    const triangles = refineTriangles({ positions: corners, local, indices: [0, 1, 2, 0, 2, 3] }, 2000, frame)
    const uses = new Map<string, number>()

    for (let index = 0; index < triangles.length; index += 3) {
      for (let corner = 0; corner < 3; corner++) {
        const [start, end] = [triangles[index + corner]!, triangles[index + ((corner + 1) % 3)]!]
        const edge = start < end ? `${start},${end}` : `${end},${start}`

        uses.set(edge, (uses.get(edge) ?? 0) + 1)
      }
    }

    for (const [edge, count] of uses) {
      expect(count).toBeLessThanOrEqual(2)
      if (count === 1) {
        for (const vertex of edge.split(',').map(Number)) expect(Math.max(Math.abs(local[vertex]![0]), Math.abs(local[vertex]![1]))).toBeCloseTo(4500, -2)
      }
    }

    expect(triangles.length / 3).toBeGreaterThan(16)
  })
})

describe('solids, anchors and shared materials', () => {
  it('stands each solid on an anchor at its lowest altitude, shares materials, and rebuilds only changed features', () => {
    const anchors: Array<{ heightMeters: number }> = []
    const releaseTranslucentPass = vi.fn()
    let translucentPassBuilt = false
    const earth = {
      view: { morph: 0, flatMapLuminance: 1 },
      atmosphere: {},
      requestFrame: vi.fn(),
      renderPasses: {
        retainTranslucentPass: () => releaseTranslucentPass,
        isBuilt: (name: string) => translucentPassBuilt && name === TRANSLUCENT_RENDER_PASS_NAME,
      },
      createAnchor: ([longitudeDegrees, latitudeDegrees, heightMeters]: [number, number, number]) => {
        const position = { longitudeDegrees, latitudeDegrees, heightMeters }

        anchors.push(position)

        return Object.assign(new Object3D(), {
          geographicPosition: { ...position },
          dispose() {
            ;(this as unknown as Object3D).removeFromParent()
          },
        })
      },
    }
    const solids = new SolidFeatures(earth as never)
    const box = { ...createRectangle(CENTER, 100, 100, { baseHeightMeters: 420, heightMeters: 30 }), id: 'box' } as DrawFeature
    const ball = { ...createSphere(destination(CENTER, 500, 90), 40, { baseHeightMeters: 380 }), id: 'ball' } as DrawFeature

    solids.setFeatures([
      { feature: box, style: DEFAULT_DRAW_STYLE },
      { feature: ball, style: DEFAULT_DRAW_STYLE },
    ])
    expect(solids.size).toBe(2)
    expect(anchors.map(anchor => Math.round(anchor.heightMeters))).toEqual([420, 380])
    // Mesh and edges on each anchor, one shared pair of materials (both closed).
    const [boxAnchor, ballAnchor] = solids.object.children as Object3D[]

    expect(boxAnchor!.children).toHaveLength(2)
    expect((boxAnchor!.children[0] as Mesh).material).toBe((ballAnchor!.children[0] as Mesh).material)
    // With an atmosphere, see-through faces move to the translucent layer once a pipeline runs its pass; edges stay.
    solids.update()
    expect(boxAnchor!.children[0]!.layers.mask).toBe(1)
    translucentPassBuilt = true
    solids.update()
    expect(boxAnchor!.children[0]!.layers.mask).toBe(1 << TRANSLUCENT_LAYER)
    expect((boxAnchor!.children[1] as LineSegments).layers.mask).toBe(1)
    solids.setFeatures([
      { feature: box, style: DEFAULT_DRAW_STYLE },
      { feature: ball, style: DEFAULT_DRAW_STYLE },
    ])
    expect(anchors).toHaveLength(2)
    solids.setPreviews([{ feature: { ...box }, style: DEFAULT_DRAW_STYLE }])
    expect(solids.object.children).toHaveLength(3)
    solids.setPreviews([])
    solids.setFeatures([{ feature: ball, style: DEFAULT_DRAW_STYLE }])
    expect(solids.object.children).toHaveLength(1)
    expect(solids.object.children[0]!.children[0]!.layers.mask).toBe(1 << TRANSLUCENT_LAYER) // built on the layer
    solids.dispose()
    expect(solids.object.children).toHaveLength(0)
    expect(releaseTranslucentPass).toHaveBeenCalledTimes(1)
  })
})

describe('solids, walls and lines following the ground', () => {
  it('splits long edges so walls follow the ground, and draws lines at an altitude as lines', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const wall = buildSolidGeometry(feature(wallMesh([CENTER, destination(CENTER, 10_000, 90)], 0, 50)), frame)
    // 10 km (10.03 km across in the frame: the destination is on a sphere) split into pieces no longer than 2 km across:
    // its foot in 6 pieces, on the ground.
    const positions = wall.faces!.getAttribute('position')
    const foot = new Set<number>()

    for (let index = 0; index < positions.count; index++) {
      const [east, north, up] = [positions.getX(index), positions.getY(index), positions.getZ(index)]
      const aboveGround = up + (east * east + north * north) / (2 * 6_378_137)

      if (Math.abs(aboveGround) < 0.5) foot.add(Math.round(east) + 0)
    }

    expect(foot.size).toBe(7)
    const steps = [...foot].sort((left, right) => left - right)

    for (let index = 1; index < steps.length; index++) expect(steps[index]! - steps[index - 1]!).toBeLessThanOrEqual(2001)

    // Its outline: the quad's four edges, the long ones split at the same points.
    expect(wall.edges!.getAttribute('position').count).toBe(2 * (6 + 6 + 1 + 1))
    const line = buildSolidGeometry(
      feature({
        type: 'LineString',
        coordinates: [
          [6.6, 46.45, 900],
          [6.61, 46.45, 900],
        ],
      }),
      frame,
    )

    expect(line.faces).toBeNull()
    expect(line.line!.getAttribute('position').getZ(0)).toBeCloseTo(900, 3)
    // A polygon at an altitude: one flat face, seen from both sides.
    const slab = buildSolidGeometry(feature(createRectangle(CENTER, 100, 100, { baseHeightMeters: 300 }).geometry), frame)

    expect(slab.closed).toBe(false)
    expect(slab.faces!.getAttribute('position').getZ(0)).toBeCloseTo(300, 1)
  })
})
