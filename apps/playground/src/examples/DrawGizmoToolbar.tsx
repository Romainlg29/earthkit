import type { Draw, ElementMode, GizmoSpace, GizmoTool } from '@earthkit/draw'
import { useDrawState } from '@earthkit/draw/react'

import { ActionButton, ActionButtons, SegmentedControl } from './controls'

const TOOLS: ReadonlyArray<{ tool: GizmoTool; label: string }> = [
  { tool: 'all', label: 'All' },
  { tool: 'move', label: 'Move' },
  { tool: 'rotate', label: 'Rotate' },
  { tool: 'scale', label: 'Scale' },
]

const SPACES: ReadonlyArray<{ space: GizmoSpace; label: string }> = [
  { space: 'world', label: 'World axes' },
  { space: 'local', label: 'Local axes' },
]

const ELEMENTS: ReadonlyArray<{ element: ElementMode; label: string }> = [
  { element: 'vertex', label: 'Vertex' },
  { element: 'edge', label: 'Edge' },
  { element: 'face', label: 'Face' },
]

/**
 * The gizmo's tool and axes, as plain buttons on the draw's state: the library is headless. In edit mode, the elements
 * to pick and Extrude instead.
 */
export const DrawGizmoToolbar = ({ draw }: { draw: Draw }) => {
  const gizmoTool = useDrawState(draw, state => state.gizmoTool)
  const gizmoSpace = useDrawState(draw, state => state.gizmoSpace)
  const editing = useDrawState(draw, state => state.editingVertices)
  const elementMode = useDrawState(draw, state => state.elementMode)
  const canExtrude = useDrawState(draw, state => state.canExtrude)
  if (editing) {
    return (
      <>
        <SegmentedControl label="Pick" value={elementMode} options={ELEMENTS.map(({ element, label }) => ({ value: element, label }))} onValueChange={element => draw.setElementMode(element)} />
        <ActionButtons label="Edit mode">
          <ActionButton onClick={() => draw.selectAllElements()}>Select all</ActionButton>
          <ActionButton disabled={!canExtrude} onClick={() => draw.extrude()}>
            Extrude
          </ActionButton>
        </ActionButtons>
      </>
    )
  }
  return (
    <>
      <SegmentedControl label="Gizmo tool" value={gizmoTool} options={TOOLS.map(({ tool, label }) => ({ value: tool, label }))} onValueChange={tool => draw.setGizmoTool(tool)} />
      <SegmentedControl label="Gizmo axes" value={gizmoSpace} options={SPACES.map(({ space, label }) => ({ value: space, label }))} onValueChange={space => draw.setGizmoSpace(space)} />
    </>
  )
}

/** What the select mode's gizmo does, for the status line. */
export const GIZMO_HELP =
  'Arrows move along an axis, squares in a plane, the white ring on the ground; arcs turn, cubes and the outer ring scale. Keys: G, R, S, then X, Y, Z.'

/** What edit mode does, for the status line. */
export const EDIT_HELP =
  'Tap a vertex, edge or face to pick it (Shift adds), drag it or its gizmo to move it; drag a picked face\'s arrow to push or pull it. Tap the empty map for the gizmo. Keys: Tab, 1, 2, 3, A, G, E.'
