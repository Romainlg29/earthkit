/** Cuts one tile from projected shapes: what geojson-vt's clip and tile steps give, straight from the whole data. */

import { offsetAt, type ShapeArrays } from '../../shapes/types.js'
import { Growable } from '../Growable.js'
import type { BoxTree } from './boxTree.js'
import { ringClip, Slices, type Band, type Span } from './clipRing.js'
import { isChordEnough, RUN_VALUES } from './runBoxes.js'
import { LINE, POINT, POLYGON, tileTypeOf, type ProjectedShapes } from './projectShapes.js'

/** A cut tile: flat coordinates, and where each ring and feature ends. */
export interface CutTile {
  z: number
  x: number
  y: number
  /** x, y per point, in tile units. */
  coordinates: Int16Array | Int32Array
  /** Per ring (a point is a ring of one), the end of its values in `coordinates`. */
  ringEnds: Uint32Array
  /** Per feature, its table row and the end of its rings. */
  rows: Uint32Array
  featureEnds: Uint32Array
  /** Per feature, `METRIC_VALUES` for its line's place along the whole line (zeros for other shapes); null without line metrics. */
  metrics: Float64Array | null
}

export interface CutSettings {
  extent: number
  buffer: number
  tolerance: number
  maximumZoom: number
  lineMetrics: boolean
}

/** A measured piece's `mapbox_clip_feature_len`, `_seg_len`, `_start` and `_end`. */
export const METRIC_VALUES = 4

const NO_VALUES = new Float64Array(0)

export class TileCutter {
  /** A mark per row that changed since the shapes were projected: left out, as hidden ones are. */
  superseded: Uint8Array | null = null
  protected readonly table: ShapeArrays
  protected readonly shapes: ProjectedShapes
  protected readonly tree: BoxTree
  protected readonly settings: CutSettings
  protected readonly hits: Uint32Array
  protected readonly horizontal = new Slices()
  protected readonly vertical = new Slices()
  protected readonly coordinates = new Growable(size => new Int32Array(size))
  protected readonly ringEnds = new Growable(size => new Uint32Array(size))
  protected readonly rows = new Growable(size => new Uint32Array(size))
  protected readonly featureEnds = new Growable(size => new Uint32Array(size))
  protected readonly metrics = new Growable(size => new Float64Array(size))
  /** The one span handed to the clip and the write, so a ring allocates nothing. */
  protected readonly span: Span = { values: NO_VALUES, start: 0, end: 0, shiftX: 0, runs: null, isMeasured: false, metricStart: 0, metricEnd: 0 }
  /** West, north, east, south of the tile being cut and its buffer, in the frame of the current world copy. */
  protected readonly window: [number, number, number, number] = [0, 0, 0, 0]
  /** The measured ring being cut: its full length and table row. */
  protected lineLength = 0
  protected lineRow = 0
  protected readonly bandX: Band
  protected readonly bandY: Band
  /** The tile being cut: its tolerance in storage units, and the factors into tile units. */
  protected tolerance = 0
  protected tiles = 1
  protected column = 0
  protected row = 0
  protected shiftX = 0

  constructor(table: ShapeArrays, shapes: ProjectedShapes, tree: BoxTree, settings: CutSettings) {
    this.table = table
    this.shapes = shapes
    this.tree = tree
    this.settings = settings
    this.hits = new Uint32Array(shapes.rows.length)
    this.bandX = { axis: 0, minimum: 0, maximum: 0, isRounded: shapes.storage.Values === Int32Array }
    this.bandY = { ...this.bandX, axis: 1 }
  }

  /** The tile's features in data order, the world's copies west and east around them. `skipped` marks rows to leave out. */
  cut(z: number, x: number, y: number, skipped: Uint8Array | null): CutTile {
    const { worldScale, originShift, tolerance } = this.shapes.storage
    const { extent, buffer, maximumZoom } = this.settings
    const tiles = 2 ** z
    const margin = (buffer * worldScale) / (tiles * extent)
    const left = (x / tiles - originShift) * worldScale
    const top = (y / tiles - originShift) * worldScale

    this.tiles = tiles
    this.column = x
    this.row = y
    this.tolerance = z === maximumZoom ? 0 : (tolerance * 2 ** maximumZoom) / tiles
    this.bandX.minimum = left - margin
    this.bandX.maximum = left + worldScale / tiles + margin
    this.bandY.minimum = top - margin
    this.bandY.maximum = top + worldScale / tiles + margin
    this.coordinates.length = 0
    this.ringEnds.length = 0
    this.rows.length = 0
    this.featureEnds.length = 0
    this.metrics.length = 0
    this.window[1] = this.bandY.minimum
    this.window[3] = this.bandY.maximum

    for (let copy = 1; copy >= -1; copy--) {
      this.shiftX = copy * worldScale

      this.window[0] = this.bandX.minimum - this.shiftX
      this.window[2] = this.bandX.maximum - this.shiftX

      const count = this.tree.search(this.window, this.hits)

      for (let i = 0; i < count; i++) this.add(this.hits[i]!, skipped)
    }

    // Each may still refer to a scratch buffer that `release` replaces
    this.span.values = NO_VALUES
    ringClip.release()
    this.horizontal.release()
    this.vertical.release()

    const Coordinates = extent + buffer <= 32767 ? Int16Array : Int32Array

    return {
      z,
      x,
      y,
      coordinates: new Coordinates(this.coordinates.array.subarray(0, this.coordinates.length)),
      ringEnds: this.ringEnds.array.slice(0, this.ringEnds.length),
      rows: this.rows.toArray(),
      featureEnds: this.featureEnds.toArray(),
      metrics: this.settings.lineMetrics ? this.metrics.array.slice(0, this.metrics.length) : null,
    }
  }

  protected add(item: number, skipped: Uint8Array | null): void {
    const row = this.shapes.rows[item]!

    if (this.shapes.largest[item]! < this.tolerance || skipped?.[row] === 1 || this.superseded?.[row] === 1) return

    const before = this.ringEnds.length
    const type = tileTypeOf(this.table, row)
    const isMeasured = type === LINE && this.settings.lineMetrics

    this.span.isMeasured = isMeasured
    this.lineRow = row

    if (type === POINT) this.points(item, row)
    else this.rings(item, row)

    // A measured line's pieces are each a feature already
    if (isMeasured || this.ringEnds.length === before) return

    // Metrics are kept per feature: these have none
    if (this.settings.lineMetrics) {
      this.metrics.push2(0, 0)
      this.metrics.push2(0, 0)
    }

    this.endFeature(row)
  }

  protected endFeature(row: number): void {
    this.rows.push1(row)
    this.featureEnds.push1(this.ringEnds.length)
  }

  protected points(item: number, row: number): void {
    const { table } = this
    const { coordinates } = this.shapes
    const shift = this.shapes.shifts?.[item] ?? 0
    const part = offsetAt(table.featureOffsets, row)
    const ring = offsetAt(table.partOffsets, part)
    const end = offsetAt(table.ringOffsets, ring + 1) - shift

    for (let position = offsetAt(table.ringOffsets, ring) - shift; position < end; position++) {
      const x = coordinates[position * 3]! + this.shiftX
      const y = coordinates[position * 3 + 1]!

      if (x >= this.bandX.minimum && x < this.bandX.maximum && y >= this.bandY.minimum && y < this.bandY.maximum) {
        this.write(x, y)
        this.ringEnds.push1(this.coordinates.length)
      }
    }
  }

  protected rings(item: number, row: number): void {
    const { table, span } = this
    const { boxes, ringSizes } = this.shapes
    const at = item * 4
    const shift = this.shapes.shifts?.[item] ?? 0
    const isPolygon = tileTypeOf(table, row) === POLYGON
    // Which sides the feature crosses: one that lies inside needs no clip
    const crossesX = boxes[at]! + this.shiftX < this.bandX.minimum || boxes[at + 2]! + this.shiftX >= this.bandX.maximum
    const crossesY = boxes[at + 1]! < this.bandY.minimum || boxes[at + 3]! >= this.bandY.maximum
    const first = offsetAt(table.partOffsets, offsetAt(table.featureOffsets, row))
    const last = offsetAt(table.partOffsets, offsetAt(table.featureOffsets, row + 1))

    for (let ring = first; ring < last; ring++) {
      const start = (offsetAt(table.ringOffsets, ring) - shift) * 3
      const end = (offsetAt(table.ringOffsets, ring + 1) - shift) * 3

      // Too small to see at this zoom, whatever the clip leaves of it
      if (start === end || Math.abs(ringSizes[ring]!) < this.tolerance) continue

      span.values = this.shapes.coordinates
      span.start = start
      span.end = end
      span.shiftX = this.shiftX
      span.runs = this.runsOf(ring, crossesX, crossesY)

      if (span.isMeasured) {
        this.lineLength = this.shapes.lineLengths![ring]!
        span.metricStart = 0
        span.metricEnd = this.lineLength
      }

      if (crossesX || crossesY) this.clipped(span, isPolygon, crossesX, crossesY)
      else this.emit(span, isPolygon)
    }
  }

  /** The window has no side where nothing is clipped: a hole outside its polygon comes whole from beyond it. */
  protected runsOf(ring: number, crossesX: boolean, crossesY: boolean): Span['runs'] {
    const boxes = this.shapes.runs.get(ring)

    if (boxes === undefined) return null

    const [minimumX, minimumY, maximumX, maximumY] = this.window

    return {
      boxes,
      tolerance: this.tolerance,
      window: [crossesX ? minimumX : -Infinity, crossesY ? minimumY : -Infinity, crossesX ? maximumX : Infinity, crossesY ? maximumY : Infinity],
    }
  }

  protected clipped(span: Span, isPolygon: boolean, crossesX: boolean, crossesY: boolean): void {
    const { horizontal, vertical } = this
    let pieces: Slices | null = null

    if (crossesX) {
      horizontal.reset()
      ringClip.run(span, this.bandX, isPolygon, horizontal)
      pieces = horizontal
    }

    if (crossesY) {
      vertical.reset()
      this.clipRows(span, pieces, isPolygon)
      pieces = vertical
    }

    for (let i = 0; i < pieces!.count; i++) this.emitPiece(pieces!, i, isPolygon)
  }

  /** The clip on the y band, of the span or of what the x band left of it. */
  protected clipRows(span: Span, pieces: Slices | null, isPolygon: boolean): void {
    if (pieces === null) {
      ringClip.run(span, this.bandY, isPolygon, this.vertical)

      return
    }

    for (let i = 0; i < pieces.count; i++) ringClip.run(pieces.read(i, this.span), this.bandY, isPolygon, this.vertical)
  }

  protected emitPiece(pieces: Slices, index: number, isPolygon: boolean): void {
    const before = this.coordinates.length
    const rings = this.ringEnds.length

    this.emit(pieces.read(index, this.span), isPolygon)

    // Clipping can leave a polygon as a line along the buffer's edge, which geojson-vt's zoom by zoom clip drops
    if (isPolygon && this.isFlatOnEdge(before)) {
      this.coordinates.length = before
      this.ringEnds.length = rings
    }
  }

  /**
   * Whether the points written since `from` all lie on one buffer edge: a ring with no area there is the clip's, while
   * a thin polygon elsewhere keeps its outline.
   */
  protected isFlatOnEdge(from: number): boolean {
    return from === this.coordinates.length || this.isOnEdge(from) || this.isOnEdge(from + 1)
  }

  /** Whether every other value from `first` is one buffer edge. */
  protected isOnEdge(first: number): boolean {
    const { array, length } = this.coordinates
    const { extent, buffer } = this.settings
    const edge = array[first]!

    if (edge !== -buffer && edge !== extent + buffer) return false

    for (let at = first + 2; at < length; at += 2) if (array[at] !== edge) return false

    return true
  }

  /** Writes one ring's positions that weigh more than the zoom's tolerance. */
  protected emit({ values, start, end, shiftX, runs, metricStart, metricEnd }: Span, isPolygon: boolean): void {
    const tolerance = this.tolerance
    let at = start

    while (at < end) {
      if (tolerance === 0 || values[at + 2]! > tolerance) this.write(values[at]! + shiftX, values[at + 1]!)

      // Nothing is clipped here, so only a run with no position to keep is passed over
      const isSkipped = runs !== null && (at - start) % RUN_VALUES === 0 && at < end - 3 && isChordEnough(runs, (at - start) / RUN_VALUES)

      at = isSkipped ? Math.min(at + RUN_VALUES, end - 3) : at + 3
    }

    // An open ring's outline would miss its last side
    if (isPolygon && (values[start] !== values[end - 3] || values[start + 1] !== values[end - 2])) this.write(values[start]! + shiftX, values[start + 1]!)

    this.ringEnds.push1(this.coordinates.length)

    if (this.span.isMeasured) this.endPiece(metricStart, metricEnd)
  }

  /** Makes a measured line's piece a feature of its own, with the values geojson-vt tags it with. */
  protected endPiece(start: number, end: number): void {
    const size = this.lineLength
    const scale = (this.settings.extent * this.tiles) / this.shapes.storage.worldScale

    this.metrics.push2(size * scale, (end - start) * scale)
    this.metrics.push2(size > 0 ? Math.max(0, start / size) : 0, end >= size ? 1 : end / size)
    this.endFeature(this.lineRow)
  }

  /** @hot */
  protected write(x: number, y: number): void {
    const { worldScale, originShift } = this.shapes.storage
    const { extent } = this.settings

    this.coordinates.push2(
      Math.round(extent * ((x / worldScale + originShift) * this.tiles - this.column)),
      Math.round(extent * ((y / worldScale + originShift) * this.tiles - this.row)),
    )
  }
}
