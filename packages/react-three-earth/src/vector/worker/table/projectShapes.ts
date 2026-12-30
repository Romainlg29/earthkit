/**
 * Projects a table's positions once into geojson-vt's storage space, with its ring sizes and simplification weights, so
 * cutting a tile is a clip and a filter. Ported from geojson-vt (ISC, Mapbox): see THIRD_PARTY_NOTICES.md.
 */

import { offsetAt, type ShapeArrays } from '../../shapes/types.js'
import { boxRuns, LONG_RING_POSITIONS } from './runBoxes.js'
import { KEEP, simplifyRing } from './simplifyRing.js'

export const POINT = 1
export const POLYGON = 3

export const LINE = 2

/** The tile type of each table type code. */
const TILE_TYPES = [0, POINT, LINE, POLYGON, POINT, LINE, POLYGON] as const

type Coordinates = Int32Array | Float64Array

/** The space positions are stored in: the world is `worldScale` wide, from `-originShift × worldScale`. */
interface Storage {
  worldScale: number
  originShift: number
  /** Whether coordinates round to whole numbers, as geojson-vt's 32-bit storage does. */
  isRounded: boolean
  Values: Int32ArrayConstructor | Float64ArrayConstructor
  /** Simplification tolerance at the deepest zoom, in storage units. */
  tolerance: number
}

interface StorageOptions {
  extent: number
  buffer: number
  tolerance: number
  maximumZoom: number
  lineMetrics: boolean
}

/** geojson-vt's choice: 32-bit integers while the deepest zoom's units fit, else fractions of the world in 64-bit. */
const storageFor = ({ extent, buffer, tolerance, maximumZoom }: StorageOptions, widestLongitude: number): Storage => {
  const size = extent * 2 ** maximumZoom
  const isRounded = (extent + 2 * buffer) * 2 ** maximumZoom < 2 ** 32
  const worldScale = isRounded ? size : 1
  // Longitudes far past the antimeridian ('full' tables only) overflow 32 bits
  const fits = isRounded && (widestLongitude / 360) * size < 2 ** 31

  return { worldScale, originShift: isRounded ? 0.5 : 0, isRounded, Values: fits ? Int32Array : Float64Array, tolerance: (tolerance * worldScale) / size }
}

/** The projected shapes: everything a tile cut reads. */
export interface ProjectedShapes {
  storage: Storage
  /** x, y and simplification weight per position of the items. */
  coordinates: Coordinates
  /** Per item, its table position less its place in `coordinates`; null when every row is projected. */
  shifts: Uint32Array | null
  /** Per ring, sqrt-linear signed area (polygons) or length (lines), in storage units. */
  ringSizes: Coordinates
  /** Per ring, a line's length in full, which `ringSizes` cuts off; null without line metrics. */
  lineLengths: Float64Array | null
  /** For long rings, a box per run of positions (see `runBoxes`). */
  runs: Map<number, Coordinates>
  /** The rows with positions, ascending: the items of `boxes`. */
  rows: Uint32Array
  /** Minimum x, minimum y, maximum x, maximum y per item. */
  boxes: Coordinates
  /** The largest ring size per item: below a zoom's tolerance the whole feature is dropped. Points are never dropped. */
  largest: Coordinates
}

const projectY = (latitude: number): number => {
  const sine = Math.sin((latitude * Math.PI) / 180)
  const y = 0.5 - (0.25 * Math.log((1 + sine) / (1 - sine))) / Math.PI

  return Math.min(Math.max(y, 0), 1)
}

/** The tile type of a row. */
export const tileTypeOf = (table: ShapeArrays, row: number): number => TILE_TYPES[table.types[row]!]!

const ringStart = (table: ShapeArrays, part: number): number => offsetAt(table.partOffsets, part)

/** The first position of a row, or one past the last row's. */
export const positionStart = (table: ShapeArrays, row: number): number => offsetAt(table.ringOffsets, ringStart(table, offsetAt(table.featureOffsets, row)))

/** How many positions a row has. */
const positionsOf = (table: ShapeArrays, row: number): number => positionStart(table, row + 1) - positionStart(table, row)

class Projector {
  protected readonly table: ShapeArrays
  protected readonly shapes: ProjectedShapes
  protected readonly degrees: number
  /** The item being filled, and its table position less its place in the projected coordinates. */
  protected item = 0
  protected shift = 0

  constructor(table: ShapeArrays, shapes: ProjectedShapes) {
    this.table = table
    this.shapes = shapes
    this.degrees = table.precision === 'centimeter' ? 1e7 : 1
  }

  feature(item: number): void {
    const { table, shapes } = this
    const row = shapes.rows[item]!
    const type = tileTypeOf(table, row)
    const at = item * 4

    this.item = item
    this.shift = shapes.shifts?.[item] ?? 0
    shapes.boxes[at] = shapes.boxes[at + 1] = shapes.storage.Values === Int32Array ? 2147483647 : Infinity
    shapes.boxes[at + 2] = shapes.boxes[at + 3] = shapes.storage.Values === Int32Array ? -2147483648 : -Infinity

    if (type === POINT) shapes.largest[item] = KEEP

    for (let part = offsetAt(table.featureOffsets, row); part < offsetAt(table.featureOffsets, row + 1); part++) {
      const first = ringStart(table, part)

      for (let ring = first; ring < ringStart(table, part + 1); ring++) this.ring(ring, type, ring === first)
    }
  }

  protected ring(ring: number, type: number, isOuter: boolean): void {
    const start = offsetAt(this.table.ringOffsets, ring)
    const end = offsetAt(this.table.ringOffsets, ring + 1)

    if (start === end) return

    for (let position = start; position < end; position++) this.project(position)

    // A hole lies inside its outer ring
    if (type !== POLYGON || isOuter) for (let position = start; position < end; position++) this.widen((position - this.shift) * 3)

    if (type !== POINT) this.measure(ring, type, isOuter)
  }

  /** @hot */
  protected project(position: number): void {
    const { coordinates, storage } = this.shapes
    const longitude = this.table.coordinates[position * 2]! / this.degrees
    const latitude = this.table.coordinates[position * 2 + 1]! / this.degrees
    const x = (longitude / 360 + 0.5 - storage.originShift) * storage.worldScale
    const y = (projectY(latitude) - storage.originShift) * storage.worldScale

    const at = (position - this.shift) * 3

    coordinates[at] = storage.isRounded ? Math.floor(x + 0.5) : x
    coordinates[at + 1] = storage.isRounded ? Math.floor(y + 0.5) : y
  }

  /** @hot */
  protected widen(at: number): void {
    const { boxes, coordinates } = this.shapes
    const box = this.item * 4
    const x = coordinates[at]!
    const y = coordinates[at + 1]!

    if (x < boxes[box]!) boxes[box] = x

    if (y < boxes[box + 1]!) boxes[box + 1] = y

    if (x > boxes[box + 2]!) boxes[box + 2] = x

    if (y > boxes[box + 3]!) boxes[box + 3] = y
  }

  /** The ring's size, its winding made canonical (outer rings one way, holes the other) and its weights. */
  protected measure(ring: number, type: number, isOuter: boolean): void {
    const { coordinates, ringSizes, largest, storage } = this.shapes
    const start = offsetAt(this.table.ringOffsets, ring) - this.shift
    const end = offsetAt(this.table.ringOffsets, ring + 1) - this.shift
    let size = type === POLYGON ? ringArea(coordinates, start, end) : ringLength(coordinates, start, end)

    if (type === POLYGON && (isOuter ? size < 0 : size >= 0)) {
      reverseRing(coordinates, start, end)
      size = -size
    }

    if (type === LINE && this.shapes.lineLengths !== null) this.shapes.lineLengths[ring] = size

    ringSizes[ring] = type === POLYGON ? Math.sign(size) * Math.min(Math.sqrt(Math.abs(size)), KEEP) : Math.min(size, KEEP)
    largest[this.item] = Math.max(largest[this.item]!, Math.abs(ringSizes[ring]!))
    coordinates[start * 3 + 2] = KEEP
    simplifyRing(coordinates, start * 3, (end - 1) * 3, storage.tolerance * storage.tolerance)
    coordinates[(end - 1) * 3 + 2] = KEEP

    // A measured line adds up every segment's length, so it has none to pass over
    const isMeasured = type === LINE && this.shapes.lineLengths !== null

    if (end - start >= LONG_RING_POSITIONS && !isMeasured) this.shapes.runs.set(ring, boxRuns(coordinates, start, end, storage.Values))
  }
}

const ringArea = (coordinates: Coordinates, start: number, end: number): number => {
  const first = start * 3
  const last = (end - 1) * 3
  // The closing segment's share: nothing for a closed ring, and an open one far from the origin has the wrong sign without it
  let area = (coordinates[last]! * coordinates[first + 1]! - coordinates[first]! * coordinates[last + 1]!) / 2

  for (let at = (start + 1) * 3; at < end * 3; at += 3) area += (coordinates[at - 3]! * coordinates[at + 1]! - coordinates[at]! * coordinates[at - 2]!) / 2

  return area
}

const ringLength = (coordinates: Coordinates, start: number, end: number): number => {
  let length = 0

  for (let at = (start + 1) * 3; at < end * 3; at += 3) {
    const x = coordinates[at]! - coordinates[at - 3]!
    const y = coordinates[at + 1]! - coordinates[at - 2]!

    length += Math.sqrt(x * x + y * y)
  }

  return length
}

const reverseRing = (coordinates: Coordinates, start: number, end: number): void => {
  for (let left = start * 3, right = (end - 1) * 3; left < right; left += 3, right -= 3) {
    const x = coordinates[left]!
    const y = coordinates[left + 1]!

    coordinates[left] = coordinates[right]!
    coordinates[left + 1] = coordinates[right + 1]!
    coordinates[right] = x
    coordinates[right + 1] = y
  }
}

/** Projects the positions of these rows (ascending; null for every row) and boxes each feature. */
export const projectShapes = (table: ShapeArrays, drawn: Uint32Array | null, options: StorageOptions): ProjectedShapes => {
  const count = drawn === null ? table.types.length : drawn.length
  const found = new Uint32Array(count)
  let items = 0

  for (let i = 0; i < count; i++) {
    const row = drawn === null ? i : drawn[i]!

    if (positionsOf(table, row) > 0) found[items++] = row
  }

  const widest = table.bounds === null ? 0 : Math.max(Math.abs(table.bounds[0]), Math.abs(table.bounds[2]))
  const storage = storageFor(options, widest)
  const rows = found.slice(0, items)
  const shifts = drawn === null ? null : new Uint32Array(items)
  let positions = drawn === null ? table.coordinates.length / 2 : 0

  if (shifts !== null) {
    for (let item = 0; item < items; item++) {
      shifts[item] = positionStart(table, rows[item]!) - positions
      positions += positionsOf(table, rows[item]!)
    }
  }

  const ringCount = offsetAt(table.partOffsets, offsetAt(table.featureOffsets, table.types.length))
  const shapes: ProjectedShapes = {
    storage,
    coordinates: new storage.Values(positions * 3),
    shifts,
    ringSizes: new storage.Values(ringCount),
    lineLengths: options.lineMetrics ? new Float64Array(ringCount) : null,
    runs: new Map(),
    rows,
    boxes: new storage.Values(items * 4),
    largest: new storage.Values(items),
  }
  const projector = new Projector(table, shapes)

  for (let item = 0; item < items; item++) projector.feature(item)

  return shapes
}
