import type { Position } from 'geojson'

import {
  distanceMeters,
  everyPositionHasAltitude,
  hasAltitude,
  lowestAltitude,
  mapGeometryPositions,
  pointInPolygon,
  unwrapLongitudeNear,
} from './geometry/positions.js'
import type { LocalFrame } from './localFrame.js'
import { bearingDegrees, destination } from './shapes.js'
import type { DrawFeature, DrawGeometry, GroundHeight, LongitudeLatitude } from './types.js'

/**
 * Where a vertex sits in a feature's coordinates: the ring of a polygon (0 for the exterior, 1… for holes) and the index
 * in it. Line strings and points use ring 0.
 */
export interface VertexPath {
  ring: number
  index: number
}

/** A vertex of a feature, without the closing position of polygon rings. */
export interface FeatureVertex {
  path: VertexPath
  position: Position
}

/** The middle of an edge: dragging or tapping it inserts a vertex at `path`. */
export interface FeatureMidpoint {
  /** Where the new vertex goes (after the edge's first vertex). */
  path: VertexPath
  position: LongitudeLatitude
  /** The middle's altitude above the WGS84 ellipsoid, when both ends of the edge have one (where an inserted vertex goes). */
  heightMeters?: number
}

/** Fewest vertices of a line string, and of a polygon ring (without the closing position). */
const MINIMUM_LINE_VERTICES = 2
const MINIMUM_RING_VERTICES = 3

/**
 * The rings of a feature as open vertex lists: a polygon's rings without their closing position, a line, a point. None
 * for multipolygons (meshes): their vertices are shared between faces, which these helpers do not edit.
 */
const openRings = (feature: DrawFeature): Position[][] => {
  const geometry = feature.geometry

  if (geometry.type === 'Point') return [[geometry.coordinates]]

  if (geometry.type === 'LineString') return [geometry.coordinates]

  if (geometry.type === 'MultiPolygon') return []

  return geometry.coordinates.map(ring => (ring.length > 1 && samePosition(ring[0]!, ring.at(-1)!) ? ring.slice(0, -1) : ring))
}

const samePosition = (first: Position, second: Position): boolean => {
  return first[0] === second[0] && first[1] === second[1]
}

/** A feature with new open rings: closes polygon rings again. Keeps the id and properties. */
const withRings = (feature: DrawFeature, rings: Position[][]): DrawFeature => {
  const geometry = feature.geometry

  if (geometry.type === 'Point') return { ...feature, geometry: { type: 'Point', coordinates: rings[0]![0]! } }

  if (geometry.type === 'LineString') return { ...feature, geometry: { type: 'LineString', coordinates: rings[0]! } }

  if (geometry.type === 'MultiPolygon') return feature

  return { ...feature, geometry: { type: 'Polygon', coordinates: rings.map(ring => [...ring, [...ring[0]!]]) } }
}

/**
 * A position moved to `to`, keeping its altitude (third coordinate) when it has one. The longitude is unwrapped near the
 * original's, so a feature over the antimeridian keeps continuous longitudes (taps come wrapped to ±180°).
 */
const moved = (original: Position, to: LongitudeLatitude): Position => {
  const longitude = unwrapLongitudeNear(to[0], original[0]!)

  return original.length > 2 ? [longitude, to[1], original[2]!] : [longitude, to[1]]
}

/**
 * The vertices of a feature, in order, without the closing positions of polygon rings. None for multipolygons (meshes).
 *
 * @example
 * ```ts
 * import { createRectangle, featureVertices } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const vertices = featureVertices(plot)
 * ```
 */
export const featureVertices = (feature: DrawFeature): FeatureVertex[] => {
  const vertices: FeatureVertex[] = []

  openRings(feature).forEach((ring, ringIndex) => ring.forEach((position, index) => vertices.push({ path: { ring: ringIndex, index }, position })))

  return vertices
}

/**
 * The middles of a line string's or polygon's edges (none for points and multipolygons).
 *
 * @example
 * ```ts
 * import { createRectangle, featureMidpoints } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const midpoints = featureMidpoints(plot)
 * ```
 */
export const featureMidpoints = (feature: DrawFeature): FeatureMidpoint[] => {
  if (feature.geometry.type === 'Point' || feature.geometry.type === 'MultiPolygon') return []

  const closed = feature.geometry.type === 'Polygon'
  const midpoints: FeatureMidpoint[] = []

  openRings(feature).forEach((ring, ringIndex) => {
    const edges = closed ? ring.length : ring.length - 1

    for (let index = 0; index < edges; index++) {
      const from = ring[index]!
      const to = ring[(index + 1) % ring.length]!
      const toLongitude = unwrapLongitudeNear(to[0]!, from[0]!)
      const midpoint: FeatureMidpoint = { path: { ring: ringIndex, index: index + 1 }, position: [(from[0]! + toLongitude) / 2, (from[1]! + to[1]!) / 2] }

      if (from.length > 2 && to.length > 2 && Number.isFinite(from[2]) && Number.isFinite(to[2])) midpoint.heightMeters = (from[2]! + to[2]!) / 2

      midpoints.push(midpoint)
    }
  })

  return midpoints
}

/**
 * The feature with the vertex at `path` moved to `position` (its altitude kept). Multipolygons are returned unchanged.
 *
 * @example
 * ```ts
 * import { createRectangle, moveVertex } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const edited = moveVertex(plot, { ring: 0, index: 0 }, [6.1401, 46.2001])
 * ```
 */
export const moveVertex = (feature: DrawFeature, path: VertexPath, position: LongitudeLatitude): DrawFeature => {
  const rings = openRings(feature).map(ring => [...ring])
  const ring = rings[path.ring]
  const original = ring?.[path.index]

  if (ring === undefined || original === undefined) return feature

  ring[path.index] = moved(original, position)

  return withRings(feature, rings)
}

/**
 * The feature with the vertices at `paths` moved together by the step from `from` to `to` (each keeps its distance and
 * bearing from the pointer, and its altitude), as dragging an edge moves both its ends. Multipolygons are returned
 * unchanged (`moveMeshVertices` moves a mesh's).
 *
 * @example
 * ```ts
 * import { createRectangle, moveVertices } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const edited = moveVertices(plot, [{ ring: 0, index: 0 }, { ring: 0, index: 1 }], [6.14, 46.2], [6.141, 46.201])
 * ```
 */
export const moveVertices = (feature: DrawFeature, paths: readonly VertexPath[], from: LongitudeLatitude, to: LongitudeLatitude): DrawFeature => {
  const rings = openRings(feature).map(ring => [...ring])
  const distance = distanceMeters(from, to)

  if (distance === 0) return feature

  const bearing = bearingDegrees(from, to)
  let changed = false

  for (const path of paths) {
    const original = rings[path.ring]?.[path.index]

    if (original === undefined) continue

    rings[path.ring]![path.index] = moved(original, destination(original, distance, bearing))
    changed = true
  }

  return changed ? withRings(feature, rings) : feature
}

/** Where `offsetVertices` moves: the metric `frame`, and the terrain's height for positions without an altitude. */
export interface VertexOffsetting {
  frame: LocalFrame
  groundHeightMeters?: number | GroundHeight
}

/**
 * The feature with the vertices at `paths` moved by `offset`, metres east, north and up in `frame`, as the gizmo moves
 * a line's or polygon's picked vertices. A vertex at an altitude moves exactly in the frame; one on the terrain moves
 * across it. With an `up` other than 0, every position of the feature gets an altitude first, the terrain's height under
 * it (`groundHeightMeters`) where it had none, so raising one vertex of a draped polygon tilts it rather than lifting it
 * whole (with any altitude already, those without one stand at the lowest, as drawn). Multipolygons are returned unchanged (`moveMeshVertices` moves a mesh's).
 *
 * @example
 * ```ts
 * import { createRectangle, offsetVertices, LocalFrame } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const edited = offsetVertices(plot, [{ ring: 0, index: 0 }], [5, 0, 0], { frame: new LocalFrame(6.14, 46.2, 0) })
 * ```
 */
export const offsetVertices = (
  feature: DrawFeature,
  paths: readonly VertexPath[],
  offset: readonly [number, number, number],
  { frame, groundHeightMeters = 0 }: VertexOffsetting,
): DrawFeature => {
  if (!offset.every(value => Number.isFinite(value))) {
    throw new Error(`offsetVertices: the offset is ${offset.join(', ')}; give finite metres east, north and up.`)
  }

  const [east, north, up] = offset

  if (paths.length === 0 || (east === 0 && north === 0 && up === 0)) return feature

  const ground: GroundHeight = typeof groundHeightMeters === 'number' ? () => groundHeightMeters : groundHeightMeters
  let rings = openRings(feature).map(ring => [...ring])
  // Positions without an altitude stand at the lowest one when the feature has any (as drawn), else on the terrain.
  const lowest = lowestAltitude(feature.geometry)

  if (up !== 0) rings = rings.map(ring => ring.map(position => withAltitude(position, lowest, ground)))

  // Positions on the terrain move at the frame's own height (its origin's).
  const frameHeight = frame.toGeographic(0, 0, 0)[2]
  let changed = false

  for (const path of new Map(paths.map(path => [`${path.ring}/${path.index}`, path])).values()) {
    const original = rings[path.ring]?.[path.index]

    if (original === undefined) continue

    rings[path.ring]![path.index] = movedPosition(original, frame, offset, frameHeight)
    changed = true
  }

  return changed || up !== 0 ? withRings(feature, rings) : feature
}

/** The position, with the altitude it has or else the lowest of its feature (as drawn), or the terrain's height under it. */
const withAltitude = (position: Position, lowest: number | null, ground: GroundHeight): Position => {
  return hasAltitude(position) ? position : [position[0]!, position[1]!, lowest ?? ground(position[0]!, position[1]!)]
}

/** The position moved by `offset` in `frame`; one without an altitude moves at the frame's height and keeps none. */
const movedPosition = (original: Position, frame: LocalFrame, offset: readonly [number, number, number], frameHeight: number): Position => {
  const altitude = hasAltitude(original)
  const local = frame.toLocal(original[0]!, original[1]!, altitude ? original[2]! : frameHeight)
  const [longitude, latitude, height] = frame.toGeographic(local[0] + offset[0], local[1] + offset[1], local[2] + offset[2])
  const unwrapped = unwrapLongitudeNear(longitude, original[0]!)

  return altitude ? [unwrapped, latitude, height] : [unwrapped, latitude]
}

/**
 * The feature with a vertex inserted at `path` (pushing the others along). Its altitude is its neighbours' average.
 *
 * @example
 * ```ts
 * import { createRectangle, featureMidpoints, insertVertex } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const [midpoint] = featureMidpoints(plot)
 * const edited = midpoint === undefined ? plot : insertVertex(plot, midpoint.path, midpoint.position)
 * ```
 */
export const insertVertex = (feature: DrawFeature, path: VertexPath, position: LongitudeLatitude): DrawFeature => {
  if (feature.geometry.type === 'Point' || feature.geometry.type === 'MultiPolygon') return feature

  const rings = openRings(feature).map(ring => [...ring])
  const ring = rings[path.ring]

  if (ring === undefined || path.index < 0 || path.index > ring.length) return feature

  const before = ring[path.index - 1] ?? ring.at(-1)!
  const after = ring[path.index] ?? ring[0]!
  const longitude = unwrapLongitudeNear(position[0], before[0]!)
  const vertex: Position = before.length > 2 && after.length > 2 ? [longitude, position[1], (before[2]! + after[2]!) / 2] : [longitude, position[1]]

  ring.splice(path.index, 0, vertex)

  return withRings(feature, rings)
}

/**
 * The feature without the vertex at `path`, or null when that would leave too few (a line needs 2 vertices, a polygon
 * ring 3; points cannot lose theirs).
 *
 * @example
 * ```ts
 * import { createRectangle, removeVertex } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const edited = removeVertex(plot, { ring: 0, index: 0 }) // null when too few vertices would remain
 * ```
 */
export const removeVertex = (feature: DrawFeature, path: VertexPath): DrawFeature | null => {
  if (feature.geometry.type === 'Point' || feature.geometry.type === 'MultiPolygon') return null

  const rings = openRings(feature).map(ring => [...ring])
  const ring = rings[path.ring]

  if (ring?.[path.index] === undefined) return null

  if (ring.length <= (feature.geometry.type === 'Polygon' ? MINIMUM_RING_VERTICES : MINIMUM_LINE_VERTICES)) return null

  ring.splice(path.index, 1)

  return withRings(feature, rings)
}

/**
 * The feature moved as a whole from `from` to `to`: every position keeps its distance and bearing from the pointer, so
 * shapes keep their size in metres wherever they go. Altitudes are kept.
 *
 * @example
 * ```ts
 * import { createRectangle, translateFeature } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const moved = translateFeature(plot, [6.14, 46.2], [6.141, 46.2])
 * ```
 */
export const translateFeature = (feature: DrawFeature, from: LongitudeLatitude, to: LongitudeLatitude): DrawFeature => {
  return {
    ...feature,
    geometry: mapGeometryPositions(feature.geometry, position =>
      moved(position, destination(to, distanceMeters(from, position), bearingDegrees(from, position))),
    ),
  }
}

/** How a mode measures a tap against features: screen positions of geographic ones, and the tap. */
export interface HitTestInput {
  /** The tap on the ground. */
  ground: LongitudeLatitude
  /** The tap in screen pixels. */
  screen: { x: number; y: number }
  /** How far from a point or line a tap still hits it, in pixels. */
  tolerancePixels: number
  /**
   * Screen pixels of a position `aboveMeters` over its altitude (its third coordinate) or, without one, over the
   * terrain; null when it is hidden.
   */
  project(position: Position, aboveMeters?: number): { x: number; y: number } | null
}

/** A face's ring on the screen, one pair of arrays reused by every test (a hit test allocates nothing). */
const ringX: number[] = []
const ringY: number[] = []

/** Whether a screen point lies inside the screen polygon in `ringX` and `ringY` (even-odd). */
const insideScreenRing = (x: number, y: number, count: number): boolean => {
  let inside = false

  for (let index = 0, previous = count - 1; index < count; previous = index++) {
    const ax = ringX[index]!
    const ay = ringY[index]!
    const bx = ringX[previous]!
    const by = ringY[previous]!

    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
  }

  return inside
}

/**
 * Whether a tap is inside a face (its rings drawn at their altitudes, or on the terrain where they have none): inside
 * its exterior and outside its holes. False when part of it is hidden.
 */
const insideFace = (rings: readonly Position[][], input: HitTestInput): boolean => {
  for (let ringIndex = 0; ringIndex < rings.length; ringIndex++) {
    const ring = rings[ringIndex]!

    for (let index = 0; index < ring.length; index++) {
      const point = input.project(ring[index]!)

      if (point === null) return false

      ringX[index] = point.x
      ringY[index] = point.y
    }

    const inside = insideScreenRing(input.screen.x, input.screen.y, ring.length)

    if (ringIndex === 0 ? !inside : inside) return false
  }

  return rings.length > 0
}

/** A longitude-latitude box, in degrees: west, south, east, north. */
export type GroundBox = readonly [number, number, number, number]

/** Each feature version's `groundBox` (features are replaced, never changed in place). */
const groundBoxes = new WeakMap<DrawFeature, GroundBox | null>()

/**
 * The box around a draped feature's positions, or null for a feature with altitudes (it stands where its altitudes put
 * it, so the ground under a tap says nothing). Computed once per feature version.
 *
 * @internal
 */
export const groundBox = (feature: DrawFeature): GroundBox | null => {
  const cached = groundBoxes.get(feature)

  if (cached !== undefined) return cached

  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  let box: GroundBox | null = null
  const visit = (position: Position): boolean => {
    if (hasAltitude(position)) return false

    west = Math.min(west, position[0]!)
    east = Math.max(east, position[0]!)
    south = Math.min(south, position[1]!)
    north = Math.max(north, position[1]!)

    return true
  }
  const geometry = feature.geometry
  const lines =
    geometry.type === 'Point'
      ? [[geometry.coordinates]]
      : geometry.type === 'LineString'
        ? [geometry.coordinates]
        : geometry.type === 'Polygon'
          ? geometry.coordinates
          : geometry.coordinates.flat()

  if (lines.every(line => line.every(position => visit(position)))) box = [west, south, east, north]

  groundBoxes.set(feature, box)

  return box
}

/**
 * Whether ground within `reachLongitudeDegrees` and `reachLatitudeDegrees` of `ground` meets a box, across the antimeridian too.
 *
 * @internal
 */
export const groundBoxWithinReach = (box: GroundBox, ground: LongitudeLatitude, reachLongitudeDegrees: number, reachLatitudeDegrees: number): boolean => {
  const [longitude, latitude] = ground

  if (latitude < box[1] - reachLatitudeDegrees || latitude > box[3] + reachLatitudeDegrees) return false

  for (const shifted of [longitude, longitude + 360, longitude - 360]) {
    if (shifted >= box[0] - reachLongitudeDegrees && shifted <= box[2] + reachLongitudeDegrees) return true
  }

  return false
}

/**
 * Whether a tap hits a feature where it is drawn: within the tolerance of a point or a line (in pixels), inside a
 * draped polygon's outline on the ground, inside a face of a mesh or of a polygon at an altitude (on the screen, at the
 * altitudes of its vertices), or within the tolerance of their edges. Returns the distance in pixels (0 inside), or null.
 *
 * @example
 * ```ts
 * import { createRectangle, hitFeature } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const hit = hitFeature(plot, {
 *   ground: [6.14, 46.2],
 *   screen: { x: 100, y: 100 },
 *   tolerancePixels: 10,
 *   project: position => ({ x: position[0]! * 1000, y: position[1]! * 1000 }),
 * })
 * ```
 *
 * @hot
 */
export const hitFeature = (feature: DrawFeature, input: HitTestInput): number | null => {
  const geometry = feature.geometry

  if (geometry.type === 'Point') return hitPoint(geometry.coordinates, input)

  // With any altitude, the feature stands where it is drawn: positions without one at its lowest (see `isSolidFeature`).
  const lowest = lowestAltitude(geometry)
  const placed = lowest === null || everyPositionHasAltitude(geometry) ? geometry : atLowestAltitude(geometry, lowest)

  if (insideFill(placed, lowest !== null, input)) return 0

  // Lines, and outlines tapped from just outside, where they are drawn.
  nearest[0] = Infinity
  closestOnOutlines(placed, input)

  return nearestWithinTolerance(input.tolerancePixels)
}

/** @hot */
const hitPoint = (position: Position, input: HitTestInput): number | null => {
  const screen = input.project(position)

  if (screen === null) return null

  const offsetX = screen.x - input.screen.x
  const offsetY = screen.y - input.screen.y

  nearest[0] = offsetX * offsetX + offsetY * offsetY

  return nearestWithinTolerance(input.tolerancePixels)
}

/**
 * The distance whose square is in `nearest[0]` when within `tolerancePixels`, else null. A miss takes no square root:
 * V8's mid tier (Maglev) calls out for `Math.sqrt`, `Math.min` and `Math.max` and boxes the result on the heap.
 *
 * @hot
 */
const nearestWithinTolerance = (tolerancePixels: number): number | null => {
  // A margin over the square, so the exact test below decides the last bit.
  if (!(nearest[0]! <= tolerancePixels * tolerancePixels * NEAREST_SQUARED_MARGIN)) return null

  const distance = Math.sqrt(nearest[0]!)

  return distance <= tolerancePixels ? distance : null
}

/** @hot */
const insideFill = (placed: DrawGeometry, elevated: boolean, input: HitTestInput): boolean => {
  if (placed.type === 'Polygon') return insideRings(placed.coordinates, elevated, input)

  if (placed.type === 'MultiPolygon') {
    for (let index = 0; index < placed.coordinates.length; index++) if (insideRings(placed.coordinates[index]!, elevated, input)) return true
  }

  return false
}

/** @hot */
const closestOnOutlines = (placed: DrawGeometry, input: HitTestInput): void => {
  if (placed.type === 'LineString') closestOnLine(placed.coordinates, input)
  else if (placed.type === 'Polygon') closestOnRings(placed.coordinates, input)
  else if (placed.type === 'MultiPolygon') for (let index = 0; index < placed.coordinates.length; index++) closestOnRings(placed.coordinates[index]!, input)
}

/** @hot */
const closestOnRings = (rings: readonly Position[][], input: HitTestInput): void => {
  for (let index = 0; index < rings.length; index++) closestOnLine(rings[index]!, input)
}

/** The geometry with the positions that have no altitude put at `lowest`. In a function of its own: a closure over a local in `hitFeature` would allocate a context on every call, hits or not. */
const atLowestAltitude = (geometry: DrawGeometry, lowest: number): DrawGeometry => {
  return mapGeometryPositions(geometry, position => (hasAltitude(position) ? position : [position[0]!, position[1]!, lowest]))
}

/**
 * A face in the air (a mesh's, a polygon's at an altitude): where it is drawn; otherwise the polygon on the ground.
 *
 * @hot
 */
const insideRings = (rings: readonly Position[][], elevated: boolean, input: HitTestInput): boolean => {
  return elevated ? insideFace(rings, input) : pointInPolygon(input.ground, rings)
}

/** The square of the closest screen distance found so far, in a typed array: a number returned from a function or kept in an object's field can be boxed on the heap. */
const nearest = new Float64Array(1)
/** Above 1 by far more than the rounding of a square, far below a visible pixel. */
const NEAREST_SQUARED_MARGIN = 1 + 1e-9
/** The segment being measured, from x, y to x, y in pixels: a typed array, whose numbers are never boxed. */
const segment = new Float64Array(4)

/**
 * Lowers `nearest[0]` to the squared distance from `point` to `segment`, if smaller. Written, not returned: a number
 * returned from a call the compiler does not inline is boxed on the heap, and this runs per segment on every pointer move.
 *
 * @hot
 */
const lowerNearestToSegment = (point: { x: number; y: number }): void => {
  const fromX = segment[0]!
  const fromY = segment[1]!
  const segmentX = segment[2]! - fromX
  const segmentY = segment[3]! - fromY
  const lengthSquared = segmentX * segmentX + segmentY * segmentY
  let along = lengthSquared === 0 ? 0 : ((point.x - fromX) * segmentX + (point.y - fromY) * segmentY) / lengthSquared

  // Clamped by comparisons, not `Math.min` and `Math.max` (see `nearestWithinTolerance`).
  if (along > 1) along = 1
  else if (along < 0) along = 0

  const offsetX = point.x - fromX - along * segmentX
  const offsetY = point.y - fromY - along * segmentY
  const distanceSquared = offsetX * offsetX + offsetY * offsetY

  if (distanceSquared < nearest[0]!) nearest[0] = distanceSquared
}

/**
 * Lowers `nearest[0]` to the squared screen distance from the tap to the line as drawn, if smaller.
 *
 * @hot
 */
const closestOnLine = (line: readonly Position[], input: HitTestInput): void => {
  const first = input.project(line[0]!)
  let previousVisible = first !== null

  if (first !== null) {
    segment[2] = first.x
    segment[3] = first.y
  }

  for (let index = 1; index < line.length; index++) {
    // `project` may return one object for every call: read it before the next.
    const current = input.project(line[index]!)

    segment[0] = segment[2]!
    segment[1] = segment[3]!
    if (current !== null) {
      segment[2] = current.x
      segment[3] = current.y
      if (previousVisible) lowerNearestToSegment(input.screen)
    }

    previousVisible = current !== null
  }
}
