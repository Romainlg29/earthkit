import { BufferGeometry, Matrix4, Mesh, type Object3D } from 'three'

import type { HullShape } from './hull/hullModel.js'

/**
 * A hull's waterline seen from above: its half-width at evenly spaced stations from the stern's end to the stem, in the
 * hull's frame (forward of the hull's centre, metres). What the bow's spray is thrown from.
 */
export interface HullWaterline {
  /** The first station: the waterline's aft end, metres ahead of the hull's centre (negative: astern). */
  readonly sternForwardMeters: number
  /** The last station: the stem, where the bow meets the water, metres ahead of the hull's centre. */
  readonly stemForwardMeters: number
  /** The half-width at each station, metres, from the stern's end to the stem. At least two. */
  readonly halfWidthMeters: Float32Array
  /** The widest half-width, metres. */
  readonly maximumHalfWidthMeters: number
  /**
   * Where the bow's entrance starts, metres ahead of the hull's centre: the station nearest the stem as wide as
   * `BOAT_WATERLINE_SHOULDER_SHARE` of the widest, at most `BOAT_WATERLINE_MAXIMUM_ENTRANCE_SHARE` of the length aft of it.
   */
  readonly shoulderForwardMeters: number
}

/** The share of a hull's waterline over which its bow narrows to the stem unless its model says otherwise: a quarter. */
export const BOAT_BOW_ENTRANCE_SHARE = 0.25
/** How wide, as a share of the widest, a waterline is where its bow's entrance starts (the shoulder). */
export const BOAT_WATERLINE_SHOULDER_SHARE = 0.99
/** The longest a bow's entrance is taken to be, as a share of the waterline's length. */
export const BOAT_WATERLINE_MAXIMUM_ENTRANCE_SHARE = 0.4
/** Stations a measured waterline holds unless told otherwise. */
export const BOAT_WATERLINE_STATIONS = 64

/**
 * A waterline from its half-widths at evenly spaced stations, `sternForwardMeters` to `stemForwardMeters`.
 *
 * @example
 * import { createWaterline } from '@earthkit/boats/hull'
 *
 * // A box 10 m long and 4 m wide, at three stations.
 * const waterline = createWaterline(-5, 5, new Float32Array([2, 2, 2]))
 */
export const createWaterline = (sternForwardMeters: number, stemForwardMeters: number, halfWidthMeters: Float32Array): HullWaterline => {
  if (halfWidthMeters.length < 2) throw new Error(`createWaterline: pass at least two half-widths, got ${halfWidthMeters.length}.`)

  if (!(stemForwardMeters > sternForwardMeters)) {
    throw new Error(`createWaterline: the stem (${stemForwardMeters} m) must lie ahead of the stern's end (${sternForwardMeters} m).`)
  }

  let maximum = 0

  for (let index = 0; index < halfWidthMeters.length; index++) maximum = Math.max(maximum, halfWidthMeters[index]!)

  const last = halfWidthMeters.length - 1
  const spacing = (stemForwardMeters - sternForwardMeters) / last
  const longest = (stemForwardMeters - sternForwardMeters) * BOAT_WATERLINE_MAXIMUM_ENTRANCE_SHARE
  let shoulder = last - 1

  while (shoulder > 0 && halfWidthMeters[shoulder]! < maximum * BOAT_WATERLINE_SHOULDER_SHARE && (last - shoulder) * spacing < longest) shoulder--

  return {
    sternForwardMeters,
    stemForwardMeters,
    halfWidthMeters,
    maximumHalfWidthMeters: maximum,
    shoulderForwardMeters: sternForwardMeters + shoulder * spacing,
  }
}

/**
 * The waterline a hull's size gives without a model: its full beam aft, narrowing as a parabola to a point at the bow
 * over its front `BOAT_BOW_ENTRANCE_SHARE`, the length centred on the hull's centre.
 *
 * @example
 * import { waterlineFromShape } from '@earthkit/boats/hull'
 *
 * const waterline = waterlineFromShape({ lengthMeters: 12, beamMeters: 4 })
 */
export const waterlineFromShape = (shape: Pick<HullShape, 'lengthMeters' | 'beamMeters'>, stations = 33): HullWaterline => {
  const { lengthMeters, beamMeters } = shape
  const halfWidths = new Float32Array(stations)
  const entrance = lengthMeters * BOAT_BOW_ENTRANCE_SHARE

  for (let index = 0; index < stations; index++) {
    const forward = -lengthMeters / 2 + (index / (stations - 1)) * lengthMeters
    const into = Math.max(forward - (lengthMeters / 2 - entrance), 0) / entrance

    halfWidths[index] = (beamMeters / 2) * (1 - into * into)
  }

  return createWaterline(-lengthMeters / 2, lengthMeters / 2, halfWidths)
}

/**
 * A waterline's half-width `forwardMeters` ahead of the hull's centre, metres: 0 beyond its ends.
 *
 * @example
 * import { waterlineFromShape, waterlineHalfWidthAt } from '@earthkit/boats/hull'
 *
 * const waterline = waterlineFromShape({ lengthMeters: 12, beamMeters: 4 })
 * const halfWidthMeters = waterlineHalfWidthAt(waterline, 3)
 */
export const waterlineHalfWidthAt = (waterline: HullWaterline, forwardMeters: number): number => {
  const { sternForwardMeters, stemForwardMeters, halfWidthMeters } = waterline

  if (forwardMeters < sternForwardMeters || forwardMeters > stemForwardMeters) return 0

  const position = ((forwardMeters - sternForwardMeters) / (stemForwardMeters - sternForwardMeters)) * (halfWidthMeters.length - 1)
  const index = Math.min(Math.floor(position), halfWidthMeters.length - 2)
  const share = position - index

  return halfWidthMeters[index]! * (1 - share) + halfWidthMeters[index + 1]! * share
}

const scratchMatrix = new Matrix4()

/**
 * Measures the waterline of the meshes under `root` where the plane `heightMeters` above the frame's origin cuts them
 * (for a boat, `boat.hull` at its draft: x starboard, y forward, z up, the keel at 0), in `root`'s own frame (its own
 * transform left out, so a hull pitched or rolled measures the same). Hidden meshes are skipped. Null when no mesh
 * reaches the plane. It reads every vertex once: measure when the model changes, not every frame.
 *
 * @example
 * import { measureWaterline } from '@earthkit/boats/hull'
 * import { BoxGeometry, Group, Mesh } from 'three'
 *
 * const hull = new Group()
 * const box = new Mesh(new BoxGeometry(4, 12, 2))
 * box.position.z = 0.5
 * hull.add(box)
 * const waterline = measureWaterline(hull, 0.6)
 */
export const measureWaterline = (root: Object3D, heightMeters: number, stations = BOAT_WATERLINE_STATIONS): HullWaterline | null => {
  if (!Number.isInteger(stations) || stations < 2) throw new Error(`measureWaterline: stations must be a whole number of at least 2, got ${stations}.`)

  // Every crossing as segments in the plane (x0, y0, x1, y1), first only their extent along y.
  const segments: number[] = []

  for (const child of root.children) collectSegments(child, new Matrix4(), heightMeters, segments)

  if (segments.length === 0) return null

  let stern = Infinity
  let stem = -Infinity

  for (let index = 0; index < segments.length; index += 4) {
    stern = Math.min(stern, segments[index + 1]!, segments[index + 3]!)
    stem = Math.max(stem, segments[index + 1]!, segments[index + 3]!)
  }

  if (!(stem - stern > 1e-6)) return null

  const halfWidths = new Float32Array(stations)
  const grid: StationGrid = { stern, spacing: (stem - stern) / (stations - 1), halfWidths }

  for (let index = 0; index < segments.length; index += 4) widenStations(segments, index, grid)

  return createWaterline(stern, stem, halfWidths)
}

/** The stations a waterline is measured at: the stern's position, their spacing, and the half widths found so far. */
interface StationGrid {
  stern: number
  spacing: number
  halfWidths: Float32Array
}

/** Widens the stations the segment at `index` of `segments` (x0, y0, x1, y1) spans to its half width there. */
const widenStations = (segments: readonly number[], index: number, grid: StationGrid): void => {
  const { stern, spacing, halfWidths } = grid
  const last = halfWidths.length - 1
  const x0 = segments[index]!
  const y0 = segments[index + 1]!
  const x1 = segments[index + 2]!
  const y1 = segments[index + 3]!
  const from = Math.max(Math.ceil((Math.min(y0, y1) - stern) / spacing - 1e-6), 0)
  const to = Math.min(Math.floor((Math.max(y0, y1) - stern) / spacing + 1e-6), last)
  const across = y1 - y0

  for (let station = from; station <= to; station++) {
    // Where the segment crosses the station; a segment across the hull at a station (a flat bow) gives its wider end.
    const share = Math.abs(across) < 1e-9 ? 0 : Math.min(Math.max((stern + station * spacing - y0) / across, 0), 1)
    const halfWidth = Math.abs(across) < 1e-9 ? Math.max(Math.abs(x0), Math.abs(x1)) : Math.abs(x0 + (x1 - x0) * share)

    if (halfWidth > halfWidths[station]!) halfWidths[station] = halfWidth
  }
}

/** Adds the segments where `object`'s mesh and its children's cut the plane, `parent` taking them into the measured frame. */
const collectSegments = (object: Object3D, parent: Matrix4, heightMeters: number, segments: number[]): void => {
  if (!object.visible) return

  if (object.matrixAutoUpdate) object.updateMatrix()

  const matrix = new Matrix4().multiplyMatrices(parent, object.matrix)

  const geometry = object instanceof Mesh ? (object as Mesh).geometry : null

  if (geometry instanceof BufferGeometry) cutGeometry(geometry, matrix, heightMeters, segments)

  for (const child of object.children) collectSegments(child, matrix, heightMeters, segments)
}

/** Adds the segments where a geometry's triangles, placed by `matrix`, cut the plane z = `heightMeters`. */
const cutGeometry = (geometry: BufferGeometry, matrix: Matrix4, heightMeters: number, segments: number[]): void => {
  const position = geometry.getAttribute('position')

  if (position === undefined || position.itemSize < 3) return

  const vertices = position.count
  const placed = new Float32Array(vertices * 3)
  const elements = scratchMatrix.copy(matrix).elements

  // Each vertex placed once, then the triangles only compare heights.
  for (let vertex = 0; vertex < vertices; vertex++) {
    const x = position.getX(vertex)
    const y = position.getY(vertex)
    const z = position.getZ(vertex)

    placed[vertex * 3] = elements[0]! * x + elements[4]! * y + elements[8]! * z + elements[12]!
    placed[vertex * 3 + 1] = elements[1]! * x + elements[5]! * y + elements[9]! * z + elements[13]!
    placed[vertex * 3 + 2] = elements[2]! * x + elements[6]! * y + elements[10]! * z + elements[14]! - heightMeters
  }

  const index = geometry.getIndex()
  const corners = index === null ? vertices : index.count
  const start = Math.max(geometry.drawRange.start, 0)
  const end = Math.min(start + geometry.drawRange.count, corners)

  for (let corner = start; corner + 2 < end; corner += 3) {
    triangle.first = (index === null ? corner : index.getX(corner)) * 3
    triangle.second = (index === null ? corner + 1 : index.getX(corner + 1)) * 3
    triangle.third = (index === null ? corner + 2 : index.getX(corner + 2)) * 3
    cutTriangle(placed, triangle, segments)
  }
}

/** A triangle's corners, as offsets into the placed vertices; reused across triangles. */
interface TriangleOffsets {
  first: number
  second: number
  third: number
}

const triangle: TriangleOffsets = { first: 0, second: 0, third: 0 }

/** Adds the segment where a triangle (offsets into `placed`, heights relative to the plane) crosses z = 0, if it does. */
const cutTriangle = (placed: Float32Array, { first, second, third }: Readonly<TriangleOffsets>, segments: number[]): void => {
  const zFirst = placed[first + 2]!
  const zSecond = placed[second + 2]!
  const zThird = placed[third + 2]!
  const above = (zFirst > 0 ? 1 : 0) + (zSecond > 0 ? 1 : 0) + (zThird > 0 ? 1 : 0)

  if (above === 0 || above === 3) return

  // The lone corner on its side of the plane, and the two edges from it that cross.
  const lone = (zFirst > 0 ? 1 : 0) === (above === 1 ? 1 : 0) ? first : (zSecond > 0 ? 1 : 0) === (above === 1 ? 1 : 0) ? second : third
  const oneEnd = lone === first ? second : first
  const otherEnd = lone === third ? second : third

  pushCrossing(placed, lone, oneEnd, segments)
  pushCrossing(placed, lone, otherEnd, segments)
}

const pushCrossing = (placed: Float32Array, from: number, to: number, segments: number[]): void => {
  const zFrom = placed[from + 2]!
  const zTo = placed[to + 2]!
  const share = zFrom / (zFrom - zTo)

  segments.push(placed[from]! + (placed[to]! - placed[from]!) * share, placed[from + 1]! + (placed[to + 1]! - placed[from + 1]!) * share)
}
