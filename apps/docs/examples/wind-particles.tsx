import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Earth,
  EarthControls,
  EarthProvider,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import type { VectorField } from '@earthkit/data-layers'
import { Graticule, WindParticles } from '@earthkit/data-layers/react'
import { Canvas } from '@react-three/fiber'

const DEGREES = Math.PI / 180

/** Trade winds and westerlies that meander, in metres per second. It is called thousands of times a frame: it makes no object. */
const wind: VectorField = {
  sample(longitude, latitude, target) {
    const wave = Math.sin((longitude * 4 + latitude * 3) * DEGREES)

    target.east = (-9 * Math.cos(3 * latitude * DEGREES) + 5 * wave) * Math.cos(latitude * DEGREES)
    target.north = 8 * Math.cos((longitude * 4 - latitude * 2) * DEGREES) * Math.cos(latitude * DEGREES)

    return true
  },
}

/** Particles that drift with the wind, coloured by its speed, over a longitude and latitude grid. */
export default function WindMap() {
  return (
    <EarthProvider initialView={{ center: [-30, 35], zoom: 2.4 }}>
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
          <Graticule opacity={0.3} />
          <WindParticles field={wind} widthPixels={2} />
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
