import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { type MapViewChange } from '@earthkit/globe'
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
  useEarthCamera,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

// Free public services, no key: Re:Earth terrain and EOX's Sentinel-2 cloudless mosaic
const TERRAIN_URL = 'https://terrain.reearth.land/cesium-mesh/ellipsoid/'
const IMAGERY_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'

const PLACES: { name: string; view: MapViewChange }[] = [
  { name: 'Mount Fuji', view: { center: [138.7274, 35.3606], zoom: 11, headingDegrees: -40, pitchDegrees: -25 } },
  { name: 'Matterhorn', view: { center: [7.6586, 45.9763], zoom: 12.5, headingDegrees: -110, pitchDegrees: -18 } },
  { name: 'Grand Canyon', view: { center: [-112.11, 36.1], zoom: 11.5, headingDegrees: 20, pitchDegrees: -28 } },
  { name: 'The whole Earth', view: { center: [10, 25], zoom: 1.5, headingDegrees: 0, pitchDegrees: -90 } },
]

/** Buttons over the map. `<Controls>` renders HTML from inside `<Earth>`, so they can use the camera's hooks. */
const Places = () => {
  const camera = useEarthCamera()

  return (
    <Controls className="example-panel">
      {PLACES.map(place => (
        <button
          key={place.name}
          type="button"
          onClick={() => {
            void camera.flyTo(place.view)
          }}
        >
          {place.name}
        </button>
      ))}
    </Controls>
  )
}

/** A globe with terrain, satellite imagery, the atmosphere and camera controls. Its parent sets its size. */
export default function FirstGlobe() {
  return (
    <EarthProvider initialView={PLACES[0]!.view}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={TERRAIN_URL} attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url={IMAGERY_URL}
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
          <Places />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
