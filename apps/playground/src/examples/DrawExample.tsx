import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { Draw } from '@earthkit/draw'
import { useDrawState } from '@earthkit/draw/react'
import { useMemo, useState } from 'react'

import { rasterBasemapStyle } from './data'
import { DrawGizmoToolbar, GIZMO_HELP } from './DrawGizmoToolbar'
import { ActionButton, ActionButtons, ControlStatus, SegmentedControl } from './controls'
import { ExampleShell } from './ExampleShell'

const TOOLS = [
  { mode: 'static', label: 'Pan' },
  { mode: 'select', label: 'Select' },
  { mode: 'point', label: 'Point' },
  { mode: 'linestring', label: 'Line' },
  { mode: 'polygon', label: 'Polygon' },
] as const

/** The toolbar: plain buttons on the draw's state. The library ships none of this, nor any CSS. */
export const DrawToolbar = ({ draw }: { draw: Draw }) => {
  const state = useDrawState(draw)
  return (
    <>
      <SegmentedControl label="Tool" value={state.mode as (typeof TOOLS)[number]['mode']} options={TOOLS.map(tool => ({ value: tool.mode, label: tool.label }))} onValueChange={mode => draw.setMode(mode)} />
      {state.mode === 'select' && <DrawGizmoToolbar draw={draw} />}
      <ActionButtons>
        <ActionButton disabled={!state.canFinish} onClick={() => draw.finish()}>
          Finish
        </ActionButton>
        <ActionButton disabled={!state.canUndo} onClick={() => draw.undo()}>
          Undo
        </ActionButton>
        <ActionButton disabled={!state.drawing} onClick={() => draw.cancel()}>
          Cancel
        </ActionButton>
        <ActionButton disabled={state.selectedIds.length === 0} onClick={() => draw.deleteSelected()}>
          Delete
        </ActionButton>
        <ActionButton disabled={state.features.features.length === 0} onClick={() => draw.clear()}>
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

/**
 * `?example=draw`: drawing points, lines and polygons with `@earthkit/draw`, a headless plugin. Taps place
 * vertices while one finger still pans and two fingers pinch; finished features are draped on the terrain, as GeoJSON.
 */
export const DrawExample = () => {
  const [, setEarth] = useState<EarthImpl | null>(null)
  const draw = useMemo(() => {
    const created = new Draw({
      // Opt-in: Escape, Enter, Backspace and Delete, and G, R, S with X, Y, Z for the gizmo.
      keyboard: true,
      style: (feature, { drawing }) => ({
        fillColor: drawing ? '#f59e0b' : '#22c55e',
        lineColor: drawing ? '#f59e0b' : feature.geometry.type === 'LineString' ? '#e11d48' : '#16a34a',
        lineWidthPixels: feature.geometry.type === 'LineString' ? 4 : 2.5,
        pointColor: '#e11d48',
      }),
    })
    // `window.draw` lets the browser checks drive it.
    ;(window as unknown as { draw: Draw }).draw = created
    return created
  }, [])
  const plugins = useMemo(() => [draw], [draw])
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.3 }), [])
  return (
    <ExampleShell
      title="Draw and edit points, lines and polygons"
      description="Pick a tool and tap the map to place vertices; tap the last vertex to finish. Select a feature to move, turn or scale it with its gizmo; tap it again to drag its vertices and add new ones at the midpoints. One finger still pans between taps and two fingers pinch, on the globe and the flat map. Features are kept as GeoJSON."
      camera={{ longitudeDegrees: 6.6, latitudeDegrees: 46.45, heightMeters: 0, distanceMeters: 70_000, headingDegrees: 0, pitchDegrees: -60 }}
      onEarth={setEarth}
      plugins={plugins}
      panel={<DrawToolbar draw={draw} />}
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
    </ExampleShell>
  )
}
