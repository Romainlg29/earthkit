import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import type { Viewshed as ViewshedPlugin } from '@earthkit/analysis'
import { Contours, useAnalysis, Viewshed as ViewshedLayer } from '@earthkit/analysis/react'
import type { GeographicTuple } from '@earthkit/globe'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthControls,
  EarthProvider,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
  useEarthEvent,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

/** Inside `<Earth>`, where the map's events can be heard. */
const MoveOnClick = ({ onMove }: { onMove: (position: GeographicTuple) => void }) => {
  useEarthEvent('click', ({ geographic }) => {
    if (geographic !== null) onMove(geographic)
  })

  return null
}

/** What can be seen from a point above Chamonix: green in view, red hidden. Click the map to move the observer. */
export default function Viewshed() {
  const [observer, setObserver] = useState<GeographicTuple>([6.87, 45.92])
  const [viewshed, setViewshed] = useState<ViewshedPlugin | null>(null)
  const result = useAnalysis(viewshed)?.result

  return (
    <EarthProvider initialView={{ center: [6.87, 45.92], zoom: 12.2, headingDegrees: 30, pitchDegrees: -50 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
              attribution='Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>'
            />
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
          <MoveOnClick onMove={setObserver} />
          <ViewshedLayer ref={setViewshed} observer={observer} observerHeightMeters={10} radiusMeters={4000} />
          <Contours color="#3d2b1a" opacity={0.6} />
          <EarthControls />
          <Controls className="example-panel">
            {result == null
              ? 'Looking around…'
              : `${Math.round(result.visibleShare * 100)} % in view, ${(result.visibleAreaSquareMeters / 1e6).toFixed(1)} km²`}
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
