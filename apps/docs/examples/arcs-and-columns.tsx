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
import type { Arc, Column } from '@earthkit/data-layers'
import { Arcs, Columns } from '@earthkit/data-layers/react'
import { Canvas } from '@react-three/fiber'

const PARIS = [2.35, 48.86] as const
/** Longitude, latitude and millions of people. */
const CITIES = [
  [-74.01, 40.71, 19],
  [139.69, 35.69, 37],
  [-46.63, -23.55, 22],
  [77.21, 28.61, 32],
  [18.42, -33.92, 5],
  [31.24, 30.04, 22],
  [116.41, 39.9, 21],
  [3.38, 6.52, 15],
  [-99.13, 19.43, 22],
  [37.62, 55.76, 13],
] as const

const routes: Arc[] = CITIES.map(([longitude, latitude]) => ({ from: PARIS, to: [longitude, latitude], color: '#4dabf7', toColor: '#ff6b6b' }))
const people: Column[] = CITIES.map(([longitude, latitude, millions]) => ({
  position: [longitude, latitude],
  heightMeters: millions * 40_000,
  color: millions > 20 ? '#ff6b6b' : '#ffd43b',
}))

/** Air routes out of Paris, and how many people live at their other end. */
export default function ArcsAndColumns() {
  return (
    <EarthProvider initialView={{ center: [15, 30], zoom: 2.2, pitchDegrees: -65 }}>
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
          <Arcs arcs={routes} flow={{ count: 2, perSecond: 0.3 }} widthPixels={2.5} />
          <Columns columns={people} radiusMeters={80_000} sides={24} />
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
