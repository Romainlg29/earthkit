import type { SelectMode } from '../SelectMode.js'
import { ELEMENT_MODES, type KeyboardTransform, type TransformKind } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** The transform a G, R or S key starts. */
const transformKindOf = (key: string): TransformKind => (key === 'g' ? 'move' : key === 'r' ? 'rotate' : 'scale')

/** Edit mode, as in Blender: A picks every element, Alt+A none (on a Mac, Option+A types å: the key's code tells). Null for other keys. */
const elementKeyDown = (mode: SelectMode, event: KeyboardEvent): boolean | null => {
  const isA = event.key.toLowerCase() === 'a'

  // The key's code only where Alt typed no letter (Option+A on a Mac): Alt+Q on an AZERTY keyboard is not Alt+A.
  if (event.altKey && (isA || (!/^[a-z]$/i.test(event.key) && event.code === 'KeyA'))) {
    mode.clearElementSelection()

    return true
  }

  return !event.altKey && isA ? mode.selectAllElements() : null
}

/** Locks a keyboard transform to an axis, or unlocks it with the same key again. */
const lockTransformAxis = (state: SelectState, transform: KeyboardTransform, axis: 0 | 1 | 2): void => {
  // An axis pointing at the camera cannot follow the pointer along it: a move or scale keeps its lock.
  const basis = state.gizmo.gizmoFor(transform.base) ?? transform.basis

  if (transform.axis !== axis && transform.kind !== 'rotate' && state.gizmo.axisScreen(basis, axis) === null) return

  state.keyboardTransform = { ...transform, axis: transform.axis === axis ? null : axis }
  state.keyboard.refreshKeyboardTransform()
}

/** Switches a running keyboard transform to move, rotate or scale (picked elements only move). */
const switchTransform = (state: SelectState, transform: KeyboardTransform, key: string): void => {
  if (transform.basis.moveElements !== undefined) return

  state.keyboardTransform = { ...transform, kind: transformKindOf(key) }
  state.keyboard.refreshKeyboardTransform()
}

/** A key during a keyboard transform: Escape cancels, Enter confirms, X, Y and Z lock an axis, G, R and S switch the transform. */
const transformKeyDown = (state: SelectState, transform: KeyboardTransform, key: string): boolean => {
  if (key === 'Escape') state.keyboard.cancelKeyboardTransform()
  else if (key === 'Enter') state.keyboard.confirmKeyboardTransform()
  else if (key === 'x' || key === 'y' || key === 'z') lockTransformAxis(state, transform, key === 'x' ? 0 : key === 'y' ? 1 : 2)
  else if (key === 'g' || key === 'r' || key === 's') switchTransform(state, transform, key)
  else return false

  return true
}

/** A key with something selected: Escape, Delete and Backspace, Tab in and out of edit mode. Null for other keys. */
const selectedKeyDown = (mode: SelectMode, state: SelectState, key: string): boolean | null => {
  if (key === 'Escape') {
    mode.cancel()

    return true
  }

  if (key === 'Delete' || key === 'Backspace') return mode.deleteSelection()

  if (key !== 'Tab') return null

  const feature = state.context?.store.get(state.selection[0]!)

  if (feature === undefined || !state.mode.canEditVertices(feature)) return false

  mode.setEditingVertices(!state.vertexEditing)

  return true
}

/** Edit mode, as in Blender: 1, 2 and 3 for vertices, edges and faces, E to extrude the picked face; G, R and S start a transform. */
const editKeyDown = (mode: SelectMode, state: SelectState, key: string): boolean => {
  if (state.vertexEditing && (key === '1' || key === '2' || key === '3')) {
    mode.setElementMode(ELEMENT_MODES[Number(key) - 1]!)

    return true
  }

  if (state.vertexEditing && key === 'e') return mode.extrude()

  return key === 'g' || key === 'r' || key === 's' ? mode.startTransform(transformKindOf(key)) : false
}

/**
 * The select mode's keys, as Blender's: `SelectMode.keyDown`.
 *
 * @internal
 */
export const selectKeyDown = (mode: SelectMode, state: SelectState, event: KeyboardEvent): boolean => {
  if (state.vertexEditing && state.keyboardTransform === null && !event.ctrlKey && !event.metaKey) {
    const handled = elementKeyDown(mode, event)

    if (handled !== null) return handled
  }

  // Shortcuts of the browser and the system (Ctrl+R, Cmd+S…) are theirs.
  if (event.ctrlKey || event.metaKey || event.altKey) return false

  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  const transform = state.keyboardTransform

  if (transform !== null) return transformKeyDown(state, transform, key)

  if (state.selection.length > 0) {
    const handled = selectedKeyDown(mode, state, key)

    if (handled !== null) return handled
  }

  return editKeyDown(mode, state, key)
}

/**
 * What `SelectMode.inspect` reports beyond its status.
 *
 * @internal
 */
export const inspectSelect = (state: SelectState): Record<string, unknown> => {
  const transform = state.keyboardTransform
  const drag = state.drag

  return {
    selection: [...state.selection],
    editingVertices: state.vertexEditing,
    elementMode: state.element,
    picked: state.picked === null ? null : { featureId: state.picked.feature.id, ...state.picked.elements.at(-1)! },
    pickedElements: state.picked === null ? [] : state.picked.elements.map(element => ({ ...element })),
    gizmoTool: state.tool,
    gizmoSpace: state.space,
    drag:
      drag === null ? null : { kind: drag.kind, featureId: drag.feature.id, dragging: state.dragging, handle: drag.kind === 'transform' ? drag.handle : null },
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
    undo: state.undoStack.length,
  }
}
