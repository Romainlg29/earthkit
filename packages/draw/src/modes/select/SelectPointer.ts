import { insertVertex, moveVertex, translateFeature } from '../../editing.js'
import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { SelectOverlay } from './SelectOverlay.js'
import { isAdditive, sameElement } from './selectHelpers.js'
import type { SelectDrag } from './selectShared.js'

/** Pixels a press moves before it counts as a drag rather than a tap. */
const DRAG_THRESHOLD_PIXELS = 4

/** Two taps this close in time (and within reach of each other) are a double tap. */
const DOUBLE_TAP_MILLISECONDS = 400

/**
 * The select mode's taps, presses, drags and hover.
 *
 * @internal
 */
export abstract class SelectPointer extends SelectOverlay {
  override click(event: DrawPointerEvent): void {
    const context = this.context

    if (context === null) return

    this.notePointer(event)
    // A keyboard transform is confirmed by its press (see `pointerUp`); a click without one confirms it too.
    if (this.keyboardTransform !== null) {
      this.confirmKeyboardTransform()

      return
    }

    const double = this.isDoubleTap(event)
    const hit = this.featureAt(event)

    if (hit === null) {
      // Off every feature: out of edit mode first, then the selection.
      if (this.vertexEditing && this.selection.length > 0) this.setEditingVertices(false)
      else this.setSelection([])

      return
    }

    // A tap on the selected feature (or a double tap on any) enters edit mode, picking the element under it.
    const selected = this.selection.length === 1 && this.selection[0] === hit.id

    if (!this.canEditVertices(hit) || (!selected && !double)) {
      this.setSelection([hit.id])

      return
    }

    this.editAt(event, hit, double)
  }

  /** A double click or double tap that reached the map (not taken by a press): edit mode, as a double tap. */
  override doubleClick(event: DrawPointerEvent): void {
    if (this.context === null || this.keyboardTransform !== null) return

    const hit = this.featureAt(event)

    if (hit !== null && this.canEditVertices(hit)) this.editAt(event, hit, true)
  }

  /** Selects a feature in edit mode and picks the element under a tap; a double tap on a mesh picks its face. */
  protected editAt(event: DrawPointerEvent, feature: DrawFeature, double: boolean): void {
    this.setSelection([feature.id])
    this.setEditingVertices(true)
    if (double && this.elementsOf(feature)?.mesh != null) this.setElementMode('face')

    const element = this.showsVertexHandles(feature) ? this.vertexHandleAt(event, feature) : this.elementAt(event, feature)

    if (element !== null) this.pickElement(feature, element, isAdditive(event))
    else if (!isAdditive(event)) this.picked = null

    this.context?.changed()
  }

  /** Whether a tap is the second of a double tap (a third starts again). */
  protected isDoubleTap(event: DrawPointerEvent): boolean {
    // When the tap happened, not when it is handled: a slow frame between two taps must not split them.
    const stamp = event.originalEvent?.timeStamp
    const time = typeof stamp === 'number' && stamp > 0 ? stamp : typeof performance === 'undefined' ? Date.now() : performance.now()
    const x = event.screen.xPixels
    const y = event.screen.yPixels
    const last = this.lastTap
    const double = last !== null && time - last.time < DOUBLE_TAP_MILLISECONDS && Math.hypot(x - last.x, y - last.y) <= hitTolerancePixels(event.pointerType)

    this.lastTap = double ? null : { x, y, time }

    return double
  }

  /** Records where a press began, and that it has not yet moved past the drag threshold. */
  protected beginPress(event: DrawPointerEvent): void {
    this.pressStart = { x: event.screen.xPixels, y: event.screen.yPixels }
    this.dragging = false
  }

  /** Starts `drag` at a press. */
  protected beginDrag(drag: SelectDrag, event: DrawPointerEvent): void {
    this.drag = drag
    this.beginPress(event)
  }

  override pointerDown(event: DrawPointerEvent): boolean {
    const context = this.context

    if (context === null || this.selection.length === 0) return false

    this.notePointer(event)
    // A keyboard transform: the press confirms it on release, and never pans.
    if (this.keyboardTransform !== null) {
      this.beginPress(event)

      return true
    }

    const drag = this.dragAt(event)

    if (drag === null) return false

    this.beginDrag(drag, event)
    if (drag.kind === 'vertex' && drag.inserted) context.changed()

    return true
  }

  /** The drag a press starts: a gizmo handle, an element, a vertex, or the whole feature; null when it starts none. */
  protected dragAt(event: DrawPointerEvent): SelectDrag | null {
    // Shift in edit mode adds to what is picked (or takes away): the press goes to the element, past the gizmo. A
    // picked face's push and pull arrow, and a vertex, edge or handle not picked, win over the gizmo's handles on them.
    const additive = this.vertexEditing && isAdditive(event)
    const gizmo = additive || this.gizmoCovered(event) ? null : this.gizmoHandleAt(event)
    const update = gizmo === null ? null : this.gizmoUpdate(gizmo, event)

    if (gizmo !== null && update !== null) {
      return { kind: 'transform', base: gizmo.basis.feature, feature: gizmo.basis.feature, handle: gizmo.part.handle, update }
    }

    return this.elementDragAt(event) ?? this.vertexOrFeatureDragAt(event, additive)
  }

  /** The drag of a vertex or midpoint handle under a press, else of the selected feature under it (when it can move). */
  protected vertexOrFeatureDragAt(event: DrawPointerEvent, additive: boolean): SelectDrag | null {
    const store = this.context!.store
    const handle = this.handleAt(event)
    const group = handle?.kind === 'vertex' && !additive ? this.pickedGroupDrag(store.get(handle.featureId)!, handle.path, event) : null

    if (group !== null) return group

    if (handle !== null) {
      const feature = store.get(handle.featureId)!
      const inserted = handle.kind === 'midpoint'

      return {
        kind: 'vertex',
        base: feature,
        feature: inserted ? insertVertex(feature, handle.path, handle.position) : feature,
        path: handle.path,
        inserted,
        heightMeters: handle.heightMeters,
        position: handle.position,
      }
    }

    if (!this.moveFeatures || event.geographic === null) return null

    const feature = this.selectedFeatureAt(event)

    return feature === null ? null : { kind: 'feature', base: feature, feature, origin: [event.geographic[0], event.geographic[1]] }
  }

  override pointerMove(event: DrawPointerEvent): void {
    if (this.context === null) return

    this.notePointer(event)
    if (this.keyboardTransform !== null) {
      this.updateKeyboardTransform(event)

      return
    }

    const drag = this.drag
    const start = this.pressStart

    if (drag === null || start === null) return

    if (!this.dragging && Math.hypot(event.screen.xPixels - start.x, event.screen.yPixels - start.y) < DRAG_THRESHOLD_PIXELS) return

    this.dragging = true

    if (drag.kind === 'transform' || drag.kind === 'element') this.moveHandleDrag(drag, event)
    else this.moveGroundDrag(drag, event)
  }

  /** A drag on a gizmo handle or an element: the feature as the handle's update makes it. */
  protected moveHandleDrag(drag: Extract<SelectDrag, { kind: 'transform' | 'element' }>, event: DrawPointerEvent): void {
    const context = this.context!

    if (context.store.get(drag.feature.id) !== drag.base) {
      this.pointerCancel()

      return
    }

    const feature = drag.update(event)

    if (feature !== null) this.drag = { ...drag, feature }

    context.changed()
  }

  /** A drag of a vertex or of the whole feature: it follows the pointer on the ground (a vertex at an altitude, level). */
  protected moveGroundDrag(drag: Extract<SelectDrag, { kind: 'vertex' | 'feature' }>, event: DrawPointerEvent): void {
    const context = this.context!
    const original = context.store.get(drag.feature.id)

    // Changed or removed elsewhere mid-drag: drop the drag rather than edit another version.
    if (original === undefined || original !== drag.base) {
      this.pointerCancel()

      return
    }

    // A vertex at an altitude moves level, under the pointer as drawn; the rest follow the ground.
    const level = drag.kind === 'vertex' && drag.heightMeters !== null
    const position = level
      ? this.positionUnderPointer(event.screen.xPixels, event.screen.yPixels, drag.heightMeters!, drag.position)
      : event.geographic === null
        ? null
        : this.rememberGround(event.geographic)

    if (position === null) return

    if (drag.kind === 'vertex') {
      const base = drag.inserted ? insertVertex(original, drag.path, position) : original

      this.drag = { ...drag, position, feature: moveVertex(base, drag.path, position) }
    } else {
      this.drag = { ...drag, feature: translateFeature(original, drag.origin, position) }
    }

    context.changed()
  }

  override pointerUp(event: DrawPointerEvent): void {
    const context = this.context

    if (this.keyboardTransform !== null) {
      this.pressStart = null
      this.updateKeyboardTransform(event)
      this.confirmKeyboardTransform()

      return
    }

    const drag = this.drag

    this.drag = null
    this.pressStart = null
    if (context === null || drag === null) return

    const original = context.store.get(drag.feature.id)

    if (original !== drag.base) {
      context.changed()

      return
    }

    if (drag.kind === 'element') this.releaseElementDrag(drag, original, event)
    else if (!this.releasedAsTap(drag, original, event)) this.finishDrag(drag, original)
  }

  /** The release of an element drag: a tap picks the element, a drag moves it (or pushes the face), which stays picked. */
  protected releaseElementDrag(drag: Extract<SelectDrag, { kind: 'element' }>, original: DrawFeature, event: DrawPointerEvent): void {
    const context = this.context!

    if (!this.dragging) {
      if (drag.element !== null) this.pickElement(original, drag.element, isAdditive(event))

      context.changed()

      return
    }

    // What moved stays picked: the picked elements when the dragged one was among them, else the dragged one.
    const picked = this.picked?.feature === original ? this.picked.elements : []
    const moved = drag.element === null ? picked : picked.some(each => sameElement(each, drag.element)) ? picked : [drag.element]

    this.commitEdit(original, drag.feature)
    const edited = context.store.get(drag.feature.id)

    if (moved.length > 0 && edited !== undefined && edited !== original) {
      this.picked = { feature: edited, elements: moved }
      context.changed()
    }
  }

  /** Handles a release that was a tap (no drag), and says whether it was one. */
  protected releasedAsTap(drag: Exclude<SelectDrag, { kind: 'element' }>, original: DrawFeature, event: DrawPointerEvent): boolean {
    if (this.dragging) return false

    if (drag.kind === 'vertex') {
      // A tap on a vertex picks it; a tap on a midpoint inserts a vertex there.
      if (drag.inserted) return false

      const index = this.vertexIndex(original, drag.path)

      if (index >= 0) this.pickElement(original, { kind: 'vertex', index }, isAdditive(event))

      this.context!.changed()

      return true
    }

    if (drag.kind === 'transform') {
      // A tap on a handle over the feature is a tap on the feature (a second tap edits its vertices); elsewhere, and
      // on the gizmo of picked elements (which a tap must not drop), nothing.
      if (drag.base === this.picked?.feature || this.featureAt(event) === null) this.context!.changed()
      else this.click(event)

      return true
    }

    // A tap on the selected feature selects what is under it, as on the map: a point or line inside a polygon.
    this.click(event)

    return true
  }

  /** The release of a drag of a vertex, a gizmo handle or the feature: stores the edit and carries what is picked over. */
  protected finishDrag(drag: Exclude<SelectDrag, { kind: 'element' }>, original: DrawFeature): void {
    this.commitEdit(original, drag.feature)

    const edited = this.context!.store.get(drag.feature.id)

    if (drag.kind === 'vertex' && edited !== undefined && edited !== original) {
      const index = this.vertexIndex(edited, drag.path)

      this.picked = index < 0 ? null : { feature: edited, elements: [{ kind: 'vertex', index }] }
    } else this.carryPicked(original)
  }

  override pointerCancel(): void {
    if (this.drag === null) return

    this.drag = null
    this.pressStart = null
    this.context?.changed()
  }

  override hover(event: DrawPointerEvent): void {
    const context = this.context

    if (context === null) return

    this.notePointer(event)
    if (this.keyboardTransform !== null) {
      this.updateKeyboardTransform(event)

      return
    }

    if (this.selection.length === 0) {
      context.setCursor(null)

      return
    }

    const gizmo = this.gizmoCovered(event) ? null : this.gizmoHandleAt(event)
    const hovered = gizmo?.part.handle ?? null

    if (hovered !== this.hoveredHandle) {
      this.hoveredHandle = hovered
      context.changed()
    }

    this.hoverElement(event, gizmo !== null)
    context.setCursor(this.cursorAt(event, gizmo !== null))
  }

  /** Edit mode: the arrow, else the element under the mouse, highlighted. */
  protected hoverElement(event: DrawPointerEvent, onGizmo: boolean): void {
    const edited = this.elementEditedFeature()
    const arrow = edited !== null && this.arrowAt(event) !== null
    const element = edited === null || arrow || onGizmo || this.showsVertexHandles(edited) ? null : this.elementAt(event, edited)

    if (arrow !== this.hoveredArrow || !sameElement(element, this.hoveredElement)) {
      this.hoveredArrow = arrow
      this.hoveredElement = element
      this.context!.changed()
    }
  }

  /** The cursor over what is hovered: grab on a handle or the arrow, pointer on an element or a vertex handle, move on the feature. */
  protected cursorAt(event: DrawPointerEvent, onGizmo: boolean): string | null {
    if (onGizmo || this.hoveredArrow) return 'grab'

    if (this.hoveredElement !== null || this.handleAt(event) !== null) return 'pointer'

    return this.moveFeatures && this.selectedFeatureAt(event) !== null ? 'move' : null
  }
}
