import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { Atmosphere, AttributionControl, Earth, EarthProvider, EarthControls, Imagery, Marker, Popup, QuantizedMeshSource, RasterTileSource, RenderPipeline, Terrain } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

const PEAKS = [
  { name: 'Mont Blanc', longitudeDegrees: 6.8652, latitudeDegrees: 45.8326, heightMeters: 4806 },
  { name: 'Grandes Jorasses', longitudeDegrees: 6.9881, latitudeDegrees: 45.8688, heightMeters: 4208 },
  { name: 'Aiguille Verte', longitudeDegrees: 6.9705, latitudeDegrees: 45.9346, heightMeters: 4122 },
  { name: 'Aiguille du Midi', longitudeDegrees: 6.8875, latitudeDegrees: 45.8789, heightMeters: 3842 },
]

/** Pins on the Mont Blanc massif, each opening a popup. Markers sit on the terrain and hide behind ridges. */
export default function MarkersAndPopups() {
  return (
    <EarthProvider initialView={{ longitudeDegrees: 6.92, latitudeDegrees: 45.86, zoom: 11.6, headingDegrees: 120, pitchDegrees: -30 }}>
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
          {PEAKS.map(peak => (
            // Without a height, a marker sits on the terrain, read again as finer tiles load
            <Marker key={peak.name} longitudeDegrees={peak.longitudeDegrees} latitudeDegrees={peak.latitudeDegrees} label={peak.name} color="#171717">
              <Popup>
                <strong>{peak.name}</strong>
                <div>{peak.heightMeters.toLocaleString('en')} m</div>
              </Popup>
            </Marker>
          ))}
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
