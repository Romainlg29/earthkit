import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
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
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import type { WaterPreset } from '@earthkit/water'
import { Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const PRESETS: WaterPreset[] = ['calm', 'breeze', 'coastal', 'open-ocean', 'storm']

/** The Channel under the chalk cliffs of Étretat: the sea's colour from its optics, its gloss and waves from the wind. */
export default function Sea() {
  const [preset, setPreset] = useState<WaterPreset>('breeze')

  return (
    <EarthProvider initialView={{ center: [0.18, 49.715], zoom: 15, headingDegrees: 200, pitchDegrees: -12 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            {/* Heights at or below sea level are the water mask the sea shades; Terrarium needs them flattened */}
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
              flattenBelowSeaLevel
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
          <Water preset={preset}>
            <WaterWaves />
            <WaterWaveMesh />
            <WaterSeafloor />
          </Water>
          <EarthControls />
          <Controls className="example-panel">
            {PRESETS.map(name => (
              <button key={name} type="button" aria-pressed={preset === name} onClick={() => setPreset(name)}>
                {name}
              </button>
            ))}
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
