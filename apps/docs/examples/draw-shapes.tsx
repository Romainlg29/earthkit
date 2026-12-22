import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { DrawProvider, useDraw } from '@earthkit/draw/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  QuantizedMeshSource,
  RasterTileSource,
  Terrain,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

const MODES = [
  { mode: 'select', label: 'Select' },
  { mode: 'point', label: 'Point' },
  { mode: 'linestring', label: 'Line' },
  { mode: 'polygon', label: 'Polygon' },
  { mode: 'circle', label: 'Circle' },
] as const

/** The tools. `useDraw` re-renders on every change; the toolbar could as well live outside the canvas. */
const Toolbar = () => {
  const { mode, canFinish, canUndo, features, setMode, finish, undo, clear } = useDraw(state => state)

  return (
    <Controls className="example-panel">
      {MODES.map(({ mode: name, label }) => (
        <button key={name} type="button" aria-pressed={mode === name} onClick={() => setMode(mode === name ? 'static' : name)}>
          {label}
        </button>
      ))}
      <button type="button" disabled={!canFinish} onClick={() => finish()}>
        Finish
      </button>
      <button type="button" disabled={!canUndo} onClick={() => undo()}>
        Undo
      </button>
      <button type="button" disabled={features.features.length === 0} onClick={() => clear()}>
        Clear
      </button>
    </Controls>
  )
}

/** Points, lines, polygons and circles draped on the terrain, then picked and edited. */
export default function DrawShapes() {
  return (
    <EarthProvider initialView={{ center: [6.15, 46.2], zoom: 12.5, headingDegrees: 0, pitchDegrees: -50 }}>
      <DrawProvider keyboard>
        <Canvas
          renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
          camera={{ fov: 60, near: 1, far: 1e8 }}
          dpr={[1, 2]}
        >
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
              <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
                <AtmosphereStandInSky />
              </Atmosphere>
            </RenderPipeline>
            <EarthControls />
            <Toolbar />
            <AttributionControl className="example-credits" />
          </Earth>
        </Canvas>
      </DrawProvider>
    </EarthProvider>
  )
}
