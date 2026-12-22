import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  MapStyleSource,
  QuantizedMeshSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import type { MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { InlandWater } from '@earthkit/water/react'
import { Canvas } from '@react-three/fiber'
import { useMemo, useState } from 'react'

// Satellite imagery, and the map's water: read for the rivers, not drawn
const style: StyleSpecification = {
  version: 8,
  sources: {
    satellite: {
      type: 'raster',
      tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'],
      tileSize: 256,
      maxzoom: 14,
      attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)',
    },
    map: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  layers: [
    { id: 'satellite', type: 'raster', source: 'satellite' },
    { id: 'water', type: 'fill', source: 'map', 'source-layer': 'water', layout: { visibility: 'none' } },
    { id: 'waterway', type: 'line', source: 'map', 'source-layer': 'waterway', layout: { visibility: 'none' } },
  ],
}

/** The Aare at Interlaken: the river runs along its line on the map, from one lake to the other. */
export default function FlowingRiver() {
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  const source = useMemo(() => (mapStyleSource === null ? null : { mapStyleSource, sourceId: 'map' }), [mapStyleSource])

  return (
    <EarthProvider initialView={{ center: [7.853, 46.688], zoom: 16.5, headingDegrees: 60, pitchDegrees: -20 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <MapStyleSource ref={setMapStyleSource} style={style} />
          </Imagery>
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <InlandWater source={source} />
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
