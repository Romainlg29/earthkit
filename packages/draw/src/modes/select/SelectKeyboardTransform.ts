import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { SelectArrows } from './SelectArrows.js'
import { angleBetween } from './selectHelpers.js'
import { type KeyboardTransform, MINIMUM_SCALE_FACTOR, type TransformKind } from './selectShared.js'

/**
 * Moves, turns and scales started from the keyboard (G, R, S), following the pointer.
 *
 * @internal
 */
export abstract class SelectKeyboardTransform extends SelectArrows {
  /** The keyboard transform in progress (G, R, S), or null. */
  get transforming(): TransformKind | null {
    return this.keyboardTransform?.kind ?? null
  }

  /**
   * Starts moving, turning or scaling the selected feature under the pointer, as G, R and S do with the `keyboard`
   * option: it follows the mouse with no press; a click or Enter confirms, Escape or a right click cancels, X, Y and Z
   * lock it to an axis of the gizmo (east, north, up in world space). Without an axis a move stays on the ground, a turn
   * goes around up and a scale is uniform, all from the pointer's distance to the center. In edit mode, a move takes
   * only the picked elements (turns and scales do not start there). Returns false when nothing can start (no selected
   * line, polygon or mesh, nothing picked in edit mode, a drag in progress).
   */
  startTransform(kind: TransformKind): boolean {
    const context = this.context

    if (context === null || this.drag !== null || (this.vertexEditing && kind !== 'move')) return false

    const feature = this.vertexEditing
      ? this.elementEditedFeature()
      : this.selection.map(id => context.store.get(id)).find(each => each !== undefined && this.showsGizmo(each))

    if (feature === undefined || feature === null) return false

    const basis = this.gizmoFor(feature)

    if (basis === null) return false

    // Without a mouse over the map yet, from a gizmo's length to the right of the center.
    const start = this.lastPointer ?? { x: basis.centerScreen.x + this.gizmoSizePixels, y: basis.centerScreen.y }
    const grabOffset = { x: basis.centerScreen.x - start.x, y: basis.centerScreen.y - start.y }

    this.keyboardTransform = {
      kind,
      axis: null,
      base: feature,
      feature,
      basis,
      start,
      grabOffset,
      view: context.viewVersion?.(),
      pointer: start,
      shiftKey: false,
    }
    context.changed()

    return true
  }

  protected updateKeyboardTransform(event: DrawPointerEvent): void {
    const transform = this.keyboardTransform

    if (transform === null) return

    this.notePointer(event)
    this.keyboardTransform = { ...transform, pointer: { x: event.screen.xPixels, y: event.screen.yPixels }, shiftKey: Boolean(event.originalEvent?.shiftKey) }
    this.refreshKeyboardTransform()
  }

  /** Recomputes the keyboard transform's feature from the pointer, its kind and its axis. */
  protected refreshKeyboardTransform(): void {
    const transform = this.keyboardTransform
    const context = this.context

    if (transform === null || context === null) return

    if (context.store.get(transform.base.id) !== transform.base) {
      this.cancelKeyboardTransform()

      return
    }

    const feature = this.keyboardFeature(transform)

    // A locked move or scale that cannot be computed (over the horizon) shows and commits the feature unchanged.
    this.keyboardTransform = { ...transform, view: context.viewVersion?.(), feature: feature ?? (transform.axis === null ? transform.feature : transform.base) }
    context.changed()
  }

  /** The keyboard transform's feature for the pointer, on the current view; null when it cannot be computed. */
  protected keyboardFeature(transform: KeyboardTransform): DrawFeature | null {
    const { start, pointer, axis } = transform
    // On the current view: the camera may have zoomed since it started.
    const basis = this.gizmoFor(transform.base) ?? transform.basis
    const center = basis.centerScreen
    const deltaX = pointer.x - start.x
    const deltaY = pointer.y - start.y

    if (transform.kind === 'move') {
      if (axis === null) return this.freeMove(basis, pointer.x + transform.grabOffset.x, pointer.y + transform.grabOffset.y)

      const along = this.axisScreen(basis, axis)

      return along === null
        ? null
        : this.moveAlong(basis, axis, ((deltaX * along.x + deltaY * along.y) / (along.x * along.x + along.y * along.y)) * basis.sizeMeters)
    }

    if (transform.kind === 'rotate') {
      const rotationAxis = axis ?? 2
      const turn = angleBetween(start.x - center.x, start.y - center.y, pointer.x - center.x, pointer.y - center.y)

      return this.turn(basis, rotationAxis, (this.screenTurnSign(basis, rotationAxis) * turn * 180) / Math.PI, transform.shiftKey)
    }

    const factor = Math.max(
      MINIMUM_SCALE_FACTOR,
      Math.hypot(pointer.x - center.x, pointer.y - center.y) / Math.max(10, Math.hypot(start.x - center.x, start.y - center.y)),
    )

    return axis === null ? this.scaleUniformly(basis, factor) : this.scaleAlong(basis, axis, factor)
  }

  protected confirmKeyboardTransform(): void {
    const transform = this.keyboardTransform
    const context = this.context

    this.keyboardTransform = null
    if (transform === null || context === null) return

    const original = context.store.get(transform.base.id)

    if (original !== transform.base) {
      context.changed()

      return
    }

    this.commitEdit(original, transform.feature)
    this.carryPicked(original)
  }

  protected cancelKeyboardTransform(): void {
    if (this.keyboardTransform === null) return

    this.keyboardTransform = null
    this.context?.changed()
  }
}
