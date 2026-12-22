import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  AnchorHtml,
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
import { formatArea, formatLength, type Measurement } from '@earthkit/measure'
import { MeasureProvider, useMeasure } from '@earthkit/measure/react'
import { Canvas } from '@react-three/fiber'

const figure = (measurement: Measurement) =>
  measurement.kind === 'distance' ? formatLength(measurement.lengthMeters) : formatArea(measurement.areaSquareMeters)

/** A label at each measurement, the one being drawn included. */
const Labels = () => {
  const [measurements, live] = useMeasure(state => [state.measurements, state.live] as const)

  return (live === null ? measurements : [...measurements, live]).map(measurement => (
    <AnchorHtml
      key={measurement.id}
      position={[measurement.labelPosition[0], measurement.labelPosition[1]]}
      anchor="bottom"
      offsetPixels={{ xPixels: 0, yPixels: -10 }}
      className="example-tag-anchor"
    >
      {/* pointer-events: none, or the label over the last vertex swallows the tap that finishes the line */}
      <span className="example-tag">{figure(measurement)}</span>
    </AnchorHtml>
  ))
}

const Toolbar = () => {
  const { mode, canFinish, measurements, setMode, finish, clear } = useMeasure(state => state)

  return (
    <Controls className="example-panel">
      <button type="button" aria-pressed={mode === 'distance'} onClick={() => setMode(mode === 'distance' ? 'static' : 'distance')}>
        Distance
      </button>
      <button type="button" aria-pressed={mode === 'area'} onClick={() => setMode(mode === 'area' ? 'static' : 'area')}>
        Area
      </button>
      <button type="button" disabled={!canFinish} onClick={() => finish()}>
        Finish
      </button>
      <button type="button" disabled={measurements.length === 0} onClick={() => clear()}>
        Clear
      </button>
    </Controls>
  )
}

/** Geodesic distances and areas over the Grand Canyon. */
export default function MeasureDistances() {
  return (
    <EarthProvider initialView={{ center: [-112.11, 36.1], zoom: 12, headingDegrees: 20, pitchDegrees: -40 }}>
      <MeasureProvider mode="distance" keyboard>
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
            <Labels />
            <Toolbar />
            <AttributionControl className="example-credits" />
          </Earth>
        </Canvas>
      </MeasureProvider>
    </EarthProvider>
  )
}
