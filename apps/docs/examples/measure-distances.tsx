import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { Atmosphere, AttributionControl, Controls, Earth, EarthProvider, EarthControls, Imagery, Marker, QuantizedMeshSource, RasterTileSource, RenderPipeline, Terrain, useInstance } from '@earthkit/globe/react'
import { formatArea, formatLength, Measure, type Measurement } from '@earthkit/measure'
import { useMeasureState } from '@earthkit/measure/react'
import { Canvas } from '@react-three/fiber'
import { useMemo } from 'react'

const figure = (measurement: Measurement) =>
  measurement.kind === 'distance' ? formatLength(measurement.lengthMeters) : formatArea(measurement.areaSquareMeters)

/** A label at each measurement, the one being drawn included. */
const Labels = ({ measure }: { measure: Measure }) => {
  const { measurements, live } = useMeasureState(measure)
  return (live === null ? measurements : [...measurements, live]).map(measurement => (
    <Marker
      key={measurement.id}
      longitudeDegrees={measurement.labelPosition[0]}
      latitudeDegrees={measurement.labelPosition[1]}
      anchor="bottom"
      offsetPixels={{ xPixels: 0, yPixels: -10 }}
      label={figure(measurement)}
    >
      {/* pointer-events: none, or the label over the last vertex swallows the tap that finishes the line */}
      <span className="example-tag">{figure(measurement)}</span>
    </Marker>
  ))
}

const Toolbar = ({ measure }: { measure: Measure }) => {
  const { mode, canFinish, measurements } = useMeasureState(measure)
  return (
    <Controls className="example-panel">
      <button type="button" aria-pressed={mode === 'distance'} onClick={() => measure.setMode(mode === 'distance' ? 'static' : 'distance')}>
        Distance
      </button>
      <button type="button" aria-pressed={mode === 'area'} onClick={() => measure.setMode(mode === 'area' ? 'static' : 'area')}>
        Area
      </button>
      <button type="button" disabled={!canFinish} onClick={() => measure.finish()}>
        Finish
      </button>
      <button type="button" disabled={measurements.length === 0} onClick={() => measure.clear()}>
        Clear
      </button>
    </Controls>
  )
}

/** Geodesic distances and areas over the Grand Canyon. */
export default function MeasureDistances() {
  // Once: a new Measure every render would reinstall the plugin and lose the measurements
  const measure = useInstance(() => new Measure({ mode: 'distance', keyboard: true }), [])
  const plugins = useMemo(() => [measure], [measure])
  return (
    <EarthProvider
      plugins={plugins}
      initialView={{ longitudeDegrees: -112.11, latitudeDegrees: 36.1, zoom: 12, headingDegrees: 20, pitchDegrees: -40 }}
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
          <Labels measure={measure} />
          <Toolbar measure={measure} />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
