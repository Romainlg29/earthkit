import { translateFeature } from '../../editing.js'
import { distanceToSegment } from '../../geometry/positions.js'
import type { LocalPoint } from '../../localFrame.js'
import { offsetFeature, rotateFeatureAroundAxis, scaleFeature, scaleFeatureAlongAxis } from '../../transform.js'
import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { SelectGizmoParts } from './SelectGizmoParts.js'
import { angleBetween, axisIndex, insideConvex } from './selectHelpers.js'
import { CUBE_DISTANCE, type GizmoBasis, type GizmoPart, MINIMUM_SCALE_FACTOR, type Screen } from './selectShared.js'

/** A gizmo handle under a press. */
interface GizmoHit {
  basis: GizmoBasis
  part: GizmoPart
  /** The press, and the part's point nearest to it (an arc's), in metres from the center. */
  nearest: LocalPoint
}

/** How a drag on a gizmo handle changes the feature, from the pointer's event; null when it cannot. */
type GizmoDragUpdate = (event: DrawPointerEvent) => DrawFeature | null

/** A feature on the terrain stays there (unchanged) unless a move raises it at least this many metres. */
const MINIMUM_LIFT_METERS = 1

/** A rotation arc seen more face on than this (its circle's screen area, in squared arrow lengths) turns with the pointer around the center. */
const FACE_ON_SHARE = 0.25

/**
 * How a press on a gizmo handle finds it, and how dragging it changes the feature.
 *
 * @internal
 */
export abstract class SelectGizmoDrag extends SelectGizmoParts {
  /**
   * The gizmo handle of the selected features under a press, nearest first: a handle takes a press within reach
   * (`hitTolerancePixels`: 10 px with a mouse, 22 with a finger), on the feature or off it; the body takes the presses
   * no handle reaches.
   */
  protected gizmoHandleAt(event: DrawPointerEvent): GizmoHit | null {
    const context = this.context

    if (context === null || this.selection.length === 0) return null

    const pointerX = event.screen.xPixels
    const pointerY = event.screen.yPixels
    const reach = hitTolerancePixels(event.pointerType)
    let best: GizmoHit | null = null
    let bestRank = Infinity

    for (const id of this.selection) {
      const feature = context.store.get(id)
      const basis = feature === undefined ? null : this.gizmoFor(feature)

      if (basis === null) continue

      const center = basis.centerScreen

      for (const part of this.gizmoParts(basis)) {
        let distance = Infinity
        let drawn = 0
        let nearest: LocalPoint = part.grab

        if (part.kind === 'ring') {
          const fromCenter = Math.hypot(pointerX - center.x, pointerY - center.y)
          const centerRing = part.handle === 'move-free' || part.fromCenter === true

          // The center ring takes its inside too; the outer ring only its circle.
          distance = centerRing ? Math.max(0, fromCenter - part.sizePixels) : Math.abs(fromCenter - part.sizePixels)
          drawn = 2
        } else if (part.kind === 'knob') {
          distance = Math.hypot(pointerX - center.x, pointerY - (center.y - this.gizmoSizePixels * 0.85))
          drawn = part.sizePixels
        } else if (part.kind === 'dot') {
          const screen = this.partScreens(basis, part)[0]!

          if (screen !== null) distance = Math.max(Math.abs(pointerX - screen.x), Math.abs(pointerY - screen.y))

          drawn = part.sizePixels + 1
        } else if (part.kind === 'plane') {
          const corners = this.partScreens(basis, part)

          if (corners.every(corner => corner !== null)) {
            const ring = corners as Screen[]

            if (insideConvex(pointerX, pointerY, ring)) distance = 0
            else {
              for (let index = 0; index < ring.length; index++) {
                const corner = ring[index]!
                const next = ring[(index + 1) % ring.length]!

                distance = Math.min(distance, distanceToSegment(pointerX, pointerY, corner.x, corner.y, next.x, next.y))
              }
            }
          }
        } else {
          let previous: Screen | null = null
          const screens = this.partScreens(basis, part)

          for (let index = 0; index < part.local.length; index++) {
            const screen = screens[index]!

            if (screen !== null && previous !== null) {
              const segment = distanceToSegment(pointerX, pointerY, previous.x, previous.y, screen.x, screen.y)

              if (segment < distance) {
                distance = segment
                // The nearer end of the nearest piece: where an arc is grabbed.
                nearest =
                  Math.hypot(pointerX - screen.x, pointerY - screen.y) < Math.hypot(pointerX - previous.x, pointerY - previous.y)
                    ? part.local[index]!
                    : part.local[index - 1]!
              }
            }

            previous = screen
          }

          drawn = part.sizePixels / 2 + (part.arrowhead === true ? 1 : 0)
        }

        const tolerance = Math.max(drawn, reach)

        if (distance > tolerance) continue

        // Small pieces win ties over the lines they sit on (a cube on its shaft, a plane square across an arc).
        // Arrows win over the arcs that cross them.
        const rank =
          distance - (part.kind === 'dot' || part.kind === 'knob' ? 3 : part.kind === 'plane' || part.kind === 'ring' || part.arrowhead === true ? 1 : 0)

        if (rank < bestRank) {
          bestRank = rank
          best = { basis, part, nearest }
        }
      }
    }

    return best
  }

  /** The feature moved on the ground (level, at its altitude) so that its center is under screen pixels `x`, `y`. */
  protected freeMove(basis: GizmoBasis, x: number, y: number): DrawFeature | null {
    const target = this.positionUnderPointer(x, y, basis.heightMeters, basis.center)

    if (target === null) return null

    if (basis.moveElements === undefined) return translateFeature(basis.feature, basis.center, target)

    const [east, north] = basis.frame.toLocal(target[0], target[1], basis.heightMeters)

    return this.moveBy(basis, [east, north, 0])
  }

  /** The feature moved `meters` along a gizmo axis; one on the terrain stays there unless raised a metre. */
  protected moveAlong(basis: GizmoBasis, index: number, meters: number): DrawFeature {
    const axis = basis.axes[index]!

    return this.moveBy(basis, [axis[0] * meters, axis[1] * meters, axis[2] * meters])
  }

  protected moveBy(basis: GizmoBasis, offset: LocalPoint): DrawFeature {
    const up = basis.onTerrain && Math.abs(offset[2]) < MINIMUM_LIFT_METERS ? 0 : offset[2]

    if (offset[0] === 0 && offset[1] === 0 && up === 0) return basis.feature

    if (basis.moveElements !== undefined) return basis.moveElements([offset[0], offset[1], up])

    return offsetFeature(basis.feature, [offset[0], offset[1], up], basis.ground)
  }

  /** The feature turned `angleDegrees` (right-handed) around a gizmo axis through its center, snapped with Shift. */
  protected turn(basis: GizmoBasis, index: number, angleDegrees: number, shiftKey: boolean): DrawFeature {
    const angle = this.snapping && shiftKey && this.snapDegrees > 0 ? Math.round(angleDegrees / this.snapDegrees) * this.snapDegrees : angleDegrees

    return rotateFeatureAroundAxis(basis.feature, [basis.center[0], basis.center[1], basis.heightMeters], basis.axes[index]!, angle, basis.ground)
  }

  /**
   * The feature scaled along a gizmo axis through its center. Along up it scales from its base, so it stays standing
   * where it is; a feature on the terrain has no height to scale.
   */
  protected scaleAlong(basis: GizmoBasis, index: number, factor: number): DrawFeature {
    const axis = basis.axes[index]!
    const vertical = this.isVertical(axis)

    if (basis.onTerrain && Math.abs(axis[2]) > 1e-9) return basis.feature

    const pivotHeight = vertical ? basis.baseMeters : basis.heightMeters

    return scaleFeatureAlongAxis(basis.feature, [basis.center[0], basis.center[1], pivotHeight], axis, factor, basis.ground)
  }

  /** The feature scaled uniformly around its center (a mesh from its base, `scaleFeature`). */
  protected scaleUniformly(basis: GizmoBasis, factor: number): DrawFeature {
    return scaleFeature(basis.feature, basis.center, factor)
  }

  /**
   * The sign that turns a turn of the pointer around the gizmo's center on the screen (clockwise positive, y down) into
   * a right-handed turn around an axis: negative when the axis points at the camera.
   */
  protected screenTurnSign(basis: GizmoBasis, index: number): number {
    const [first, second] = index === 0 ? [1, 2] : index === 1 ? [2, 0] : [0, 1]
    const a = basis.axisScreen[first]!
    const b = basis.axisScreen[second]!
    const cross = a.x * b.y - a.y * b.x
    // An axis turned towards the camera makes the gizmo left-handed: the other two then cross to minus this one.
    const [x, y, z] = basis.axes
    const handedness = x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]) < 0 ? -1 : 1

    // Edge on, either way: the up axis seen level turns as from above.
    return (cross > 0 ? 1 : -1) * handedness
  }

  /** How a drag on a gizmo handle changes the feature, from the press. Null when it cannot start here. */
  protected gizmoUpdate(hit: GizmoHit, press: DrawPointerEvent): GizmoDragUpdate | null {
    const handle = hit.part.handle

    if (handle === 'move-free') return this.gizmoFreeMoveUpdate(hit, press)

    if (handle === 'move-x' || handle === 'move-y' || handle === 'move-z') return this.gizmoAxisMoveUpdate(hit, press, axisIndex(handle[5]!))

    if (handle === 'move-xy' || handle === 'move-yz' || handle === 'move-xz') {
      return this.gizmoPlaneMoveUpdate(hit, press, axisIndex(handle[5]!), axisIndex(handle[6]!))
    }

    if (handle === 'rotate-x' || handle === 'rotate-y' || handle === 'rotate-z') return this.gizmoRotateUpdate(hit, press, axisIndex(handle[7]!))

    if (handle === 'scale-x' || handle === 'scale-y' || handle === 'scale-z') return this.gizmoAxisScaleUpdate(hit, press, axisIndex(handle[6]!))

    return this.gizmoUniformScaleUpdate(hit, press)
  }

  /** The center ring (or a level plane): the center follows the pointer, on the ground. */
  protected gizmoFreeMoveUpdate({ basis }: GizmoHit, press: DrawPointerEvent): GizmoDragUpdate {
    const offsetX = basis.centerScreen.x - press.screen.xPixels
    const offsetY = basis.centerScreen.y - press.screen.yPixels

    return event => this.freeMove(basis, event.screen.xPixels + offsetX, event.screen.yPixels + offsetY)
  }

  /** An axis's arrow: along the axis by the pointer's travel along it on the screen. */
  protected gizmoAxisMoveUpdate({ basis }: GizmoHit, press: DrawPointerEvent, axis: number): GizmoDragUpdate | null {
    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels
    const along = this.axisScreen(basis, axis)

    if (along === null) return null

    const lengthSquared = along.x * along.x + along.y * along.y

    return event =>
      this.moveAlong(basis, axis, (((event.screen.xPixels - pressX) * along.x + (event.screen.yPixels - pressY) * along.y) / lengthSquared) * basis.sizeMeters)
  }

  /** A plane's square, between axes `first` and `second`. */
  protected gizmoPlaneMoveUpdate(hit: GizmoHit, press: DrawPointerEvent, first: number, second: number): GizmoDragUpdate | null {
    const { basis } = hit
    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels
    const one = basis.axes[first]!
    const two = basis.axes[second]!

    // Level: on the ground, the center under the pointer.
    if (Math.abs(one[2]) < 1e-9 && Math.abs(two[2]) < 1e-9) return this.gizmoFreeMoveUpdate(hit, press)

    // Else across the plane as it lies on the screen.
    const a = basis.axisScreen[first]!
    const b = basis.axisScreen[second]!
    const determinant = a.x * b.y - a.y * b.x

    if (Math.abs(determinant) < 1e-6) return null

    return event => {
      const deltaX = event.screen.xPixels - pressX
      const deltaY = event.screen.yPixels - pressY
      const alongOne = ((deltaX * b.y - deltaY * b.x) / determinant) * basis.sizeMeters
      const alongTwo = ((a.x * deltaY - a.y * deltaX) / determinant) * basis.sizeMeters

      return this.moveBy(basis, [one[0] * alongOne + two[0] * alongTwo, one[1] * alongOne + two[1] * alongTwo, one[2] * alongOne + two[2] * alongTwo])
    }
  }

  /** A rotation ring around `axis`: around the center when seen face on, else along the arc where it was grabbed. */
  protected gizmoRotateUpdate(hit: GizmoHit, press: DrawPointerEvent, axis: number): GizmoDragUpdate | null {
    const { basis } = hit
    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels
    const center = basis.centerScreen
    const [first, second] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1]
    const a = basis.axisScreen[first]!
    const b = basis.axisScreen[second]!
    const faceOn = Math.abs(a.x * b.y - a.y * b.x) / (this.gizmoSizePixels * this.gizmoSizePixels)
    const startX = pressX - center.x
    const startY = pressY - center.y

    if (faceOn > FACE_ON_SHARE && Math.hypot(startX, startY) > 4) {
      // Seen face on: the pointer turns around the center (whole turns too).
      const sign = this.screenTurnSign(basis, axis)
      let previousX = startX
      let previousY = startY
      let total = 0

      return event => {
        const x = event.screen.xPixels - center.x
        const y = event.screen.yPixels - center.y

        if (Math.hypot(x, y) > 1) {
          total += angleBetween(previousX, previousY, x, y)
          previousX = x
          previousY = y
        }

        return this.turn(basis, axis, (sign * total * 180) / Math.PI, event.originalEvent?.shiftKey)
      }
    }

    // Seen edge on: dragging along the arc where it was grabbed, as it lies on the screen.
    const rotationAxis = basis.axes[axis]!
    const grabbed = hit.nearest
    const tangent: LocalPoint = [
      rotationAxis[1] * grabbed[2] - rotationAxis[2] * grabbed[1],
      rotationAxis[2] * grabbed[0] - rotationAxis[0] * grabbed[2],
      rotationAxis[0] * grabbed[1] - rotationAxis[1] * grabbed[0],
    ]
    const step = 0.01
    const from = this.gizmoScreen(basis, grabbed)
    const to = this.gizmoScreen(basis, [grabbed[0] + tangent[0] * step, grabbed[1] + tangent[1] * step, grabbed[2] + tangent[2] * step])

    if (from === null || to === null) return null

    const perRadianX = (to.x - from.x) / step
    const perRadianY = (to.y - from.y) / step
    const lengthSquared = perRadianX * perRadianX + perRadianY * perRadianY

    if (lengthSquared < 1) return null

    return event => {
      const radians = ((event.screen.xPixels - pressX) * perRadianX + (event.screen.yPixels - pressY) * perRadianY) / lengthSquared

      return this.turn(basis, axis, (radians * 180) / Math.PI, event.originalEvent?.shiftKey)
    }
  }

  /** An axis's cube (or shaft): scales along the axis, the cube moving by the pointer's travel. */
  protected gizmoAxisScaleUpdate({ basis, part }: GizmoHit, press: DrawPointerEvent, axis: number): GizmoDragUpdate | null {
    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels
    const along = this.axisScreen(basis, axis)

    if (along === null) return null

    const lengthSquared = along.x * along.x + along.y * along.y
    // Metres from the center to where it was grabbed: the cube (or its shaft) moves by the pointer's travel.
    const reach = (part.kind === 'dot' ? (this.tool === 'scale' ? 1 : CUBE_DISTANCE) : 0.6) * basis.sizeMeters

    return event => {
      const travel = (((event.screen.xPixels - pressX) * along.x + (event.screen.yPixels - pressY) * along.y) / lengthSquared) * basis.sizeMeters

      return this.scaleAlong(basis, axis, Math.max(MINIMUM_SCALE_FACTOR, (reach + travel) / reach))
    }
  }

  /** Uniform: the outer ring by the pointer's distance from the center; the center ring by its travel right and up. */
  protected gizmoUniformScaleUpdate({ basis, part }: GizmoHit, press: DrawPointerEvent): GizmoDragUpdate | null {
    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels
    const center = basis.centerScreen

    if (part.fromCenter === true) {
      return event =>
        this.scaleUniformly(
          basis,
          Math.max(MINIMUM_SCALE_FACTOR, 1 + (event.screen.xPixels - pressX - (event.screen.yPixels - pressY)) / 2 / this.gizmoSizePixels),
        )
    }

    const startDistance = Math.hypot(pressX - center.x, pressY - center.y)

    if (startDistance < 1) return null

    return event =>
      this.scaleUniformly(basis, Math.max(MINIMUM_SCALE_FACTOR, Math.hypot(event.screen.xPixels - center.x, event.screen.yPixels - center.y) / startDistance))
  }
}
