import type { LocalPoint } from '../../localFrame.js'
import type { OverlayContent, OverlayHandle } from '../../render/LiveOverlay.js'
import type { LongitudeLatitude } from '../../types.js'
import {
  ACTIVE_COLOR,
  ARROW_START,
  ARROW_WIDTH_PIXELS,
  ARROWHEAD_PIXELS,
  AXIS_COLORS,
  CUBE_DISTANCE,
  type GizmoBasis,
  type GizmoHandle,
  type GizmoHandleOnScreen,
  type GizmoPart,
  type Screen,
} from './selectShared.js'
import type { SelectState } from './SelectState.js'

const RING_COLOR = '#ffffff'

const OUTLINE_COLOR = '#111827'

const PLANE_NEAR = 0.22

const PLANE_FAR = 0.4

const ARC_RADIUS = 0.72

const OUTER_RING_RADIUS = 1.3

/** Pixel sizes of the gizmo's pieces. */
const CENTER_RING_PIXELS = 9

const ARC_WIDTH_PIXELS = 2.5

const CUBE_PIXELS = 5

/** A plane square smaller on the screen than this share of its full size is seen edge on: it hides. */
const MINIMUM_PLANE_SHARE = 0.15

/**
 * A rotation arc seen more edge on than this hides: it would lie on the arrows of its plane (the arc around east, seen
 * looking north), out of reach. Turn the camera a little to tilt that way, or use R then X.
 */
const EDGE_ON_SHARE = 0.1

/** Samples of the arc around z (a full circle) and of the arcs around x and y (half circles). */
const FULL_ARC_SAMPLES = 48

const HALF_ARC_SAMPLES = 24

/** What an axis draws: its move arrow, its scale piece, and the tool. */
interface AxisFlags {
  moves: boolean
  scales: boolean
  tool: string
}

const AXIS_NAMES = ['x', 'y', 'z'] as const

/** The two axes each rotation arc runs in, indexed by the axis it turns around. */
const ARC_PAIRS = [
  [1, 2],
  [0, 2],
  [0, 1],
] as const

/** The two axes of each plane square, then the axis it is normal to. */
const PLANE_PAIRS = [
  [0, 1, 2],
  [1, 2, 0],
  [0, 2, 1],
] as const

/** A point `distance` along one axis of the gizmo, in the gizmo's local metres. */
const alongAxis = (basis: GizmoBasis, index: number, distance: number): LocalPoint => {
  const axis = basis.axes[index]!
  const scale = distance * basis.sizeMeters

  return [axis[0] * scale, axis[1] * scale, axis[2] * scale]
}

/** A point `one` along the first axis of a pair and `two` along the second, in the gizmo's local metres. */
const betweenAxes = (basis: GizmoBasis, pair: readonly [number, number, ...number[]], one: number, two: number): LocalPoint => {
  const first = basis.axes[pair[0]]!
  const second = basis.axes[pair[1]]!
  const size = basis.sizeMeters

  return [(first[0] * one + second[0] * two) * size, (first[1] * one + second[1] * two) * size, (first[2] * one + second[2] * two) * size]
}

/** The ring at the gizmo's center that scales all axes together. */
const centerScaleRing = (sizePixels: number, fromCenter: boolean): GizmoPart => {
  const ring: GizmoPart = { handle: 'scale-uniform', kind: 'ring', local: [[0, 0, 0]], color: RING_COLOR, sizePixels, grab: [0, 0, 0] }

  if (fromCenter) ring.fromCenter = true

  return ring
}

/** The shortest distance in pixels from a point to the drawn axes' lines through the center. */
const clearanceFromAxes = (basis: GizmoBasis, screen: Screen): number => {
  const center = basis.centerScreen
  let clearance = Infinity

  for (const axis of basis.axisScreen) {
    const length = Math.hypot(axis.x, axis.y)

    if (length > 1) clearance = Math.min(clearance, Math.abs((screen.x - center.x) * axis.y - (screen.y - center.y) * axis.x) / length)
  }

  return clearance
}

/**
 * The pieces of the select mode's gizmo, and how they are drawn.
 *
 * @internal
 */
export class SelectGizmoParts {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /** The pieces of a gizmo for the current camera and tool (kept per gizmo and tool). */
  gizmoParts(basis: GizmoBasis): GizmoPart[] {
    const cached = this.state.partsCache.get(basis)

    if (cached !== undefined && cached.tool === this.state.gizmo.toolOf(basis)) return cached.parts

    const parts = this.buildGizmoParts(basis)

    this.state.partsCache.set(basis, { tool: this.state.gizmo.toolOf(basis), parts })

    return parts
  }

  /** The screen pixels of a part's points, projected once per gizmo. */
  partScreens(basis: GizmoBasis, part: GizmoPart): Array<Screen | null> {
    part.screens ??= part.local.map(local => this.state.gizmo.gizmoScreen(basis, local))

    return part.screens
  }

  buildGizmoParts(basis: GizmoBasis): GizmoPart[] {
    const parts: GizmoPart[] = []
    const tool = this.state.gizmo.toolOf(basis)
    const moves = this.state.move && (tool === 'all' || tool === 'move')
    const rotates = this.state.rotate && (tool === 'all' || tool === 'rotate')
    const scales = this.state.scale && (tool === 'all' || tool === 'scale')

    if (rotates) this.rotationParts(basis, parts)

    for (const index of [0, 1, 2] as const) this.axisParts(basis, index, parts, { moves, scales: scales && this.state.gizmo.axisShows(basis, index), tool })

    if (moves) this.planeParts(basis, parts)

    if (moves) parts.push({ handle: 'move-free', kind: 'ring', local: [[0, 0, 0]], color: RING_COLOR, sizePixels: CENTER_RING_PIXELS, grab: [0, 0, 0] })
    else if (scales && tool === 'scale') parts.push(centerScaleRing(CENTER_RING_PIXELS, true))

    if (scales) parts.push(centerScaleRing(OUTER_RING_RADIUS * this.state.gizmoSizePixels, false))

    return parts
  }

  /** Around z a full circle; around x and y the half above the plane of x and y, so they stand out of the ground. */
  rotationParts(basis: GizmoBasis, parts: GizmoPart[]): void {
    for (const index of [2, 0, 1] as const) {
      const pair = ARC_PAIRS[index]
      const one = basis.axisScreen[pair[0]]!
      const two = basis.axisScreen[pair[1]]!

      if (Math.abs(one.x * two.y - one.y * two.x) < EDGE_ON_SHARE * this.state.gizmoSizePixels * this.state.gizmoSizePixels) continue

      const full = index === 2
      const samples = full ? FULL_ARC_SAMPLES : HALF_ARC_SAMPLES
      const local: LocalPoint[] = []

      for (let sample = 0; sample <= samples; sample++) {
        const angle = ((full ? 2 : 1) * Math.PI * sample) / samples

        local.push(betweenAxes(basis, pair, Math.cos(angle) * ARC_RADIUS, Math.sin(angle) * ARC_RADIUS))
      }

      const grab = betweenAxes(basis, pair, Math.SQRT1_2 * ARC_RADIUS, Math.SQRT1_2 * ARC_RADIUS)

      parts.push({ handle: `rotate-${AXIS_NAMES[index]}`, kind: 'line', local, color: AXIS_COLORS[index], sizePixels: ARC_WIDTH_PIXELS, grab })
    }
  }

  /** The move arrow (or the knob of an up axis seen from above) and the scale piece of one axis. */
  axisParts(basis: GizmoBasis, index: 0 | 1 | 2, parts: GizmoPart[], flags: AxisFlags): void {
    const { moves, scales, tool } = flags
    const name = AXIS_NAMES[index]
    const color = AXIS_COLORS[index]

    if (basis.hiddenAxes?.includes(index) === true) {
      // Left to the push and pull arrow.
    } else if (moves && this.state.gizmo.axisShows(basis, index)) {
      const line = { handle: `move-${name}` as GizmoHandle, kind: 'line' as const, color, sizePixels: ARROW_WIDTH_PIXELS, arrowhead: true }

      parts.push({ ...line, local: [alongAxis(basis, index, ARROW_START), alongAxis(basis, index, 1)], grab: alongAxis(basis, index, 0.6) })
    } else if (moves && this.state.gizmo.isVertical(basis.axes[index]!)) {
      // Up seen from above: a knob on a stem up the screen.
      parts.push({ handle: `move-${name}`, kind: 'knob', local: [[0, 0, 0]], color, sizePixels: 6, grab: [0, 0, 0] })
    }

    if (!scales) return

    const distance = tool === 'scale' ? 1 : CUBE_DISTANCE

    if (tool === 'scale') {
      parts.push({
        handle: `scale-${name}`,
        kind: 'line',
        local: [alongAxis(basis, index, ARROW_START), alongAxis(basis, index, distance)],
        color,
        sizePixels: 2,
        grab: alongAxis(basis, index, 0.6),
      })
    }

    parts.push({
      handle: `scale-${name}`,
      kind: 'dot',
      local: [alongAxis(basis, index, distance)],
      color,
      sizePixels: CUBE_PIXELS,
      grab: alongAxis(basis, index, distance),
    })
  }

  /** The three squares between pairs of axes that move along a plane, those seen edge on left out. */
  planeParts(basis: GizmoBasis, parts: GizmoPart[]): void {
    const full = (PLANE_FAR - PLANE_NEAR) * this.state.gizmoSizePixels
    const middle = (PLANE_NEAR + PLANE_FAR) / 2

    for (const pair of PLANE_PAIRS) {
      const one = basis.axisScreen[pair[0]]!
      const two = basis.axisScreen[pair[1]]!
      // The square's area on the screen against its full size: edge on, it hides.
      const share = (Math.abs(one.x * two.y - one.y * two.x) * (PLANE_FAR - PLANE_NEAR) ** 2) / (full * full)

      if (share < MINIMUM_PLANE_SHARE) continue

      parts.push({
        handle: `move-${AXIS_NAMES[pair[0]]}${AXIS_NAMES[pair[1]]}` as GizmoHandle,
        kind: 'plane',
        local: [
          betweenAxes(basis, pair, PLANE_NEAR, PLANE_NEAR),
          betweenAxes(basis, pair, PLANE_FAR, PLANE_NEAR),
          betweenAxes(basis, pair, PLANE_FAR, PLANE_FAR),
          betweenAxes(basis, pair, PLANE_NEAR, PLANE_FAR),
        ],
        color: AXIS_COLORS[pair[2]],
        sizePixels: 0,
        grab: betweenAxes(basis, pair, middle, middle),
      })
    }
  }

  /** Where a part is grabbed on the screen (`gizmoHandles`). */
  grabScreen(basis: GizmoBasis, part: GizmoPart): Screen | null {
    const center = basis.centerScreen

    if (part.kind === 'ring') {
      return part.fromCenter === true || part.handle === 'move-free' ? { x: center.x, y: center.y } : { x: center.x + part.sizePixels, y: center.y }
    }

    if (part.kind === 'knob') return { x: center.x, y: center.y - this.state.gizmoSizePixels * 0.85 }

    return part.handle.startsWith('rotate-') ? this.clearestArcPoint(basis, part) : this.state.gizmo.gizmoScreen(basis, part.grab)
  }

  /** An arc's point farthest from the arrows' lines on the screen, clear of them. */
  clearestArcPoint(basis: GizmoBasis, part: GizmoPart): Screen | null {
    let best: Screen | null = null
    let bestClearance = -1

    for (const local of part.local) {
      const screen = this.state.gizmo.gizmoScreen(basis, local)

      if (screen === null) continue

      const clearance = clearanceFromAxes(basis, screen)

      if (clearance > bestClearance) {
        bestClearance = clearance
        best = screen
      }
    }

    return best
  }

  /**
   * Screen positions of the selected feature's gizmo handles, where a press grabs them (for tests and tutorials): one
   * entry per drawn piece, so `scale-uniform` comes twice with the scale tool (the center ring, then the outer ring).
   * Empty without a selected line, polygon or mesh showing its gizmo.
   */
  gizmoHandles(): GizmoHandleOnScreen[] {
    const context = this.state.context

    if (context === null) return []

    for (const id of this.state.selection) {
      const feature = context.store.get(id)
      const basis = feature === undefined ? null : this.state.gizmo.gizmoFor(feature)

      if (basis === null) continue

      const handles: GizmoHandleOnScreen[] = []

      for (const part of this.gizmoParts(basis)) {
        const screen = this.grabScreen(basis, part)

        if (screen !== null) handles.push({ handle: part.handle, x: screen.x, y: screen.y })
      }

      return handles
    }

    return []
  }

  /** Adds a gizmo of a selected feature (as changed so far) to the overlay, `active` highlighted. */
  gizmoOverlay(basis: GizmoBasis | null, content: OverlayContent, active: GizmoHandle | null): void {
    if (basis === null) return

    const geographic = (local: LocalPoint) => basis.frame.toGeographic(local[0], local[1], local[2])

    for (const part of this.gizmoParts(basis)) {
      const color = part.handle === active ? ACTIVE_COLOR : part.color

      if (part.kind === 'line') {
        const points = part.local.map(geographic)

        content.lines.push({
          positions: points.map(point => [point[0], point[1]]),
          heightsMeters: points.map(point => point[2]),
          color,
          widthPixels: part.sizePixels,
          opacity: 1,
          arrowheadPixels: part.arrowhead === true ? ARROWHEAD_PIXELS : undefined,
        })
      } else if (part.kind === 'plane') {
        const points = part.local.map(geographic)

        ;(content.polygons ??= []).push({
          positions: points.map(point => [point[0], point[1]]),
          heightsMeters: points.map(point => point[2]),
          color,
          opacity: part.handle === active ? 0.95 : 0.75,
        })
      } else {
        content.handles.push(this.centerHandle(basis, part, { color, active }, geographic(part.local[0]!)))
      }
    }
  }

  /** The overlay handle of a dot, knob or ring part. */
  centerHandle(basis: GizmoBasis, part: GizmoPart, look: { color: string; active: GizmoHandle | null }, dotPoint: LocalPoint): OverlayHandle {
    const { color, active } = look
    const centerPosition: LongitudeLatitude = [basis.center[0], basis.center[1]]

    if (part.kind === 'dot') {
      return {
        position: [dotPoint[0], dotPoint[1]],
        heightMeters: dotPoint[2],
        shape: 'square',
        radiusPixels: part.sizePixels,
        color,
        outlineColor: OUTLINE_COLOR,
        outlineWidthPixels: 1,
      }
    }

    if (part.kind === 'knob') {
      return {
        position: centerPosition,
        heightMeters: basis.heightMeters,
        radiusPixels: part.sizePixels,
        color,
        outlineColor: color,
        outlineWidthPixels: 0,
        offsetYPixels: -this.state.gizmoSizePixels * 0.85,
        stemWidthPixels: ARROW_WIDTH_PIXELS,
      }
    }

    const outer = part.handle === 'scale-uniform' && part.fromCenter !== true

    return {
      position: centerPosition,
      heightMeters: basis.heightMeters,
      shape: 'ring',
      radiusPixels: part.sizePixels,
      color,
      outlineColor: OUTLINE_COLOR,
      outlineWidthPixels: outer ? 1.5 : 2.5,
      faded: outer && part.handle !== active,
    }
  }
}
