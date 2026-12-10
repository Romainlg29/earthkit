import type { DrawFeature } from '../types.js'
import { type DrawModeContext, type DrawModeStatus, IDLE_STATUS, NO_FEATURE_IDS } from './DrawMode.js'
import { SelectPointer } from './select/SelectPointer.js'
import { ELEMENT_MODES, type KeyboardTransform, type TransformKind } from './select/selectShared.js'

/** The transform a G, R or S key starts. */
const transformKindOf = (key: string): TransformKind => (key === 'g' ? 'move' : key === 'r' ? 'rotate' : 'scale')

export {
  ELEMENT_MODES,
  GIZMO_SPACES,
  GIZMO_TOOLS,
  type ElementMode,
  type FeatureElements,
  type GizmoBasis,
  type GizmoHandle,
  type GizmoHandleOnScreen,
  type GizmoSpace,
  type GizmoTool,
  type PickedElement,
  type SelectDrag,
  type SelectModeOptions,
  type TransformKind,
} from './select/selectShared.js'

/**
 * Selects and edits finished features: a tap selects, a selected line, polygon or mesh shows a gizmo to move, turn and
 * scale it, and a second tap enters edit mode for its vertices, edges or faces. Every edit fires `update` once, on
 * release. The full behaviour is in docs/spike/SPIKE.md, "The select mode's gestures".
 *
 * @example
 * ```ts
 * import { Draw, StaticMode, PolygonMode, SelectMode } from '@earthkit/draw'
 * const draw = new Draw({ modes: [new StaticMode(), new PolygonMode(), new SelectMode({ snapping: true, gizmoSizePixels: 96 })] })
 * draw.setMode('select')
 * ```
 */
export class SelectMode extends SelectPointer {
  override enter(context: DrawModeContext): void {
    super.enter(context)
    context.setCursor(null)
    // Changes made elsewhere (addFeatures, clear, another tool) end what was picked and what undo would restore.
    this.unsubscribeStore = context.store.subscribe(() => {
      if (this.committing) return

      this.undoStack.length = 0
      if (this.picked !== null && context.store.get(this.picked.feature.id) !== this.picked.feature) this.picked = null

      // The feature may have fewer vertices now: what was under the mouse is found again on the next move.
      this.hoveredElement = null
      this.hoveredArrow = false
      if (this.keyboardTransform !== null && context.store.get(this.keyboardTransform.base.id) !== this.keyboardTransform.base) this.keyboardTransform = null
    })
  }

  override exit(): void {
    this.drag = null
    this.pressStart = null
    this.keyboardTransform = null
    this.hoveredHandle = null
    this.hoveredElement = null
    this.hoveredArrow = false
    this.setSelection([])
    this.unsubscribeStore?.()
    this.unsubscribeStore = null
    this.undoStack.length = 0
    this.hitInputCache = null
    super.exit()
  }

  override selectedFeatureIds(): readonly string[] {
    // Features removed elsewhere leave the selection.
    const store = this.context?.store

    if (store !== undefined && this.selection.some(id => !store.has(id))) {
      const remaining = this.selection.filter(id => store.has(id))

      this.selection = remaining.length === 0 ? NO_FEATURE_IDS : remaining
      if (this.picked !== null && !store.has(this.picked.feature.id)) this.picked = null

      this.hoveredElement = null
      this.hoveredArrow = false
      if (remaining.length === 0) {
        this.vertexEditing = false
        this.context?.releaseDoubleClickZoom()
      }
    }

    return this.selection
  }

  override setSelection(ids: readonly string[]): boolean {
    const store = this.context?.store
    const next = store === undefined ? [...ids] : ids.filter(id => store.has(id))
    const same = next.length === this.selection.length && next.every((id, index) => id === this.selection[index])

    // While something is selected, a double tap enters edit mode rather than zooming, even on presses nobody takes
    // (`moveFeatures: false`). The first tap selects, so the hold is in place before the second press.
    if (next.length > 0) this.context?.holdDoubleClickZoom()
    else this.context?.releaseDoubleClickZoom()

    if (!same) {
      this.selection = next.length === 0 ? NO_FEATURE_IDS : next
      this.picked = null
      this.vertexEditing = false
      this.drag = null
      this.keyboardTransform = null
      this.hoveredHandle = null
      this.hoveredElement = null
      this.hoveredArrow = false
      this.context?.changed()
    } else if (next.length === 0 && this.vertexEditing) {
      this.vertexEditing = false
      this.context?.changed()
    }

    return true
  }

  override deleteSelection(): boolean {
    const context = this.context

    if (context === null) return false

    // Edit mode deletes the picked vertices of a line or polygon, never the feature (nor a mesh's elements).
    if (this.vertexEditing) return this.deletePickedVertices()

    const features = this.selectedFeatureIds()
      .map(id => context.store.get(id))
      .filter((feature): feature is DrawFeature => feature !== undefined)

    if (features.length === 0) return false

    this.selection = NO_FEATURE_IDS
    this.vertexEditing = false
    this.keyboardTransform = null
    context.releaseDoubleClickZoom()
    this.commit(features, () => context.remove(features.map(feature => feature.id)))

    return true
  }

  override keyDown(event: KeyboardEvent): boolean {
    if (this.vertexEditing && this.keyboardTransform === null && !event.ctrlKey && !event.metaKey) {
      const handled = this.elementKeyDown(event)

      if (handled !== null) return handled
    }

    // Shortcuts of the browser and the system (Ctrl+R, Cmd+S…) are theirs.
    if (event.ctrlKey || event.metaKey || event.altKey) return false

    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    const transform = this.keyboardTransform

    if (transform !== null) return this.transformKeyDown(transform, key)

    if (this.selection.length > 0) {
      const handled = this.selectedKeyDown(key)

      if (handled !== null) return handled
    }

    return this.editKeyDown(key)
  }

  /** Edit mode, as in Blender: A picks every element, Alt+A none (on a Mac, Option+A types å: the key's code tells). Null for other keys. */
  protected elementKeyDown(event: KeyboardEvent): boolean | null {
    const isA = event.key.toLowerCase() === 'a'

    // The key's code only where Alt typed no letter (Option+A on a Mac): Alt+Q on an AZERTY keyboard is not Alt+A.
    if (event.altKey && (isA || (!/^[a-z]$/i.test(event.key) && event.code === 'KeyA'))) {
      this.clearElementSelection()

      return true
    }

    return !event.altKey && isA ? this.selectAllElements() : null
  }

  /** A key during a keyboard transform: Escape cancels, Enter confirms, X, Y and Z lock an axis, G, R and S switch the transform. */
  protected transformKeyDown(transform: KeyboardTransform, key: string): boolean {
    if (key === 'Escape') this.cancelKeyboardTransform()
    else if (key === 'Enter') this.confirmKeyboardTransform()
    else if (key === 'x' || key === 'y' || key === 'z') this.lockTransformAxis(transform, key === 'x' ? 0 : key === 'y' ? 1 : 2)
    else if (key === 'g' || key === 'r' || key === 's') this.switchTransform(transform, key)
    else return false

    return true
  }

  /** Locks a keyboard transform to an axis, or unlocks it with the same key again. */
  protected lockTransformAxis(transform: KeyboardTransform, axis: 0 | 1 | 2): void {
    // An axis pointing at the camera cannot follow the pointer along it: a move or scale keeps its lock.
    const basis = this.gizmoFor(transform.base) ?? transform.basis

    if (transform.axis !== axis && transform.kind !== 'rotate' && this.axisScreen(basis, axis) === null) return

    this.keyboardTransform = { ...transform, axis: transform.axis === axis ? null : axis }
    this.refreshKeyboardTransform()
  }

  /** Switches a running keyboard transform to move, rotate or scale (picked elements only move). */
  protected switchTransform(transform: KeyboardTransform, key: string): void {
    if (transform.basis.moveElements !== undefined) return

    this.keyboardTransform = { ...transform, kind: transformKindOf(key) }
    this.refreshKeyboardTransform()
  }

  /** A key with something selected: Escape, Delete and Backspace, Tab in and out of edit mode. Null for other keys. */
  protected selectedKeyDown(key: string): boolean | null {
    if (key === 'Escape') {
      this.cancel()

      return true
    }

    if (key === 'Delete' || key === 'Backspace') return this.deleteSelection()

    if (key !== 'Tab') return null

    const feature = this.context?.store.get(this.selection[0]!)

    if (feature === undefined || !this.canEditVertices(feature)) return false

    this.setEditingVertices(!this.vertexEditing)

    return true
  }

  /** Edit mode, as in Blender: 1, 2 and 3 for vertices, edges and faces, E to extrude the picked face; G, R and S start a transform. */
  protected editKeyDown(key: string): boolean {
    if (this.vertexEditing && (key === '1' || key === '2' || key === '3')) {
      this.setElementMode(ELEMENT_MODES[Number(key) - 1]!)

      return true
    }

    if (this.vertexEditing && key === 'e') return this.extrude()

    return key === 'g' || key === 'r' || key === 's' ? this.startTransform(transformKindOf(key)) : false
  }

  override focusLost(): void {
    this.cancelKeyboardTransform()
  }

  override secondaryPress(): boolean {
    if (this.keyboardTransform === null) return false

    this.cancelKeyboardTransform()

    return true
  }

  /** Drops a transform or drag in progress, then edit mode (back to the gizmo), then the selection. */
  override cancel(): void {
    if (this.keyboardTransform !== null) {
      this.cancelKeyboardTransform()

      return
    }

    if (this.drag !== null) {
      this.pointerCancel()

      return
    }

    if (this.vertexEditing && this.selection.length > 0) {
      this.setEditingVertices(false)

      return
    }

    this.setSelection([])
  }

  /** Takes back the last edit. */
  override undo(): void {
    const context = this.context

    if (context === null) return

    const entry = this.undoStack.pop()

    if (entry === undefined) return

    const existing = entry.restore.filter(feature => context.store.has(feature.id))
    const removed = entry.restore.filter(feature => !context.store.has(feature.id))

    this.picked = null
    this.hoveredElement = null
    this.hoveredArrow = false
    this.keyboardTransform = null
    this.committing = true
    try {
      if (existing.length > 0) context.update(existing)

      if (removed.length > 0) context.create(removed)
    } finally {
      this.committing = false
    }

    context.changed()
  }

  override status(): DrawModeStatus {
    // Features removed elsewhere leave the selection, and with the last one edit mode ends.
    this.selectedFeatureIds()

    return {
      ...IDLE_STATUS,
      canUndo: this.undoStack.length > 0,
      editingVertices: this.vertexEditing,
      elementMode: this.element,
      canExtrude: this.canExtrude,
      pickedElementCount: this.pickedElementCount,
    }
  }

  override inspect(): unknown {
    const transform = this.keyboardTransform

    return {
      ...this.status(),
      selection: [...this.selection],
      editingVertices: this.vertexEditing,
      elementMode: this.element,
      picked: this.picked === null ? null : { featureId: this.picked.feature.id, ...this.picked.elements.at(-1)! },
      pickedElements: this.picked === null ? [] : this.picked.elements.map(element => ({ ...element })),
      gizmoTool: this.tool,
      gizmoSpace: this.space,
      drag:
        this.drag === null
          ? null
          : {
              kind: this.drag.kind,
              featureId: this.drag.feature.id,
              dragging: this.dragging,
              handle: this.drag.kind === 'transform' ? this.drag.handle : null,
            },
      keyboardTransform:
        transform === null
          ? null
          : {
              kind: transform.kind,
              axis: transform.axis === null ? null : 'xyz'[transform.axis],
              featureId: transform.base.id,
              start: transform.start,
              pointer: transform.pointer,
              changed: transform.feature !== transform.base,
            },
      undo: this.undoStack.length,
    }
  }
}
