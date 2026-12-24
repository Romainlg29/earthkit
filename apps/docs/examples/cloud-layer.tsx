import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { CloudShadows, Clouds } from '@earthkit/clouds/react'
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
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const COVERAGE = [
  { label: 'Few', coverage: 0.25 },
  { label: 'Scattered', coverage: 0.45 },
  { label: 'Broken', coverage: 0.65 },
  { label: 'Overcast', coverage: 0.85 },
]

/** A global cloud layer seen from orbit, lit by the sun and hazed by the atmosphere. Drag to the terminator. */
export default function CloudLayer() {
  const [coverage, setCoverage] = useState(0.45)

  return (
    <EarthProvider initialView={{ center: [-20, 30], zoom: 3.2, headingDegrees: 0, pitchDegrees: -60 }}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: 50, near: 10, far: 1e8 }}
        dpr={[1, 1.5]}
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
          {/* Procedural coverage from fractal noise; the prop changes the cover without rebuilding the layer */}
          <Clouds coverage={coverage}>
            <CloudShadows />
          </Clouds>
          <EarthControls />
          <Controls className="example-panel">
            {COVERAGE.map(entry => (
              <button key={entry.label} type="button" aria-pressed={coverage === entry.coverage} onClick={() => setCoverage(entry.coverage)}>
                {entry.label}
              </button>
            ))}
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
