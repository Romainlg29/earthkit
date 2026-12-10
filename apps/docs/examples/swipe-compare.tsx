import { CompareAfter, CompareBefore, CompareHandle, CompareProvider } from '@earthkit/compare/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { AttributionControl, Earth, EarthProvider, EarthControls, MapStyleSource, QuantizedMeshSource, RasterTileSource, Terrain } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

/** A street map and satellite imagery on either side of a slider: one terrain, one camera, one render. */
export default function SwipeCompare() {
  return (
    <EarthProvider initialView={{ longitudeDegrees: 2.2945, latitudeDegrees: 48.8584, zoom: 14.5, headingDegrees: -30, pitchDegrees: -45 }}>
      <CompareProvider orientation="vertical">
        <SwipeMap />
      </CompareProvider>
    </EarthProvider>
  )
}

const SwipeMap = () => (
  // The handle sits over the canvas, in the box both share
  <div style={{ position: 'absolute', inset: 0 }}>
    <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
      <Earth>
        <Terrain>
          <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
        </Terrain>
        <CompareBefore>
          <MapStyleSource url="https://tiles.openfreemap.org/styles/liberty" />
        </CompareBefore>
        <CompareAfter>
          <RasterTileSource
            url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
            levels={15}
            attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
          />
        </CompareAfter>
        <EarthControls />
        <AttributionControl className="example-credits" />
      </Earth>
    </Canvas>
    {/* `--compare-position` is set on it by the plugin, so a drag re-renders nothing. */}
    <CompareHandle label="Street map and satellite" className="example-swipe">
      <span aria-hidden="true" />
    </CompareHandle>
  </div>
)
