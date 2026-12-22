import { InstancedBufferGeometry, InstancedInterleavedBuffer, BufferAttribute, Matrix4, Mesh, type Camera } from 'three'
import type { MeshBasicNodeMaterial } from 'three/webgpu'

import type { PluginFrame } from '../plugins/plugin.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import { latitudeToMercatorY, longitudeToMercatorX, mercatorScaleFactor, WEB_MERCATOR_HALF_EXTENT_METERS } from '../view/webMercator.js'
import { compileInBackground } from './backgroundCompilation.js'
import { geodeticToEarthCentered } from './geodesy.js'
import {
  createGeographicLineMaterial,
  createGeographicLineUniforms,
  LINE_SEGMENT_STRIDE,
  NO_WINDOW,
  setSegmentAttributes,
  type GeographicLineUniforms,
} from './geographicLineMaterial.js'
import { GeographicRebase } from './geographicRebase.js'
import { TranslucentPlacement } from './translucentPlacement.js'

const DEGREES = Math.PI / 180
const WORLD_WIDTH_METERS = 2 * WEB_MERCATOR_HALF_EXTENT_METERS
/** Numbers kept in double precision per segment: each end on the globe (3) and the flat map (3). */
const POSITION_STRIDE = 12
const INITIAL_SEGMENTS = 256
/** Separate spans sent to the GPU per frame at most: each is one write; past it, spans are joined. */
const MAXIMUM_DIRTY_SPANS = 128
/** Spans closer than this many segments go in one write: a small copy costs less than another write. */
const DIRTY_SPAN_GAP = 32

/** How `GeographicLines` draws, for all of its lines. Every option can change later, on `lines.options` with `setOptions`. */
export interface GeographicLinesOptions {
  /** Default: 1. */
  opacity?: number
  /**
   * Only the parts of the lines whose `value` lies between these two are drawn: with times as values, a trail behind a
   * moving object. Null: everything. Default: null.
   */
  valueWindow?: readonly [start: number, end: number] | null
  /** Fades the lines from nothing at the window's start to full at its end. Default: false. */
  fadeWindow?: boolean
  /**
   * Pulses that run along the lines, towards growing values: `period` between them, in the values' unit; `length`, the
   * share of the period a pulse covers (0 to 1); `perSecond`, how many pass a point each second; `baseOpacity`, how much
   * of the line shows between them. Null: none. Default: null.
   */
  pulses?: Readonly<{ period: number; length?: number; perSecond?: number; baseOpacity?: number }> | null
  /** How much nearer than they are the lines are drawn, as a share of their distance, so the ground they lie on does not cover them. Default: 0.0005. */
  depthBias?: number
}

/** One vertex of a line. */
export interface GeographicLineVertex {
  longitudeDegrees: number
  latitudeDegrees: number
  /** Above the WGS84 ellipsoid. */
  heightMeters: number
  /** What `valueWindow` and `pulses` read, growing along the line: a time, or a distance. A 32-bit float: count from a nearby start, not from 1970. */
  value: number
}

/** The look of the vertices a line is given next. Colours are linear red, green and blue, 0 to 1. */
export interface GeographicLinePen {
  color: readonly [red: number, green: number, blue: number]
  opacity: number
  widthPixels: number
  /** Shifts the line's pulses, as a share of their period, so lines do not pulse together. */
  pulseOffset: number
}

/**
 * One line of a `GeographicLines`: a run of segments in the shared buffer. When full, its newest segment takes the
 * place of its oldest, so a trail of the last `capacity` segments never grows.
 */
export class GeographicLine {
  /** The look of the vertices appended next: change it in place. */
  readonly pen: GeographicLinePen = { color: [1, 1, 1], opacity: 1, widthPixels: 2, pulseOffset: 0 }
  /** Segments held now. */
  segmentCount = 0
  /** @internal Places used since the line was last cleared, from `start`: the held segments lie among them. */
  extent = 0
  /** @internal Where the next segment goes, from `start`. */
  cursor = 0
  /** @internal Whether a vertex is waiting for the next one. */
  started = false
  /** @internal The last vertex: its places on the globe and the flat map, its value and colour. */
  readonly last = new Float64Array(11)
  /** @internal Whole worlds the line is shifted by on the flat map, to lie near the camera. */
  worldShiftMeters = 0
  /** @internal */
  removed = false

  constructor(
    /** @internal */
    readonly start: number,
    /** The most segments it holds. */
    readonly capacity: number,
  ) {}
}

const position = new Float64Array(3)
const vertexState = new Float64Array(11)
const worldMatrix = new Matrix4()
const translation = new Matrix4()

/** A ribbon along x (0 to 1) and across y (-1 to 1), placed per segment in the vertex shader. */
const createRibbon = (buffer: InstancedInterleavedBuffer): InstancedBufferGeometry => {
  const geometry = new InstancedBufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  setSegmentAttributes(geometry, buffer)
  geometry.instanceCount = 0

  return geometry
}

/**
 * Many lines on the Earth in one draw call: pixel-wide, soft-edged, exact from space down to the ground (positions reach
 * the GPU relative to a point near the camera), following the globe-to-map morph, hidden by the terrain in front of them.
 * Lines run straight between their vertices, so give long ones enough vertices to follow the globe. A building block for
 * plugins: arcs, trails and flows are made of it. On the flat map each line is drawn on the copy of the world nearest the camera.
 *
 * @example
 * ```ts
 * import { GeographicLines } from '@earthkit/globe'
 * import { PLUGIN_API_VERSION, type EarthPlugin } from '@earthkit/globe/plugin'
 *
 * const route: EarthPlugin = {
 *   name: 'route',
 *   apiVersion: PLUGIN_API_VERSION,
 *   install(context) {
 *     const lines = new GeographicLines()
 *     const line = lines.addLine(2)
 *
 *     line.pen.color = [1, 0.3, 0.1]
 *     lines.append(line, { longitudeDegrees: 6.86, latitudeDegrees: 45.83, heightMeters: 4810, value: 0 })
 *     lines.append(line, { longitudeDegrees: 7.66, latitudeDegrees: 45.98, heightMeters: 4478, value: 1 })
 *     context.addObject(lines.mesh)
 *     context.onUpdate(frame => lines.update(frame))
 *     context.onDispose(() => lines.dispose())
 *   },
 * }
 * ```
 */
export class GeographicLines {
  /** Add it under the earth (`context.addObject`). */
  readonly mesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial>
  readonly options: Required<GeographicLinesOptions>
  protected readonly uniforms: GeographicLineUniforms = createGeographicLineUniforms()
  protected readonly rebase = new GeographicRebase()
  protected readonly placement: TranslucentPlacement
  protected readonly lines = new Set<GeographicLine>()
  /** Ranges of removed lines, taken again by lines that fit. */
  protected readonly freeRanges: Array<{ start: number; capacity: number }> = []
  protected positions = new Float64Array(INITIAL_SEGMENTS * POSITION_STRIDE)
  protected buffer = this.createBuffer(INITIAL_SEGMENTS)
  /** Segments in use, from the buffer's start. */
  protected used = 0
  /** The spans of segments written since the last upload, as start and end pairs. */
  protected readonly dirtySpans = new Int32Array(MAXIMUM_DIRTY_SPANS * 2)
  protected dirtySpanCount = 0
  protected view: ViewMorph | null = null

  constructor(options: GeographicLinesOptions = {}) {
    this.options = { opacity: 1, valueWindow: null, fadeWindow: false, pulses: null, depthBias: 0.0005 }
    this.mesh = new Mesh(createRibbon(this.buffer), createGeographicLineMaterial(this.uniforms))
    this.mesh.name = 'GeographicLines'
    this.mesh.material.name = 'GeographicLines'
    compileInBackground(this.mesh.material)
    // Placed by the camera's own matrix at each draw: the vertex shader works in view space.
    this.mesh.matrixAutoUpdate = false
    this.mesh.matrixWorldAutoUpdate = false
    this.mesh.frustumCulled = false
    this.mesh.raycast = () => {}
    this.mesh.visible = false
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => this.placeForCamera(camera)
    this.placement = new TranslucentPlacement(this.mesh)
    this.setValueWindow(-NO_WINDOW, NO_WINDOW)
    this.setOptions(options)
  }

  /** Segments held by all lines. */
  get segmentCount(): number {
    let count = 0

    for (const line of this.lines) count += line.segmentCount

    return count
  }

  /** Changes some options; the others stay. Uniforms only: nothing is built again. */
  setOptions(options: GeographicLinesOptions): void {
    Object.assign(this.options, options)
    const { opacity, valueWindow, fadeWindow, pulses, depthBias } = this.options
    const { uniforms } = this

    uniforms.opacity.value = opacity
    uniforms.depthBias.value = depthBias
    // Left out, the window stays where `setValueWindow` moved it.
    if (options.valueWindow !== undefined) this.setValueWindow(valueWindow?.[0] ?? -NO_WINDOW, valueWindow?.[1] ?? NO_WINDOW)

    uniforms.windowFade.value = fadeWindow ? 1 : 0
    uniforms.pulsePeriod.value = pulses?.period ?? 0
    uniforms.pulseLength.value = pulses?.length ?? 0.3
    uniforms.pulseBaseOpacity.value = pulses?.baseOpacity ?? 0.25
  }

  /**
   * Moves the window of `valueWindow` without allocating, for every frame.
   *
   * @hot
   */
  setValueWindow(start: number, end: number): void {
    this.uniforms.windowStart.value = start
    this.uniforms.windowEnd.value = end
  }

  /** A line with room for `capacity` segments (one less than its vertices). Give it vertices with `append`. */
  addLine(capacity: number): GeographicLine {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`GeographicLines.addLine: capacity must be a whole number of 1 or more segments, got ${capacity}.`)
    }

    const line = new GeographicLine(this.allocate(capacity), capacity)

    this.lines.add(line)

    return line
  }

  /** Continues a line to a vertex, with the line's `pen`. The first vertex draws nothing on its own. */
  append(line: GeographicLine, vertex: Readonly<GeographicLineVertex>): void {
    if (line.removed) throw new Error('GeographicLines.append: this line was removed; add a new one with addLine.')

    this.readVertex(line, vertex)
    if (line.started) this.writeSegment(line)
    else line.worldShiftMeters = this.worldShift(vertexState[3]!)

    line.last.set(vertexState)
    line.started = true
  }

  /** Ends the run: the line's next vertex starts a new one, not joined to the last. */
  breakLine(line: GeographicLine): void {
    line.started = false
  }

  /** Takes the last vertex off a line, and its segment: the line goes on from the one before. False when it has no segment. @hot */
  removeLast(line: GeographicLine): boolean {
    if (line.segmentCount === 0) return false

    line.cursor = (line.cursor + line.capacity - 1) % line.capacity
    line.segmentCount--
    const segment = line.start + line.cursor
    const at = segment * LINE_SEGMENT_STRIDE
    const { array } = this.buffer

    for (let index = 0; index < 6; index++) line.last[index] = this.positions[segment * POSITION_STRIDE + index]!

    line.last[6] = array[at + 3]!
    for (let index = 0; index < 4; index++) line.last[7 + index] = array[at + 16 + index]!

    line.started = true
    array.fill(0, at, at + LINE_SEGMENT_STRIDE)
    this.markDirty(segment, segment + 1)

    return true
  }

  /** Removes a line's segments and keeps the line, for new vertices. */
  clearLine(line: GeographicLine): void {
    this.blank(line)
    line.segmentCount = 0
    line.extent = 0
    line.cursor = 0
    line.started = false
  }

  /** Removes a line. */
  removeLine(line: GeographicLine): void {
    if (!this.lines.delete(line)) return

    this.blank(line)
    line.removed = true
    if (this.lines.size === 0) this.clear()
    else this.free(line.start, line.capacity)
  }

  /** Removes every line. */
  clear(): void {
    for (const line of this.lines) line.removed = true

    // The next lines take these places, and may fill them only in part.
    this.buffer.array.fill(0, 0, this.used * LINE_SEGMENT_STRIDE)
    this.lines.clear()
    this.freeRanges.length = 0
    this.used = 0
    this.dirtySpanCount = 0
  }

  /**
   * Sends what changed to the GPU and follows the camera and the morph. Call it every frame (`context.onUpdate`). Returns
   * true while pulses run, for hosts that render on demand.
   *
   * @hot
   */
  update({ earth, camera, deltaSeconds }: Pick<PluginFrame, 'earth' | 'camera' | 'deltaSeconds'>): boolean {
    const drawn = this.used > 0

    this.view = earth.view
    this.mesh.visible = drawn
    this.placement.update(earth, drawn)
    if (!drawn) return false

    if (this.rebase.update(camera, earth.view)) this.writeAll()

    this.upload()
    const { uniforms } = this
    const pulses = this.options.pulses
    const pulsesPerSecond = pulses === null ? 0 : (pulses.perSecond ?? 0.5)

    uniforms.viewportPixels.value.set(Math.max(earth.camera.viewportWidthPixels, 1), Math.max(earth.camera.viewportHeightPixels, 1))
    uniforms.luminance.value = earth.view.flatMapLuminance
    uniforms.pulsePhase.value = (uniforms.pulsePhase.value + pulsesPerSecond * deltaSeconds) % 1

    return pulsesPerSecond !== 0
  }

  /** Frees the GPU memory. The lines stay: updated and drawn again (a plugin installed anew), they are sent again. */
  dispose(): void {
    this.placement.dispose()
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }

  protected createBuffer(segments: number): InstancedInterleavedBuffer {
    // Not `DynamicDrawUsage`: three would then send the whole buffer again at every draw.
    return new InstancedInterleavedBuffer(new Float32Array(segments * LINE_SEGMENT_STRIDE), LINE_SEGMENT_STRIDE)
  }

  /** A free range of `capacity` segments, growing the buffers when none is left. */
  protected allocate(capacity: number): number {
    const free = this.freeRanges.findIndex(range => range.capacity >= capacity)

    if (free !== -1) {
      const range = this.freeRanges[free]!
      const { start } = range

      range.start += capacity
      range.capacity -= capacity
      if (range.capacity === 0) this.freeRanges.splice(free, 1)

      return start
    }

    const start = this.used

    this.used += capacity
    if (this.used > this.buffer.count) this.grow(Math.max(this.used, this.buffer.count * 2))

    this.markDirty(start, this.used)

    return start
  }

  /** Gives a range back, joined to the free ones beside it so a larger line fits there. */
  protected free(start: number, capacity: number): void {
    const { freeRanges } = this
    const range = { start, capacity }

    for (let index = freeRanges.length - 1; index >= 0; index--) {
      const other = freeRanges[index]!

      if (other.start + other.capacity !== range.start && range.start + range.capacity !== other.start) continue

      range.start = Math.min(range.start, other.start)
      range.capacity += other.capacity
      freeRanges.splice(index, 1)
    }

    freeRanges.push(range)
  }

  /** Larger buffers, holding what the old ones did. The old GPU buffer goes with its geometry. */
  protected grow(segments: number): void {
    const positions = new Float64Array(segments * POSITION_STRIDE)
    const buffer = this.createBuffer(segments)

    positions.set(this.positions)
    buffer.array.set(this.buffer.array)
    this.positions = positions
    this.buffer = buffer
    this.mesh.geometry.dispose()
    this.mesh.geometry = createRibbon(buffer)
  }

  /** Reads a vertex into `vertexState`: its places on the globe and the flat map, its value and the pen's colour. @hot */
  protected readVertex(line: GeographicLine, vertex: Readonly<GeographicLineVertex>): void {
    const latitude = vertex.latitudeDegrees * DEGREES
    const longitude = vertex.longitudeDegrees * DEGREES

    geodeticToEarthCentered(longitude, latitude, vertex.heightMeters, position)
    vertexState[0] = position[0]!
    vertexState[1] = position[1]!
    vertexState[2] = position[2]!
    let flatX = longitudeToMercatorX(longitude)

    // The short way round from the last vertex, across the antimeridian too.
    if (line.started) flatX -= Math.round((flatX - line.last[3]!) / WORLD_WIDTH_METERS) * WORLD_WIDTH_METERS

    vertexState[3] = flatX
    vertexState[4] = latitudeToMercatorY(latitude)
    vertexState[5] = vertex.heightMeters * mercatorScaleFactor(latitude)
    vertexState[6] = vertex.value
    vertexState[7] = line.pen.color[0]
    vertexState[8] = line.pen.color[1]
    vertexState[9] = line.pen.color[2]
    vertexState[10] = line.pen.opacity
  }

  /** Writes the segment from the line's last vertex to `vertexState` in the line's next place. @hot */
  protected writeSegment(line: GeographicLine): void {
    const segment = line.start + line.cursor
    const at = segment * LINE_SEGMENT_STRIDE
    const array = this.buffer.array
    const { last, pen } = line

    for (let index = 0; index < 6; index++) {
      this.positions[segment * POSITION_STRIDE + index] = last[index]!
      this.positions[segment * POSITION_STRIDE + 6 + index] = vertexState[index]!
    }

    array[at + 3] = last[6]!
    array[at + 7] = vertexState[6]!
    array[at + 11] = pen.widthPixels
    array[at + 15] = pen.pulseOffset
    for (let index = 0; index < 4; index++) {
      array[at + 16 + index] = last[7 + index]!
      array[at + 20 + index] = vertexState[7 + index]!
    }

    this.writePositions(segment, line.worldShiftMeters)
    line.extent = Math.max(line.extent, line.cursor + 1)
    line.cursor = (line.cursor + 1) % line.capacity
    line.segmentCount = Math.min(line.segmentCount + 1, line.capacity)
    this.markDirty(segment, segment + 1)
  }

  /** A segment's ends as offsets from the origins. @hot */
  protected writePositions(segment: number, worldShiftMeters: number): void {
    const { globe, flat } = this.rebase
    const { positions } = this
    const array = this.buffer.array
    const from = segment * POSITION_STRIDE
    const at = segment * LINE_SEGMENT_STRIDE

    // No origin yet: the first `update` takes one and writes them all.
    if (!Number.isFinite(globe.x)) return

    array[at] = positions[from]! - globe.x
    array[at + 1] = positions[from + 1]! - globe.y
    array[at + 2] = positions[from + 2]! - globe.z
    array[at + 4] = positions[from + 6]! - globe.x
    array[at + 5] = positions[from + 7]! - globe.y
    array[at + 6] = positions[from + 8]! - globe.z
    array[at + 8] = positions[from + 3]! + worldShiftMeters - flat.x
    array[at + 9] = positions[from + 4]! - flat.y
    array[at + 10] = positions[from + 5]!
    array[at + 12] = positions[from + 9]! + worldShiftMeters - flat.x
    array[at + 13] = positions[from + 10]! - flat.y
    array[at + 14] = positions[from + 11]!
  }

  /** Every segment again, after the origins moved. @hot */
  protected writeAll(): void {
    for (const line of this.lines) {
      if (line.segmentCount === 0) continue

      line.worldShiftMeters = this.worldShift(this.positions[line.start * POSITION_STRIDE + 3]!)
      for (let index = 0; index < line.extent; index++) this.writePositions(line.start + index, line.worldShiftMeters)
    }

    this.markDirty(0, this.used)
  }

  /** The whole worlds that bring a flat x nearest the camera. @hot */
  protected worldShift(flatX: number): number {
    const reference = this.rebase.flat.x

    return Number.isFinite(reference) ? Math.round((reference - flatX) / WORLD_WIDTH_METERS) * WORLD_WIDTH_METERS : 0
  }

  /** Zeroes a line's segments: an empty segment covers no pixel. */
  protected blank(line: GeographicLine): void {
    if (line.extent === 0) return

    this.buffer.array.fill(0, line.start * LINE_SEGMENT_STRIDE, (line.start + line.extent) * LINE_SEGMENT_STRIDE)
    this.markDirty(line.start, line.start + line.extent)
  }

  /** @hot */
  protected markDirty(start: number, end: number): void {
    const { dirtySpans } = this
    const last = this.dirtySpanCount - 1

    if (last >= 0) {
      const near = start <= dirtySpans[last * 2 + 1]! + DIRTY_SPAN_GAP && end >= dirtySpans[last * 2]! - DIRTY_SPAN_GAP

      if (near || this.dirtySpanCount === MAXIMUM_DIRTY_SPANS) {
        dirtySpans[last * 2] = Math.min(dirtySpans[last * 2]!, start)
        dirtySpans[last * 2 + 1] = Math.max(dirtySpans[last * 2 + 1]!, end)

        return
      }
    }

    dirtySpans[this.dirtySpanCount * 2] = start
    dirtySpans[this.dirtySpanCount * 2 + 1] = end
    this.dirtySpanCount++
  }

  /** @hot */
  protected upload(): void {
    this.mesh.geometry.instanceCount = this.used
    if (this.dirtySpanCount === 0) return

    // The backend clears the ranges as it sends them. They only pile up while nothing is drawn: then all in one.
    if (this.buffer.updateRanges.length > MAXIMUM_DIRTY_SPANS) {
      this.buffer.clearUpdateRanges()
      this.dirtySpans[0] = 0
      this.dirtySpans[1] = this.used
      this.dirtySpanCount = 1
    }

    for (let span = 0; span < this.dirtySpanCount; span++) {
      const start = this.dirtySpans[span * 2]!

      this.buffer.addUpdateRange(start * LINE_SEGMENT_STRIDE, (this.dirtySpans[span * 2 + 1]! - start) * LINE_SEGMENT_STRIDE)
    }

    this.buffer.needsUpdate = true
    this.dirtySpanCount = 0
  }

  /** The matrices of this draw, in double precision: from each origin to the camera's view. @hot */
  protected placeForCamera(camera: Camera): void {
    const { mesh, uniforms, view } = this
    const { globe, flat } = this.rebase

    if (view === null) return

    mesh.matrixWorld.copy(camera.matrixWorld)
    if (mesh.parent === null) worldMatrix.copy(camera.matrixWorldInverse)
    else worldMatrix.multiplyMatrices(camera.matrixWorldInverse, mesh.parent.matrixWorld)

    uniforms.globeToView.value.multiplyMatrices(worldMatrix, translation.makeTranslation(globe.x, globe.y, globe.z))
    uniforms.flatToView.value.multiplyMatrices(worldMatrix, view.flatToEarth).multiply(translation.makeTranslation(flat.x, flat.y, 0))
    uniforms.morph.value = view.morph
  }
}
