import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AtmosphereStars,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  QuantizedMeshSource,
  RasterTileSource,
  Terrain,
  useEarthLoaded,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

// Free public services, no key: Re:Earth terrain and EOX's Sentinel-2 cloudless mosaic
const TERRAIN_URL = 'https://terrain.reearth.land/cesium-mesh/ellipsoid/'
const IMAGERY_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'

/** Whether the first view has loaded: tiles, imagery, shaders and the sky's lookup textures. */
const LoadingStatus = () => {
  const loaded = useEarthLoaded()

  return <span>{loaded ? 'Loaded' : 'Loading the view…'}</span>
}

/**
 * The two pieces of a fast first load: the stand-in sky from the first frame, and the real sky's lookup textures from a
 * baked file instead of the GPU. `initialCache={false}` so that every visit shows it; leave the cache on in an app.
 */
export default function FastLoading() {
  return (
    <EarthProvider initialView={{ center: [6.6, 46.25], zoom: 9, headingDegrees: 120, pitchDegrees: -12 }}>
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
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl} initialCache={false}>
              <AtmosphereStars />
              {/* The approximate sky from the first frame, while the lookup textures load */}
              <AtmosphereStandInSky />
              <Controls className="example-panel">
                <LoadingStatus />
              </Controls>
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
