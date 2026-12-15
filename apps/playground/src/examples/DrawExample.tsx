import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { Draw } from '@earthkit/draw'
import { DrawProvider, useDraw } from '@earthkit/draw/react'
import { useEffect, useMemo, type ReactNode } from 'react'

import { rasterBasemapStyle } from './data'
import { DrawGizmoToolbar, GIZMO_HELP } from './DrawGizmoToolbar'
import { ActionButton, ActionButtons, ControlStatus, SegmentedControl } from './controls'
import { ExampleShell } from './ExampleShell'

/** `window.draw` lets the browser checks drive the plugin. */
export const ExposeDraw = () => {
  const draw = useDraw()

  useEffect(() => {
    ;(window as unknown as { draw: Draw }).draw = draw
  }, [draw])

  return null
}

const TOOLS = [
  { mode: 'static', label: 'Pan' },
  { mode: 'select', label: 'Select' },
  { mode: 'point', label: 'Point' },
  { mode: 'linestring', label: 'Line' },
  { mode: 'polygon', label: 'Polygon' },
] as const

/** The toolbar: plain buttons on the draw's state. The library ships none of this, nor any CSS. */
export const DrawToolbar = () => {
  const state = useDraw(state => state)
  const { setMode, finish, undo, cancel, deleteSelected, clear } = state

  return (
    <>
      <SegmentedControl
        label="Tool"
        value={state.mode as (typeof TOOLS)[number]['mode']}
        options={TOOLS.map(tool => ({ value: tool.mode, label: tool.label }))}
        onValueChange={setMode}
      />
      {state.mode === 'select' && <DrawGizmoToolbar />}
      <ActionButtons>
        <ActionButton disabled={!state.canFinish} onClick={() => finish()}>
          Finish
        </ActionButton>
        <ActionButton disabled={!state.canUndo} onClick={() => undo()}>
          Undo
        </ActionButton>
        <ActionButton disabled={!state.drawing} onClick={() => cancel()}>
          Cancel
        </ActionButton>
        <ActionButton disabled={state.selectedIds.length === 0} onClick={() => deleteSelected()}>
          Delete
        </ActionButton>
        <ActionButton disabled={state.features.features.length === 0} onClick={() => clear()}>
          Clear
        </ActionButton>
      </ActionButtons>
      <div data-testid="draw-status">
        <ControlStatus>
          {state.drawing
            ? `${state.vertexCount} vertices placed. Tap the last one to finish.`
            : state.mode === 'select'
              ? state.selectedIds.length === 0
                ? 'Tap a feature to select it.'
                : state.editingVertices
                  ? 'Drag a vertex or the feature; tap a midpoint to add a vertex, a vertex then Delete to remove it. Tap the empty map for the gizmo.'
                  : `${GIZMO_HELP} Drag the feature itself to move it; tap it again to edit its vertices.`
              : `${state.features.features.length} features drawn.`}
        </ControlStatus>
      </div>
    </>
  )
}

/** Opt-in keyboard: Escape, Enter, Backspace and Delete, and G, R, S with X, Y, Z for the gizmo. */
const DrawingProvider = ({ children }: { children?: ReactNode }) => (
  <DrawProvider
    keyboard
    style={(feature, { drawing }) => ({
      fillColor: drawing ? '#f59e0b' : '#22c55e',
      lineColor: drawing ? '#f59e0b' : feature.geometry.type === 'LineString' ? '#e11d48' : '#16a34a',
      lineWidthPixels: feature.geometry.type === 'LineString' ? 4 : 2.5,
      pointColor: '#e11d48',
    })}
  >
    {children}
  </DrawProvider>
)

/**
 * `?example=draw`: drawing points, lines and polygons with `@earthkit/draw`, a headless plugin. Taps place
 * vertices while one finger still pans and two fingers pinch; finished features are draped on the terrain, as GeoJSON.
 */
export const DrawExample = () => {
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.3 }, 'map'), [])

  return (
    <ExampleShell
      title="Draw and edit points, lines and polygons"
      description="Pick a tool and tap the map to place vertices; tap the last vertex to finish. Select a feature to move, turn or scale it with its gizmo; tap it again to drag its vertices and add new ones at the midpoints. One finger still pans between taps and two fingers pinch, on the globe and the flat map. Features are kept as GeoJSON."
      camera={{ center: [6.6, 46.45, 0], distanceMeters: 70_000, headingDegrees: 0, pitchDegrees: -60 }}
      provider={DrawingProvider}
      panel={<DrawToolbar />}
    >
      <ExposeDraw />
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
    </ExampleShell>
  )
}
