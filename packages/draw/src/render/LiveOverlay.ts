import { isOccludedByEllipsoid } from '@earthkit/globe/geodesy'
import { type Earth } from '@earthkit/globe'
import { Group, Vector3, type Camera } from 'three'

import { distanceMeters, geometryLines, geometryPolygons, unwrapLongitudeNear, triangulatePolygon, fromMercator } from '../geometry/positions.js'
import { linearColor } from '../style.js'
import type { DrawFeature, DrawStyle, LongitudeLatitude } from '../types.js'
import { ShapeBatch, type ShapePoint } from './ShapeBatch.js'

/** A handle drawn over the map: a vertex, a midpoint, a gizmo knob. */
export interface OverlayHandle {
  position: LongitudeLatitude
  /** Pixels; default: the style's `vertexRadiusPixels`. */
  radiusPixels?: number
  color: string
  outlineColor: string
  outlineWidthPixels: number
  /** Drawn semi-transparent (a midpoint, an inactive knob). */
  faded?: boolean
  /** Height above the WGS84 ellipsoid, in metres. Default: on the terrain. */
  heightMeters?: number
  /** Drawn this many pixels below where its position is on the screen (above when negative). Default: 0. */
  offsetYPixels?: number
  /** With an offset, a line this many pixels wide joins the handle to its position, in `outlineColor`. Default: none. */
  stemWidthPixels?: number
  /**
   * `'circle'` (the default) and `'square'` are filled in `color` with an `outlineColor` ring; `'ring'` is hollow: a
   * circle `outlineWidthPixels` wide in `color`, edged in `outlineColor`.
   */
  shape?: 'circle' | 'square' | 'ring'
}

/** A line drawn over the map in screen pixels: a guide, a gizmo ring. */
export interface OverlayLine {
  positions: LongitudeLatitude[]
  /** Height of each position above the WGS84 ellipsoid, in metres. Default: on the terrain. */
  heightsMeters?: number[]
  color: string
  widthPixels: number
  opacity: number
  /** An arrowhead this many pixels long at the line's last position, pointing along its last piece. Default: none. */
  arrowheadPixels?: number
}

/** A filled convex polygon drawn over the map: a gizmo's plane handle. */
export interface OverlayPolygon {
  positions: LongitudeLatitude[]
  /** Height of each position above the WGS84 ellipsoid, in metres. */
  heightsMeters: number[]
  color: string
  opacity: number
}

/** What the overlay draws this frame. */
export interface OverlayContent {
  features: Array<{ feature: DrawFeature; style: DrawStyle }>
  lines: OverlayLine[]
  handles: OverlayHandle[]
  /** Filled polygons, drawn over the lines and under the handles. Default: none. */
  polygons?: OverlayPolygon[]
}

/** Longest piece a line is cut into on the globe, so it follows the curve of the Earth. */
const SUBDIVISION_METERS = 50_000
const MAXIMUM_SUBDIVISIONS = 64
/** New terrain heights sampled per frame (each is a raycast); the rest wait for the next frames. */
const HEIGHT_SAMPLES_PER_FRAME = 24

/** Pieces of a ring handle's circle. */
const RING_SEGMENTS = 32

const scenePoint = new Vector3()
const ringPoints = new Float64Array((RING_SEGMENTS + 1) * 2)
const cornerPoints: ShapePoint[] = [
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
]
const viewPoint = new Vector3()
const cameraPosition = new Vector3()
/** The geographic position `project` and `depth` hand to the camera, and the screen points the drawing projects into. */
const geographic: [number, number, number] = [0, 0, 0]
const firstPoint: ShapePoint = { x: 0, y: 0 }
const secondPoint: ShapePoint = { x: 0, y: 0 }
const thirdPoint: ShapePoint = { x: 0, y: 0 }

/**
 * Terrain heights of positions, for drawing over the map where the ground is: raycasts are cached by position and
 * limited per frame.
 *
 * @example
 * ```ts
 * import { HeightSampler } from '@earthkit/draw'
 * const heights = new HeightSampler(earth)
 * ```
 */
export class HeightSampler {
  protected readonly heights = new Map<string, number>()
  protected samplesLeft = HEIGHT_SAMPLES_PER_FRAME
  /** True when a height was left unsampled this frame: draw again next frame. */
  pending = false

  constructor(protected readonly earth: Earth) {}

  protected key(longitude: number, latitude: number): string {
    return `${longitude.toFixed(7)},${latitude.toFixed(7)}`
  }

  /** Records a height known from elsewhere (the ground under a tap). */
  remember(longitude: number, latitude: number, heightMeters: number): void {
    if (this.heights.size > 4096) this.heights.clear()

    this.heights.set(this.key(longitude, latitude), heightMeters)
  }

  /**
   * The terrain height at a position: the remembered one (sampled before, or a tap's), else sampled now within the
   * per-frame budget, else `fallback` (and `pending` turns true, so the overlay draws again). With `immediate` (for
   * one-off uses, such as the base of a solid being created), it samples the terrain now, as loaded now, whatever the
   * budget and whatever was remembered (a tap's height may come from coarser tiles), falling back to the remembered
   * height, then to `fallback`.
   */
  heightAt(longitude: number, latitude: number, fallback = 0, { immediate = false }: { immediate?: boolean } = {}): number {
    const key = this.key(longitude, latitude)
    const known = this.heights.get(key)

    if (immediate) {
      const height = this.earth.queryTerrainElevation([longitude, latitude])

      if (height === null) return known ?? fallback

      this.remember(longitude, latitude, height)

      return height
    }

    if (known !== undefined) return known

    if (this.samplesLeft <= 0) {
      this.pending = true

      return fallback
    }

    this.samplesLeft--
    const height = this.earth.queryTerrainElevation([longitude, latitude])

    // Not loaded yet: try again later rather than remembering sea level.
    if (height === null) {
      this.pending = true

      return fallback
    }

    this.remember(longitude, latitude, height)

    return height
  }

  /** Call once per frame, before sampling. */
  startFrame(): void {
    this.samplesLeft = HEIGHT_SAMPLES_PER_FRAME
    this.pending = false
  }

  /** Forgets every height: the terrain changed. */
  clear(): void {
    this.heights.clear()
  }
}

interface LinePen {
  widthPixels: number
  color: readonly [number, number, number]
  alpha: number
}

interface LineSpan {
  from: LongitudeLatitude
  to: LongitudeLatitude
  fromHeight: number
  toHeight: number
  pieces: number
}

/**
 * The live layer: what is being drawn or dragged, and handles, drawn over the map in screen pixels every frame the
 * camera or the content changes. Features under the pointer move here without redrawing any draped region; once they
 * settle they go back to `DrapedFeatures`.
 *
 * Positions follow the ground (sampled terrain heights) and the globe-to-map morph (`earth.camera.toScenePosition`);
 * whatever is behind the camera or the globe's horizon is left out.
 *
 * @example
 * ```ts
 * import { LiveOverlay } from '@earthkit/draw'
 * const overlay = new LiveOverlay(earth)
 * ```
 */
export class LiveOverlay {
  readonly object = new Group()
  readonly heights: HeightSampler
  protected readonly batch = new ShapeBatch({ flipY: true })
  protected camera: Camera | null = null
  protected widthPixels = 0
  protected heightPixels = 0
  protected onGlobe = true
  protected readonly span: LineSpan = { from: [0, 0], to: [0, 0], fromHeight: 0, toHeight: 0, pieces: 1 }
  /** The pen of the line being drawn, and the screen points (x, y pairs) of its visible run. */
  protected readonly linePen: LinePen = { widthPixels: 0, color: [1, 1, 1], alpha: 1 }
  protected run = new Float64Array(256)
  protected runLength = 0

  constructor(protected readonly earth: Earth) {
    this.heights = new HeightSampler(earth)
    this.object.name = 'DrawOverlay'
    this.object.add(this.batch.mesh)
  }

  /**
   * Redraws `content` for the camera. Returns true when heights are still being sampled (draw again next frame).
   *
   * @hot
   */
  draw(camera: Camera, content: OverlayContent): boolean {
    const batch = this.batch

    batch.clear()
    if (!this.prepare(camera)) {
      batch.upload()

      return false
    }

    this.heights.startFrame()
    for (const { feature, style } of content.features) this.drawFeature(feature, style)

    for (const line of content.lines) {
      const color = linearColor(line.color)

      this.linePen.widthPixels = line.widthPixels
      this.linePen.color = color
      this.linePen.alpha = line.opacity
      this.drawLine(line.positions, this.linePen, line.heightsMeters)
      if (line.arrowheadPixels !== undefined && line.arrowheadPixels > 0) this.drawArrowhead(line, color)
    }

    if (content.polygons !== undefined) for (const polygon of content.polygons) this.drawPolygon(polygon)

    for (const handle of content.handles) this.drawHandle(handle)

    batch.sizePixels.value.set(this.widthPixels, this.heightPixels)
    batch.upload()

    return this.heights.pending
  }

  /**
   * Takes the camera and the viewport for `project`, before `draw`: modes then measure the screen (a gizmo's size) with
   * this frame's camera. Returns false while nothing can be drawn (no viewport, the camera not ready).
   */
  prepare(camera: Camera): boolean {
    const earth = this.earth

    this.widthPixels = earth.camera.viewportWidthPixels
    this.heightPixels = earth.camera.viewportHeightPixels
    if (this.widthPixels <= 0 || this.heightPixels <= 0 || !earth.camera.ready) return false

    camera.updateMatrixWorld()
    this.camera = camera
    this.onGlobe = earth.view.morph < 0.5
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)

    return true
  }

  /**
   * Screen pixels of a position (written to `target`), or null behind the camera or the horizon.
   *
   * @hot
   */
  project(longitude: number, latitude: number, heightMeters: number, target: { x: number; y: number }): { x: number; y: number } | null {
    const camera = this.camera

    if (camera === null) return null

    geographic[0] = longitude
    geographic[1] = latitude
    geographic[2] = heightMeters
    this.earth.camera.toScenePosition(geographic, scenePoint)
    if (this.onGlobe && isOccludedByEllipsoid(cameraPosition, scenePoint)) return null

    viewPoint.copy(scenePoint).applyMatrix4(camera.matrixWorldInverse)
    if (viewPoint.z >= 0) return null

    viewPoint.applyMatrix4(camera.projectionMatrix)
    target.x = ((viewPoint.x + 1) / 2) * this.widthPixels
    target.y = ((1 - viewPoint.y) / 2) * this.heightPixels

    return target
  }

  /**
   * How far in front of the camera a position is (its view-space depth, in scene units), or null without a camera.
   *
   * @hot
   */
  depth(longitude: number, latitude: number, heightMeters: number): number | null {
    const camera = this.camera

    if (camera === null) return null

    geographic[0] = longitude
    geographic[1] = latitude
    geographic[2] = heightMeters
    this.earth.camera.toScenePosition(geographic, scenePoint)
    viewPoint.copy(scenePoint).applyMatrix4(camera.matrixWorldInverse)

    return -viewPoint.z
  }

  /** @hot */
  protected drawFeature(feature: DrawFeature, style: DrawStyle): void {
    const geometry = feature.geometry

    if (geometry.type === 'Point') {
      const longitude = geometry.coordinates[0]!
      const latitude = geometry.coordinates[1]!
      const point = this.project(longitude, latitude, this.heights.heightAt(longitude, latitude), firstPoint)

      if (point === null) return

      this.batch.pen(linearColor(style.pointOutlineColor), 1)
      this.batch.circle(point, style.pointRadiusPixels + style.pointOutlineWidthPixels)
      this.batch.pen(linearColor(style.pointColor), 1)
      this.batch.circle(point, style.pointRadiusPixels)

      return
    }

    const lines = geometryLines(geometry)

    if (style.fillOpacity > 0) for (const rings of geometryPolygons(geometry)) if (rings.length > 0 && rings[0]!.length >= 3) this.drawFill(rings, style)

    if (style.lineOpacity <= 0 || style.lineWidthPixels <= 0) return

    const pen = this.linePen

    pen.widthPixels = style.lineWidthPixels
    pen.color = linearColor(style.lineColor)
    pen.alpha = style.lineOpacity
    for (const line of lines) this.drawLine(line, pen)
  }

  protected drawFill(rings: LongitudeLatitude[][], style: DrawStyle): void {
    const { vertices, indices } = triangulatePolygon(rings)
    const reference = rings[0]![0]![0]
    const fallback = this.heights.heightAt(rings[0]![0]![0], rings[0]![0]![1])
    const screen: Array<ShapePoint | null> = []

    this.batch.pen(linearColor(style.fillColor), style.fillOpacity)

    for (let index = 0; index < vertices.length; index += 2) {
      const [longitude, latitude] = fromMercator({ x: vertices[index]!, y: vertices[index + 1]! })
      const unwrapped = unwrapLongitudeNear(longitude, reference)

      screen.push(this.project(unwrapped, latitude, this.heights.heightAt(unwrapped, latitude, fallback), { x: 0, y: 0 }))
    }

    for (let index = 0; index < indices.length; index += 3) {
      const first = screen[indices[index]!]
      const second = screen[indices[index + 1]!]
      const third = screen[indices[index + 2]!]

      if (first == null || second == null || third == null) continue

      this.batch.triangle(first, second, third)
    }
  }

  /**
   * A line through positions, cut into pieces that follow the globe; pieces behind the camera or horizon are skipped.
   *
   * @hot
   */
  protected drawLine(positions: readonly LongitudeLatitude[], pen: LinePen, heightsMeters?: readonly number[]): void {
    if (positions.length < 2 || pen.widthPixels <= 0 || pen.alpha <= 0) return

    const point = firstPoint
    const span = this.span
    let previousHeight = heightsMeters?.[0] ?? this.heights.heightAt(positions[0]![0], positions[0]![1])

    for (let index = 0; index + 1 < positions.length; index++) {
      const from = positions[index]!

      span.from = from
      span.to[0] = unwrapLongitudeNear(positions[index + 1]![0], from[0])
      span.to[1] = positions[index + 1]![1]
      span.fromHeight = previousHeight
      span.toHeight = heightsMeters?.[index + 1] ?? this.heights.heightAt(span.to[0], span.to[1], span.fromHeight)
      previousHeight = span.toHeight
      span.pieces = this.onGlobe ? Math.min(MAXIMUM_SUBDIVISIONS, Math.max(1, Math.ceil(distanceMeters(from, span.to) / SUBDIVISION_METERS))) : 1

      for (let piece = index === 0 ? 0 : 1; piece <= span.pieces; piece++) {
        if (this.projectPiece(span, piece / span.pieces, point)) this.addToRun(point)
        else this.flushRun(pen)
      }
    }

    this.flushRun(pen)
  }

  /** @hot */
  protected flushRun(pen: LinePen): void {
    if (this.runLength >= 4) {
      this.batch.pen(pen.color, pen.alpha)
      this.batch.polyline(this.run, pen.widthPixels, this.runLength / 2)
    }

    this.runLength = 0
  }

  /**
   * Adds a screen point to the visible run of the line being drawn.
   *
   * @hot
   */
  protected addToRun(point: ShapePoint): void {
    if (this.runLength + 2 > this.run.length) {
      const grown = new Float64Array(this.run.length * 2)

      grown.set(this.run)
      this.run = grown
    }

    this.run[this.runLength++] = point.x
    this.run[this.runLength++] = point.y
  }

  /**
   * Projects the point a `fraction` of the way along `span` into `target`; false when it is hidden.
   *
   * @hot
   */
  protected projectPiece(span: LineSpan, fraction: number, target: { x: number; y: number }): boolean {
    const { from, to, pieces } = span
    // Straight on the map (Web Mercator), as the draped line is drawn.
    const longitude = from[0] + (to[0] - from[0]) * fraction
    const latitude = pieces === 1 ? (fraction === 0 ? from[1] : to[1]) : mercatorLatitudeLerp(from[1], to[1], fraction)

    return this.project(longitude, latitude, span.fromHeight + (span.toHeight - span.fromHeight) * fraction, target) !== null
  }

  /**
   * A triangle at the line's last position, pointing along its last piece on the screen.
   *
   * @hot
   */
  protected drawArrowhead(line: OverlayLine, color: readonly [number, number, number]): void {
    const count = line.positions.length

    if (count < 2) return

    const tipPosition = line.positions[count - 1]!
    const backPosition = line.positions[count - 2]!
    const tip = this.project(
      tipPosition[0],
      tipPosition[1],
      line.heightsMeters?.[count - 1] ?? this.heights.heightAt(tipPosition[0], tipPosition[1]),
      firstPoint,
    )
    const back = this.project(
      backPosition[0],
      backPosition[1],
      line.heightsMeters?.[count - 2] ?? this.heights.heightAt(backPosition[0], backPosition[1]),
      secondPoint,
    )

    if (tip === null || back === null) return

    const dx = tip.x - back.x
    const dy = tip.y - back.y
    const length = Math.hypot(dx, dy)

    if (length < 1) return

    const along = line.arrowheadPixels! / length
    const half = 0.45 * along
    const baseX = tip.x - dx * along
    const baseY = tip.y - dy * along

    cornerPoints[0]!.x = baseX - dy * half
    cornerPoints[0]!.y = baseY + dx * half
    cornerPoints[1]!.x = baseX + dy * half
    cornerPoints[1]!.y = baseY - dx * half
    this.batch.pen(color, line.opacity)
    this.batch.triangle(tip, cornerPoints[0]!, cornerPoints[1]!)
  }

  /**
   * A convex polygon, filled as a fan on the screen; left out when a corner is hidden.
   *
   * @hot
   */
  protected drawPolygon(polygon: OverlayPolygon): void {
    const { positions, heightsMeters } = polygon

    if (positions.length < 3 || polygon.opacity <= 0) return

    const first = this.project(positions[0]![0], positions[0]![1], heightsMeters[0]!, firstPoint)
    const previous = secondPoint
    const current = thirdPoint

    if (first === null || this.project(positions[1]![0], positions[1]![1], heightsMeters[1]!, previous) === null) return

    this.batch.pen(linearColor(polygon.color), polygon.opacity)

    for (let index = 2; index < positions.length; index++) {
      if (this.project(positions[index]![0], positions[index]![1], heightsMeters[index]!, current) === null) return

      this.batch.triangle(first, previous, current)
      previous.x = current.x
      previous.y = current.y
    }
  }

  /** @hot */
  protected drawHandle(handle: OverlayHandle): void {
    const longitude = handle.position[0]
    const latitude = handle.position[1]
    const point = this.project(longitude, latitude, handle.heightMeters ?? this.heights.heightAt(longitude, latitude), firstPoint)

    if (point === null) return

    const radius = handle.radiusPixels ?? 5
    const alpha = handle.faded === true ? 0.6 : 1
    const offset = handle.offsetYPixels ?? 0

    if (offset !== 0) {
      if (handle.stemWidthPixels !== undefined && handle.stemWidthPixels > 0) {
        cornerPoints[0]!.x = point.x
        cornerPoints[0]!.y = point.y + offset
        this.batch.pen(linearColor(handle.outlineColor), alpha)
        this.batch.segment(point, cornerPoints[0]!, handle.stemWidthPixels)
      }

      point.y += offset
    }

    if (handle.shape === 'ring') {
      for (let index = 0; index <= RING_SEGMENTS; index++) {
        const angle = (index / RING_SEGMENTS) * Math.PI * 2

        ringPoints[index * 2] = point.x + Math.cos(angle) * radius
        ringPoints[index * 2 + 1] = point.y + Math.sin(angle) * radius
      }

      this.batch.pen(linearColor(handle.outlineColor), alpha * 0.6)
      this.batch.polyline(ringPoints, handle.outlineWidthPixels + 2)
      this.batch.pen(linearColor(handle.color), alpha)
      this.batch.polyline(ringPoints, handle.outlineWidthPixels)

      return
    }

    if (handle.shape === 'square') {
      this.square(point, radius + handle.outlineWidthPixels, linearColor(handle.outlineColor), alpha)
      this.square(point, radius, linearColor(handle.color), alpha)

      return
    }

    this.batch.pen(linearColor(handle.outlineColor), alpha)
    this.batch.circle(point, radius + handle.outlineWidthPixels)
    this.batch.pen(linearColor(handle.color), alpha)
    this.batch.circle(point, radius)
  }

  /**
   * A filled square `half` pixels from its middle to each side.
   *
   * @hot
   */
  protected square({ x, y }: { x: number; y: number }, half: number, color: readonly [number, number, number], alpha: number): void {
    cornerPoints[0]!.x = x - half
    cornerPoints[0]!.y = y - half
    cornerPoints[1]!.x = x + half
    cornerPoints[1]!.y = y - half
    cornerPoints[2]!.x = x + half
    cornerPoints[2]!.y = y + half
    cornerPoints[3]!.x = x - half
    cornerPoints[3]!.y = y + half
    this.batch.pen(color, alpha)
    this.batch.triangle(cornerPoints[0]!, cornerPoints[1]!, cornerPoints[2]!)
    this.batch.triangle(cornerPoints[0]!, cornerPoints[2]!, cornerPoints[3]!)
  }

  dispose(): void {
    this.batch.dispose()
    this.object.removeFromParent()
  }
}

const DEGREES = Math.PI / 180

/** A latitude's Web Mercator y, clamped to the map's square. */
const mercatorY = (latitude: number): number => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.06, Math.min(85.06, latitude)) * DEGREES) / 2))

/**
 * The latitude a fraction of the way between two, straight in Web Mercator.
 *
 * @hot
 */
const mercatorLatitudeLerp = (from: number, to: number, fraction: number): number => {
  const value = mercatorY(from) + (mercatorY(to) - mercatorY(from)) * fraction

  return (2 * Math.atan(Math.exp(value)) - Math.PI / 2) / DEGREES
}
