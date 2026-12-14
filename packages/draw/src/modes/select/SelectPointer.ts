import { insertVertex, moveVertex, translateFeature } from '../../editing.js'
import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { isAdditive, sameElement } from './selectHelpers.js'
import type { SelectDrag } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** Pixels a press moves before it counts as a drag rather than a tap. */
const DRAG_THRESHOLD_PIXELS = 4

/** Two taps this close in time (and within reach of each other) are a double tap. */
const DOUBLE_TAP_MILLISECONDS = 400

/**
 * The select mode's taps, presses, drags and hover.
 *
 * @internal
 */
export class SelectPointer {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  click(event: DrawPointerEvent): void {
    const context = this.state.context

    if (context === null) return

    this.state.notePointer(event)
    // A keyboard transform is confirmed by its press (see `pointerUp`); a click without one confirms it too.
    if (this.state.keyboardTransform !== null) {
      this.state.keyboard.confirmKeyboardTransform()

      return
    }

    const double = this.isDoubleTap(event)
    const hit = this.state.hitTesting.featureAt(event)

    if (hit === null) {
      // Off every feature: out of edit mode first, then the selection.
      if (this.state.vertexEditing && this.state.selection.length > 0) this.state.mode.setEditingVertices(false)
      else this.state.mode.setSelection([])

      return
    }

    // A tap on the selected feature (or a double tap on any) enters edit mode, picking the element under it.
    const selected = this.state.selection.length === 1 && this.state.selection[0] === hit.id

    if (!this.state.mode.canEditVertices(hit) || (!selected && !double)) {
      this.state.mode.setSelection([hit.id])

      return
    }

    this.editAt(event, hit, double)
  }

  /** A double click or double tap that reached the map (not taken by a press): edit mode, as a double tap. */
  doubleClick(event: DrawPointerEvent): void {
    if (this.state.context === null || this.state.keyboardTransform !== null) return

    const hit = this.state.hitTesting.featureAt(event)

    if (hit !== null && this.state.mode.canEditVertices(hit)) this.editAt(event, hit, true)
  }

  /** Selects a feature in edit mode and picks the element under a tap; a double tap on a mesh picks its face. */
  editAt(event: DrawPointerEvent, feature: DrawFeature, double: boolean): void {
    this.state.mode.setSelection([feature.id])
    this.state.mode.setEditingVertices(true)
    if (double && this.state.mode.elementsOf(feature)?.mesh != null) this.state.mode.setElementMode('face')

    const element = this.state.mode.showsVertexHandles(feature)
      ? this.state.editing.vertexHandleAt(event, feature)
      : this.state.elements.elementAt(event, feature)

    if (element !== null) this.state.editing.pickElement(feature, element, isAdditive(event))
    else if (!isAdditive(event)) this.state.picked = null

    this.state.context?.changed()
  }

  /** Whether a tap is the second of a double tap (a third starts again). */
  isDoubleTap(event: DrawPointerEvent): boolean {
    // When the tap happened, not when it is handled: a slow frame between two taps must not split them.
    const stamp = event.originalEvent?.timeStamp
    const time = typeof stamp === 'number' && stamp > 0 ? stamp : typeof performance === 'undefined' ? Date.now() : performance.now()
    const x = event.screen.xPixels
    const y = event.screen.yPixels
    const last = this.state.lastTap
    const double = last !== null && time - last.time < DOUBLE_TAP_MILLISECONDS && Math.hypot(x - last.x, y - last.y) <= hitTolerancePixels(event.pointerType)

    this.state.lastTap = double ? null : { x, y, time }

    return double
  }

  /** Records where a press began, and that it has not yet moved past the drag threshold. */
  beginPress(event: DrawPointerEvent): void {
    this.state.pressStart = { x: event.screen.xPixels, y: event.screen.yPixels }
    this.state.dragging = false
  }

  /** Starts `drag` at a press. */
  beginDrag(drag: SelectDrag, event: DrawPointerEvent): void {
    this.state.drag = drag
    this.beginPress(event)
  }

  pointerDown(event: DrawPointerEvent): boolean {
    const context = this.state.context

    if (context === null || this.state.selection.length === 0) return false

    this.state.notePointer(event)
    // A keyboard transform: the press confirms it on release, and never pans.
    if (this.state.keyboardTransform !== null) {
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
  dragAt(event: DrawPointerEvent): SelectDrag | null {
    // Shift in edit mode adds to what is picked (or takes away): the press goes to the element, past the gizmo. A
    // picked face's push and pull arrow, and a vertex, edge or handle not picked, win over the gizmo's handles on them.
    const additive = this.state.vertexEditing && isAdditive(event)
    const gizmo = additive || this.state.arrows.gizmoCovered(event) ? null : this.state.gizmoDrag.gizmoHandleAt(event)
    const update = gizmo === null ? null : this.state.gizmoDrag.gizmoUpdate(gizmo, event)

    if (gizmo !== null && update !== null) {
      return { kind: 'transform', base: gizmo.basis.feature, feature: gizmo.basis.feature, handle: gizmo.part.handle, update }
    }

    return this.state.arrows.elementDragAt(event) ?? this.vertexOrFeatureDragAt(event, additive)
  }

  /** The drag of a vertex or midpoint handle under a press, else of the selected feature under it (when it can move). */
  vertexOrFeatureDragAt(event: DrawPointerEvent, additive: boolean): SelectDrag | null {
    const store = this.state.context!.store
    const handle = this.state.hitTesting.handleAt(event)
    const group = handle?.kind === 'vertex' && !additive ? this.state.editing.pickedGroupDrag(store.get(handle.featureId)!, handle.path, event) : null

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

    if (!this.state.moveFeatures || event.geographic === null) return null

    const feature = this.state.hitTesting.selectedFeatureAt(event)

    return feature === null ? null : { kind: 'feature', base: feature, feature, origin: [event.geographic[0], event.geographic[1]] }
  }

  pointerMove(event: DrawPointerEvent): void {
    if (this.state.context === null) return

    this.state.notePointer(event)
    if (this.state.keyboardTransform !== null) {
      this.state.keyboard.updateKeyboardTransform(event)

      return
    }

    const drag = this.state.drag
    const start = this.state.pressStart

    if (drag === null || start === null) return

    if (!this.state.dragging && Math.hypot(event.screen.xPixels - start.x, event.screen.yPixels - start.y) < DRAG_THRESHOLD_PIXELS) return

    this.state.dragging = true

    if (drag.kind === 'transform' || drag.kind === 'element') this.moveHandleDrag(drag, event)
    else this.moveGroundDrag(drag, event)
  }

  /** A drag on a gizmo handle or an element: the feature as the handle's update makes it. */
  moveHandleDrag(drag: Extract<SelectDrag, { kind: 'transform' | 'element' }>, event: DrawPointerEvent): void {
    const context = this.state.context!

    if (context.store.get(drag.feature.id) !== drag.base) {
      this.state.mode.pointerCancel()

      return
    }

    const feature = drag.update(event)

    if (feature !== null) this.state.drag = { ...drag, feature }

    context.changed()
  }

  /** A drag of a vertex or of the whole feature: it follows the pointer on the ground (a vertex at an altitude, level). */
  moveGroundDrag(drag: Extract<SelectDrag, { kind: 'vertex' | 'feature' }>, event: DrawPointerEvent): void {
    const context = this.state.context!
    const original = context.store.get(drag.feature.id)

    // Changed or removed elsewhere mid-drag: drop the drag rather than edit another version.
    if (original === undefined || original !== drag.base) {
      this.state.mode.pointerCancel()

      return
    }

    // A vertex at an altitude moves level, under the pointer as drawn; the rest follow the ground.
    const level = drag.kind === 'vertex' && drag.heightMeters !== null
    const position = level
      ? this.state.hitTesting.positionUnderPointer(event.screen.xPixels, event.screen.yPixels, drag.heightMeters!, drag.position)
      : event.geographic === null
        ? null
        : this.state.mode.rememberGround(event.geographic)

    if (position === null) return

    if (drag.kind === 'vertex') {
      const base = drag.inserted ? insertVertex(original, drag.path, position) : original

      this.state.drag = { ...drag, position, feature: moveVertex(base, drag.path, position) }
    } else {
      this.state.drag = { ...drag, feature: translateFeature(original, drag.origin, position) }
    }

    context.changed()
  }

  pointerUp(event: DrawPointerEvent): void {
    const context = this.state.context

    if (this.state.keyboardTransform !== null) {
      this.state.pressStart = null
      this.state.keyboard.updateKeyboardTransform(event)
      this.state.keyboard.confirmKeyboardTransform()

      return
    }

    const drag = this.state.drag

    this.state.drag = null
    this.state.pressStart = null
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
  releaseElementDrag(drag: Extract<SelectDrag, { kind: 'element' }>, original: DrawFeature, event: DrawPointerEvent): void {
    const context = this.state.context!

    if (!this.state.dragging) {
      if (drag.element !== null) this.state.editing.pickElement(original, drag.element, isAdditive(event))

      context.changed()

      return
    }

    // What moved stays picked: the picked elements when the dragged one was among them, else the dragged one.
    const picked = this.state.picked?.feature === original ? this.state.picked.elements : []
    const moved = drag.element === null ? picked : picked.some(each => sameElement(each, drag.element)) ? picked : [drag.element]

    this.state.editing.commitEdit(original, drag.feature)
    const edited = context.store.get(drag.feature.id)

    if (moved.length > 0 && edited !== undefined && edited !== original) {
      this.state.picked = { feature: edited, elements: moved }
      context.changed()
    }
  }

  /** Handles a release that was a tap (no drag), and says whether it was one. */
  releasedAsTap(drag: Exclude<SelectDrag, { kind: 'element' }>, original: DrawFeature, event: DrawPointerEvent): boolean {
    if (this.state.dragging) return false

    if (drag.kind === 'vertex') {
      // A tap on a vertex picks it; a tap on a midpoint inserts a vertex there.
      if (drag.inserted) return false

      const index = this.state.elements.vertexIndex(original, drag.path)

      if (index >= 0) this.state.editing.pickElement(original, { kind: 'vertex', index }, isAdditive(event))

      this.state.context!.changed()

      return true
    }

    if (drag.kind === 'transform') {
      // A tap on a handle over the feature is a tap on the feature (a second tap edits its vertices); elsewhere, and
      // on the gizmo of picked elements (which a tap must not drop), nothing.
      if (drag.base === this.state.picked?.feature || this.state.hitTesting.featureAt(event) === null) this.state.context!.changed()
      else this.state.mode.click(event)

      return true
    }

    // A tap on the selected feature selects what is under it, as on the map: a point or line inside a polygon.
    this.state.mode.click(event)

    return true
  }

  /** The release of a drag of a vertex, a gizmo handle or the feature: stores the edit and carries what is picked over. */
  finishDrag(drag: Exclude<SelectDrag, { kind: 'element' }>, original: DrawFeature): void {
    this.state.editing.commitEdit(original, drag.feature)

    const edited = this.state.context!.store.get(drag.feature.id)

    if (drag.kind === 'vertex' && edited !== undefined && edited !== original) {
      const index = this.state.elements.vertexIndex(edited, drag.path)

      this.state.picked = index < 0 ? null : { feature: edited, elements: [{ kind: 'vertex', index }] }
    } else this.state.editing.carryPicked(original)
  }

  pointerCancel(): void {
    if (this.state.drag === null) return

    this.state.drag = null
    this.state.pressStart = null
    this.state.context?.changed()
  }

  hover(event: DrawPointerEvent): void {
    const context = this.state.context

    if (context === null) return

    this.state.notePointer(event)
    if (this.state.keyboardTransform !== null) {
      this.state.keyboard.updateKeyboardTransform(event)

      return
    }

    if (this.state.selection.length === 0) {
      context.setCursor(null)

      return
    }

    const gizmo = this.state.arrows.gizmoCovered(event) ? null : this.state.gizmoDrag.gizmoHandleAt(event)
    const hovered = gizmo?.part.handle ?? null

    if (hovered !== this.state.hoveredHandle) {
      this.state.hoveredHandle = hovered
      context.changed()
    }

    this.hoverElement(event, gizmo !== null)
    context.setCursor(this.cursorAt(event, gizmo !== null))
  }

  /** Edit mode: the arrow, else the element under the mouse, highlighted. */
  hoverElement(event: DrawPointerEvent, onGizmo: boolean): void {
    const edited = this.state.elements.elementEditedFeature()
    const arrow = edited !== null && this.state.arrows.arrowAt(event) !== null
    const element = edited === null || arrow || onGizmo || this.state.mode.showsVertexHandles(edited) ? null : this.state.elements.elementAt(event, edited)

    if (arrow !== this.state.hoveredArrow || !sameElement(element, this.state.hoveredElement)) {
      this.state.hoveredArrow = arrow
      this.state.hoveredElement = element
      this.state.context!.changed()
    }
  }

  /** The cursor over what is hovered: grab on a handle or the arrow, pointer on an element or a vertex handle, move on the feature. */
  cursorAt(event: DrawPointerEvent, onGizmo: boolean): string | null {
    if (onGizmo || this.state.hoveredArrow) return 'grab'

    if (this.state.hoveredElement !== null || this.state.hitTesting.handleAt(event) !== null) return 'pointer'

    return this.state.moveFeatures && this.state.hitTesting.selectedFeatureAt(event) !== null ? 'move' : null
  }
}
