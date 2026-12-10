import { Draw } from '@earthkit/draw'
import { useDrawState } from '@earthkit/draw/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { Atmosphere, AttributionControl, Controls, Earth, EarthProvider, EarthControls, Imagery, QuantizedMeshSource, RasterTileSource, RenderPipeline, Terrain, useInstance } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useMemo } from 'react'

const MODES = [
  { mode: 'select', label: 'Select' },
  { mode: 'point', label: 'Point' },
  { mode: 'linestring', label: 'Line' },
  { mode: 'polygon', label: 'Polygon' },
  { mode: 'circle', label: 'Circle' },
] as const

/** The tools. `useDrawState` re-renders on every change; the toolbar could as well live outside the canvas. */
const Toolbar = ({ draw }: { draw: Draw }) => {
  const { mode, canFinish, canUndo, features } = useDrawState(draw)
  return (
    <Controls className="example-panel">
      {MODES.map(({ mode: name, label }) => (
        <button key={name} type="button" aria-pressed={mode === name} onClick={() => draw.setMode(mode === name ? 'static' : name)}>
          {label}
        </button>
      ))}
      <button type="button" disabled={!canFinish} onClick={() => draw.finish()}>
        Finish
      </button>
      <button type="button" disabled={!canUndo} onClick={() => draw.undo()}>
        Undo
      </button>
      <button type="button" disabled={features.features.length === 0} onClick={() => draw.clear()}>
        Clear
      </button>
    </Controls>
  )
}

/** Points, lines, polygons and circles draped on the terrain, then picked and edited. */
export default function DrawShapes() {
  // Once: a new Draw every render would reinstall the plugin and lose the features
  const draw = useInstance(() => new Draw({ keyboard: true }), [])
  const plugins = useMemo(() => [draw], [draw])
  return (
    <EarthProvider
      plugins={plugins}
      initialView={{ longitudeDegrees: 6.15, latitudeDegrees: 46.2, zoom: 12.5, headingDegrees: 0, pitchDegrees: -50 }}
    >
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <EarthControls />
          <Toolbar draw={draw} />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
