import type { LocalPoint } from '../../localFrame.js'
import type { OverlayContent } from '../../render/LiveOverlay.js'
import type { LongitudeLatitude } from '../../types.js'
import { SelectGizmoBasis } from './SelectGizmoBasis.js'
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

/**
 * The pieces of the select mode's gizmo, and how they are drawn.
 *
 * @internal
 */
export abstract class SelectGizmoParts extends SelectGizmoBasis {
  /** The pieces of a gizmo for the current camera and tool (kept per gizmo and tool). */
  protected gizmoParts(basis: GizmoBasis): GizmoPart[] {
    const cached = this.partsCache.get(basis)

    if (cached !== undefined && cached.tool === this.toolOf(basis)) return cached.parts

    const parts = this.buildGizmoParts(basis)

    this.partsCache.set(basis, { tool: this.toolOf(basis), parts })

    return parts
  }

  /** The screen pixels of a part's points, projected once per gizmo. */
  protected partScreens(basis: GizmoBasis, part: GizmoPart): Array<Screen | null> {
    part.screens ??= part.local.map(local => this.gizmoScreen(basis, local))

    return part.screens
  }

  protected buildGizmoParts(basis: GizmoBasis): GizmoPart[] {
    const parts: GizmoPart[] = []
    const { axes, sizeMeters } = basis
    const tool = this.toolOf(basis)
    const moves = this.move && (tool === 'all' || tool === 'move')
    const rotates = this.rotate && (tool === 'all' || tool === 'rotate')
    const scales = this.scale && (tool === 'all' || tool === 'scale')
    const at = (index: number, distance: number): LocalPoint => {
      const axis = axes[index]!

      return [axis[0] * distance * sizeMeters, axis[1] * distance * sizeMeters, axis[2] * distance * sizeMeters]
    }
    const combine = (first: number, a: number, second: number, b: number): LocalPoint => {
      const one = axes[first]!
      const two = axes[second]!

      return [(one[0] * a + two[0] * b) * sizeMeters, (one[1] * a + two[1] * b) * sizeMeters, (one[2] * a + two[2] * b) * sizeMeters]
    }
    const names = ['x', 'y', 'z'] as const

    if (rotates) {
      // Around z a full circle; around x and y the half above the plane of x and y, so they stand out of the ground.
      for (const index of [2, 0, 1] as const) {
        const [first, second] = index === 2 ? [0, 1] : index === 0 ? [1, 2] : [0, 2]
        const a = basis.axisScreen[first]!
        const b = basis.axisScreen[second]!

        if (Math.abs(a.x * b.y - a.y * b.x) < EDGE_ON_SHARE * this.gizmoSizePixels * this.gizmoSizePixels) continue

        const full = index === 2
        const samples = full ? FULL_ARC_SAMPLES : HALF_ARC_SAMPLES
        const local: LocalPoint[] = []

        for (let sample = 0; sample <= samples; sample++) {
          const angle = ((full ? 2 : 1) * Math.PI * sample) / samples

          local.push(combine(first, Math.cos(angle) * ARC_RADIUS, second, Math.sin(angle) * ARC_RADIUS))
        }

        const grab = combine(first, Math.SQRT1_2 * ARC_RADIUS, second, Math.SQRT1_2 * ARC_RADIUS)

        parts.push({ handle: `rotate-${names[index]}`, kind: 'line', local, color: AXIS_COLORS[index], sizePixels: ARC_WIDTH_PIXELS, grab })
      }
    }

    for (const index of [0, 1, 2] as const) {
      const shows = this.axisShows(basis, index)

      if (basis.hiddenAxes?.includes(index) === true) {
        // Left to the push and pull arrow.
      } else if (moves && shows) {
        parts.push({
          handle: `move-${names[index]}`,
          kind: 'line',
          local: [at(index, ARROW_START), at(index, 1)],
          color: AXIS_COLORS[index],
          sizePixels: ARROW_WIDTH_PIXELS,
          arrowhead: true,
          grab: at(index, 0.6),
        })
      } else if (moves && this.isVertical(axes[index]!)) {
        // Up seen from above: a knob on a stem up the screen.
        parts.push({ handle: `move-${names[index]}`, kind: 'knob', local: [[0, 0, 0]], color: AXIS_COLORS[index], sizePixels: 6, grab: [0, 0, 0] })
      }

      if (scales && shows) {
        const distance = tool === 'scale' ? 1 : CUBE_DISTANCE

        if (tool === 'scale') {
          parts.push({
            handle: `scale-${names[index]}`,
            kind: 'line',
            local: [at(index, ARROW_START), at(index, distance)],
            color: AXIS_COLORS[index],
            sizePixels: 2,
            grab: at(index, 0.6),
          })
        }

        parts.push({
          handle: `scale-${names[index]}`,
          kind: 'dot',
          local: [at(index, distance)],
          color: AXIS_COLORS[index],
          sizePixels: CUBE_PIXELS,
          grab: at(index, distance),
        })
      }
    }

    if (moves) {
      const full = (PLANE_FAR - PLANE_NEAR) * this.gizmoSizePixels

      for (const [first, second, normal] of [
        [0, 1, 2],
        [1, 2, 0],
        [0, 2, 1],
      ] as const) {
        const a = basis.axisScreen[first]!
        const b = basis.axisScreen[second]!
        // The square's area on the screen against its full size: edge on, it hides.
        const share = (Math.abs(a.x * b.y - a.y * b.x) * (PLANE_FAR - PLANE_NEAR) ** 2) / (full * full)

        if (share < MINIMUM_PLANE_SHARE) continue

        const handle = `move-${names[first]}${names[second]}` as GizmoHandle
        const middle = (PLANE_NEAR + PLANE_FAR) / 2

        parts.push({
          handle,
          kind: 'plane',
          local: [
            combine(first, PLANE_NEAR, second, PLANE_NEAR),
            combine(first, PLANE_FAR, second, PLANE_NEAR),
            combine(first, PLANE_FAR, second, PLANE_FAR),
            combine(first, PLANE_NEAR, second, PLANE_FAR),
          ],
          color: AXIS_COLORS[normal],
          sizePixels: 0,
          grab: combine(first, middle, second, middle),
        })
      }
    }

    if (moves) parts.push({ handle: 'move-free', kind: 'ring', local: [[0, 0, 0]], color: RING_COLOR, sizePixels: CENTER_RING_PIXELS, grab: [0, 0, 0] })
    else if (scales && tool === 'scale') {
      parts.push({
        handle: 'scale-uniform',
        kind: 'ring',
        local: [[0, 0, 0]],
        color: RING_COLOR,
        sizePixels: CENTER_RING_PIXELS,
        grab: [0, 0, 0],
        fromCenter: true,
      })
    }

    if (scales) {
      parts.push({
        handle: 'scale-uniform',
        kind: 'ring',
        local: [[0, 0, 0]],
        color: RING_COLOR,
        sizePixels: OUTER_RING_RADIUS * this.gizmoSizePixels,
        grab: [0, 0, 0],
      })
    }

    return parts
  }

  /** Where a part is grabbed on the screen (`gizmoHandles`). */
  protected grabScreen(basis: GizmoBasis, part: GizmoPart): Screen | null {
    const center = basis.centerScreen

    if (part.kind === 'ring') {
      return part.fromCenter === true || part.handle === 'move-free' ? { x: center.x, y: center.y } : { x: center.x + part.sizePixels, y: center.y }
    }

    if (part.kind === 'knob') return { x: center.x, y: center.y - this.gizmoSizePixels * 0.85 }

    if (part.handle.startsWith('rotate-')) {
      // An arc: its point farthest from the arrows' lines on the screen, clear of them.
      let best: Screen | null = null
      let bestClearance = -1

      for (const local of part.local) {
        const screen = this.gizmoScreen(basis, local)

        if (screen === null) continue

        let clearance = Infinity

        for (const axis of basis.axisScreen) {
          const length = Math.hypot(axis.x, axis.y)

          if (length > 1) clearance = Math.min(clearance, Math.abs((screen.x - center.x) * axis.y - (screen.y - center.y) * axis.x) / length)
        }

        if (clearance > bestClearance) {
          bestClearance = clearance
          best = screen
        }
      }

      return best
    }

    return this.gizmoScreen(basis, part.grab)
  }

  /**
   * Screen positions of the selected feature's gizmo handles, where a press grabs them (for tests and tutorials): one
   * entry per drawn piece, so `scale-uniform` comes twice with the scale tool (the center ring, then the outer ring).
   * Empty without a selected line, polygon or mesh showing its gizmo.
   */
  gizmoHandles(): GizmoHandleOnScreen[] {
    const context = this.context

    if (context === null) return []

    for (const id of this.selection) {
      const feature = context.store.get(id)
      const basis = feature === undefined ? null : this.gizmoFor(feature)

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
  protected gizmoOverlay(basis: GizmoBasis | null, content: OverlayContent, active: GizmoHandle | null): void {
    if (basis === null) return

    const geographic = (local: LocalPoint) => basis.frame.toGeographic(local[0], local[1], local[2])
    const centerPosition: LongitudeLatitude = [basis.center[0], basis.center[1]]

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
      } else if (part.kind === 'dot') {
        const [longitude, latitude, height] = geographic(part.local[0]!)

        content.handles.push({
          position: [longitude, latitude],
          heightMeters: height,
          shape: 'square',
          radiusPixels: part.sizePixels,
          color,
          outlineColor: OUTLINE_COLOR,
          outlineWidthPixels: 1,
        })
      } else if (part.kind === 'knob') {
        content.handles.push({
          position: centerPosition,
          heightMeters: basis.heightMeters,
          radiusPixels: part.sizePixels,
          color,
          outlineColor: color,
          outlineWidthPixels: 0,
          offsetYPixels: -this.gizmoSizePixels * 0.85,
          stemWidthPixels: ARROW_WIDTH_PIXELS,
        })
      } else {
        const outer = part.handle === 'scale-uniform' && part.fromCenter !== true

        content.handles.push({
          position: centerPosition,
          heightMeters: basis.heightMeters,
          shape: 'ring',
          radiusPixels: part.sizePixels,
          color,
          outlineColor: OUTLINE_COLOR,
          outlineWidthPixels: outer ? 1.5 : 2.5,
          faded: outer && part.handle !== active,
        })
      }
    }
  }
}
