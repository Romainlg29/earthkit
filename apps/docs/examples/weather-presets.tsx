import { detectCloudQuality } from '@earthkit/clouds'
import { CloudShadows, Clouds } from '@earthkit/clouds/react'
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
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import type { WeatherPreset } from '@earthkit/weather'
import { LensDroplets, Lightning, Precipitation } from '@earthkit/weather/effects/react'
import { WeatherClouds, WeatherProvider, WeatherWater } from '@earthkit/weather/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const PRESETS: WeatherPreset[] = ['clear', 'fair', 'hazy', 'foggy', 'overcast', 'rain', 'snow', 'storm']

const Surface = () => (
  <>
    <Terrain>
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
  </>
)

/** One weather setting driving the clouds, the sea, the haze, the fog and the rain or snow together, over the coast of Brittany. */

export default function WeatherPresets() {
  const [preset, setPreset] = useState<WeatherPreset>('fair')

  return (
    <EarthProvider initialView={{ center: [-4.75, 48.33], zoom: 13, headingDegrees: 250, pitchDegrees: -35 }}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: 60, near: 1, far: 1e8 }}
        dpr={[1, 1.5]}
      >
        <Earth>
          <Surface />
          {/* The haze loads its lookup textures aside and swaps them in: no remount, no shader compile */}
          <WeatherProvider preset={preset}>
            <RenderPipeline>
              {/* No baked file here: each weather has its own haze, so its sky generates behind the stand-in, then stays cached */}
              <Atmosphere>
                <AtmosphereStars />
                <AtmosphereStandInSky />
              </Atmosphere>
              {/* Rain or snow around the camera: no pass at all while the weather is dry */}
              <Precipitation />
              <Lightning />
              <LensDroplets />
            </RenderPipeline>
            <Clouds>
              <CloudShadows />
              <WeatherClouds />
            </Clouds>
            {/* The preset's layer above the low clouds (cirrus, altostratus): nothing drawn when it has none */}
            <Clouds name="above" quality={detectCloudQuality() === 'low' ? 'auto' : 'high'} seed={2}>
              <WeatherClouds layer={1} />
            </Clouds>
            <Water preset="open-ocean">
              <WeatherWater />
              <WaterWaves />
              <WaterWaveMesh />
            </Water>
          </WeatherProvider>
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
