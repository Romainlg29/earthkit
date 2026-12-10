import type { DrawFeature } from '../types.js'
import { type DrawModeContext, type DrawModeStatus, IDLE_STATUS, NO_FEATURE_IDS } from './DrawMode.js'
import { SelectPointer } from './select/SelectPointer.js'
import { ELEMENT_MODES } from './select/selectShared.js'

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
 * Selects and edits finished features. A tap selects the feature under it (points and lines before the polygons under
 * them); a tap on the empty map clears the selection. A selected line, polygon or mesh shows a gizmo at its center, the
 * same size on the screen at any zoom (`gizmoSizePixels`):
 *
 * - drag an axis arrow (x east in red, y north in green, z up in blue) to move along that axis only; up gives every
 *   position an altitude, as `liftFeature` does;
 * - drag a square between two axes to move in that plane (the one between east and north moves on the ground);
 * - drag the white center ring to move freely on the ground, the center following the pointer;
 * - drag an arc to turn around that axis through the center: around up is the heading; around east or north tilts the
 *   feature (`rotateFeatureAroundAxis`); with `snapping`, Shift snaps the turn to `snapDegrees`;
 * - drag a cube on an axis to scale along it (`scaleFeatureAlongAxis`), and the outer ring (or the center ring with the
 *   scale tool) to scale uniformly.
 *
 * `setGizmoTool` shows all the handles or one tool's, `setGizmoSpace` turns the axes to the feature's own. A press on
 * the feature away from every handle still moves it on the ground. With the `Draw`'s `keyboard` option, G, R and S move,
 * turn and scale under the pointer (X, Y, Z lock an axis; a click or Enter confirms; Escape or a right click cancels).
 *
 * Tap the selected line, polygon or mesh again (or double tap a feature) for edit mode, as Blender's: its vertices,
 * edges or faces (`setElementMode`) show instead of the gizmo. Tap one to pick it, drag one to move it level under the
 * pointer (a mesh's vertex moves in every face that shares it). A picked face shows an arrow along its normal: drag it
 * to push or pull the face (a box grows that way), or `extrude()` it first; on a polygon the arrow pulls up a prism. A
 * double tap on a mesh goes straight to its faces, the one under the pointer picked. On lines and polygons in vertex
 * mode, drag a vertex handle to move it; tap a vertex to pick it, then Delete or Backspace (or `draw.deleteSelected()`)
 * removes it; drag or tap a midpoint handle to insert a vertex there. A tap on the empty map (or Escape, or Tab) goes
 * back to the gizmo; selecting another feature starts with the gizmo again. Points have no gizmo: they move whole.
 *
 * Every edit writes new positions: nothing else describes a shape. A press anywhere else still pans the map,
 * so one finger pans between edits. Each edit fires `update` (`delete` for deletions) once, on release; `undo()` takes
 * edits back.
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
    // Edit mode, as in Blender: A picks every element, Alt+A none (on a Mac, Option+A types å: the key's code tells).
    if (this.vertexEditing && this.keyboardTransform === null && !event.ctrlKey && !event.metaKey) {
      // The key's code only where Alt typed no letter (Option+A on a Mac): Alt+Q on an AZERTY keyboard is not Alt+A.
      if (event.altKey && (event.key.toLowerCase() === 'a' || (!/^[a-z]$/i.test(event.key) && event.code === 'KeyA'))) {
        this.clearElementSelection()

        return true
      }

      if (!event.altKey && event.key.toLowerCase() === 'a') return this.selectAllElements()
    }

    // Shortcuts of the browser and the system (Ctrl+R, Cmd+S…) are theirs.
    if (event.ctrlKey || event.metaKey || event.altKey) return false

    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    const transform = this.keyboardTransform

    if (transform !== null) {
      if (key === 'Escape') this.cancelKeyboardTransform()
      else if (key === 'Enter') this.confirmKeyboardTransform()
      else if (key === 'x' || key === 'y' || key === 'z') {
        const axis = key === 'x' ? 0 : key === 'y' ? 1 : 2
        // An axis pointing at the camera cannot follow the pointer along it: a move or scale keeps its lock.
        const basis = this.gizmoFor(transform.base) ?? transform.basis

        if (transform.axis !== axis && transform.kind !== 'rotate' && this.axisScreen(basis, axis) === null) return true

        // The same key again unlocks.
        this.keyboardTransform = { ...transform, axis: transform.axis === axis ? null : axis }
        this.refreshKeyboardTransform()
      } else if (key === 'g' || key === 'r' || key === 's') {
        // Picked elements only move.
        if (transform.basis.moveElements !== undefined) return true

        this.keyboardTransform = { ...transform, kind: key === 'g' ? 'move' : key === 'r' ? 'rotate' : 'scale' }
        this.refreshKeyboardTransform()
      } else return false

      return true
    }

    if (event.key === 'Escape' && this.selection.length > 0) {
      this.cancel()

      return true
    }

    if ((event.key === 'Delete' || event.key === 'Backspace') && this.selection.length > 0) return this.deleteSelection()

    // Edit mode, as in Blender: Tab in and out, 1, 2 and 3 for vertices, edges and faces, E to extrude the picked face.
    if (key === 'Tab' && this.selection.length > 0) {
      const feature = this.context?.store.get(this.selection[0]!)

      if (feature === undefined || !this.canEditVertices(feature)) return false

      this.setEditingVertices(!this.vertexEditing)

      return true
    }

    if (this.vertexEditing && (key === '1' || key === '2' || key === '3')) {
      this.setElementMode(ELEMENT_MODES[Number(key) - 1]!)

      return true
    }

    if (this.vertexEditing && key === 'e') return this.extrude()

    if ((key === 'g' || key === 'r' || key === 's') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      return this.startTransform(key === 'g' ? 'move' : key === 'r' ? 'rotate' : 'scale')
    }

    return false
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
