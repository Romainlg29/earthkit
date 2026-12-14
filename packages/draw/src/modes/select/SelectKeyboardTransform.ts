import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { angleBetween } from './selectHelpers.js'
import { type KeyboardTransform, MINIMUM_SCALE_FACTOR, type TransformKind } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/**
 * Moves, turns and scales started from the keyboard (G, R, S), following the pointer.
 *
 * @internal
 */
export class SelectKeyboardTransform {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /** The keyboard transform in progress (G, R, S), or null. */
  get transforming(): TransformKind | null {
    return this.state.keyboardTransform?.kind ?? null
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
    const context = this.state.context

    if (context === null || this.state.drag !== null || (this.state.vertexEditing && kind !== 'move')) return false

    const feature = this.state.vertexEditing
      ? this.state.elements.elementEditedFeature()
      : this.state.selection.map(id => context.store.get(id)).find(each => each !== undefined && this.state.mode.showsGizmo(each))

    if (feature === undefined || feature === null) return false

    const basis = this.state.gizmo.gizmoFor(feature)

    if (basis === null) return false

    // Without a mouse over the map yet, from a gizmo's length to the right of the center.
    const start = this.state.lastPointer ?? { x: basis.centerScreen.x + this.state.gizmoSizePixels, y: basis.centerScreen.y }
    const grabOffset = { x: basis.centerScreen.x - start.x, y: basis.centerScreen.y - start.y }

    this.state.keyboardTransform = {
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

  updateKeyboardTransform(event: DrawPointerEvent): void {
    const transform = this.state.keyboardTransform

    if (transform === null) return

    this.state.notePointer(event)
    this.state.keyboardTransform = {
      ...transform,
      pointer: { x: event.screen.xPixels, y: event.screen.yPixels },
      shiftKey: Boolean(event.originalEvent?.shiftKey),
    }
    this.refreshKeyboardTransform()
  }

  /** Recomputes the keyboard transform's feature from the pointer, its kind and its axis. */
  refreshKeyboardTransform(): void {
    const transform = this.state.keyboardTransform
    const context = this.state.context

    if (transform === null || context === null) return

    if (context.store.get(transform.base.id) !== transform.base) {
      this.cancelKeyboardTransform()

      return
    }

    const feature = this.keyboardFeature(transform)

    // A locked move or scale that cannot be computed (over the horizon) shows and commits the feature unchanged.
    this.state.keyboardTransform = {
      ...transform,
      view: context.viewVersion?.(),
      feature: feature ?? (transform.axis === null ? transform.feature : transform.base),
    }
    context.changed()
  }

  /** The keyboard transform's feature for the pointer, on the current view; null when it cannot be computed. */
  keyboardFeature(transform: KeyboardTransform): DrawFeature | null {
    const { start, pointer, axis } = transform
    // On the current view: the camera may have zoomed since it started.
    const basis = this.state.gizmo.gizmoFor(transform.base) ?? transform.basis
    const center = basis.centerScreen
    const deltaX = pointer.x - start.x
    const deltaY = pointer.y - start.y

    if (transform.kind === 'move') {
      if (axis === null) return this.state.gizmoDrag.freeMove(basis, pointer.x + transform.grabOffset.x, pointer.y + transform.grabOffset.y)

      const along = this.state.gizmo.axisScreen(basis, axis)

      return along === null
        ? null
        : this.state.gizmoDrag.moveAlong(basis, axis, ((deltaX * along.x + deltaY * along.y) / (along.x * along.x + along.y * along.y)) * basis.sizeMeters)
    }

    if (transform.kind === 'rotate') {
      const rotationAxis = axis ?? 2
      const turn = angleBetween(start.x - center.x, start.y - center.y, pointer.x - center.x, pointer.y - center.y)

      return this.state.gizmoDrag.turn(
        basis,
        rotationAxis,
        (this.state.gizmoDrag.screenTurnSign(basis, rotationAxis) * turn * 180) / Math.PI,
        transform.shiftKey,
      )
    }

    const factor = Math.max(
      MINIMUM_SCALE_FACTOR,
      Math.hypot(pointer.x - center.x, pointer.y - center.y) / Math.max(10, Math.hypot(start.x - center.x, start.y - center.y)),
    )

    return axis === null ? this.state.gizmoDrag.scaleUniformly(basis, factor) : this.state.gizmoDrag.scaleAlong(basis, axis, factor)
  }

  confirmKeyboardTransform(): void {
    const transform = this.state.keyboardTransform
    const context = this.state.context

    this.state.keyboardTransform = null
    if (transform === null || context === null) return

    const original = context.store.get(transform.base.id)

    if (original !== transform.base) {
      context.changed()

      return
    }

    this.state.editing.commitEdit(original, transform.feature)
    this.state.editing.carryPicked(original)
  }

  cancelKeyboardTransform(): void {
    if (this.state.keyboardTransform === null) return

    this.state.keyboardTransform = null
    this.state.context?.changed()
  }
}
