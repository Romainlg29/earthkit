import type { MultiPolygon, Polygon } from 'geojson'
import { Object3D, type LineSegments, type Mesh } from 'three'
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME } from '@earthkit/globe/rendering'
import { describe, expect, it, vi } from 'vitest'

import { meshAltitudeRange, meshTop, wallMesh } from '../src/mesh.js'
import { CircleMode, RectangleMode, SphereMode } from '../src/modes/ShapeModes.js'
import { HeightSampler, type OverlayContent } from '../src/render/LiveOverlay.js'
import { buildSolidGeometry, isSolidFeature, LocalFrame, refineTriangles, SolidFeatures } from '../src/render/SolidFeatures.js'
import { createCircle, createRectangle, createSphere, destination } from '../src/shapes.js'
import { DEFAULT_DRAW_STYLE } from '../src/style.js'
import type { DrawFeature } from '../src/types.js'
import { distanceMeters, CENTER, expectClosedOutwards, feature, createContext, tap } from './helpers/shapesHelpers.js'

describe('solids (4 of 7)', () => {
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

describe('solids (5 of 7)', () => {
  it('refines triangles without cracks: inner edges are shared by two triangles, outline edges stay on the outline', () => {
    const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
    const corners = (createRectangle(CENTER, 9000, 9000).geometry as Polygon).coordinates[0]!.slice(0, 4).map(
      ([longitude, latitude]) => [longitude!, latitude!, 0] as [number, number, number],
    )
    const local = corners.map(([longitude, latitude, height]) => frame.toLocal(longitude, latitude, height))
    const triangles = refineTriangles(corners, local, [0, 1, 2, 0, 2, 3], 2000, frame)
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

describe('solids (6 of 7)', () => {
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

describe('solids (7 of 7)', () => {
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

describe('shape modes (1 of 4)', () => {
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

describe('shape modes (2 of 4)', () => {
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

describe('shape modes (3 of 4)', () => {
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
