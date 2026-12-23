import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, QuantizedMeshSource, QuantizedMeshWaterMask, RasterDemSource } from '@earthkit/globe/react'
import { detectCloudQuality } from '@earthkit/clouds'
import { CloudShadows, Clouds } from '@earthkit/clouds/react'
import { Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import type { WeatherPreset, WeatherSettings } from '@earthkit/weather'
import { LensDroplets, Lightning, Precipitation } from '@earthkit/weather/effects/react'
import { WeatherClouds, WeatherProvider, WeatherWater } from '@earthkit/weather/react'
import { useEffect, useMemo, useState } from 'react'

import { elevationAttribution, elevationTilesUrl, rasterBasemapStyle, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { PRESETS, VIEWS, WeatherPanel } from './WeatherPanel'

/** `?weather=storm` opens on a preset, for the browser checks and shared links. */
const requestedPreset = new URLSearchParams(location.search).get('weather') as WeatherPreset | null

declare global {
  interface Window {
    /** Replaces the example's weather settings, for the browser checks. */
    setWeatherSettings?: (settings: WeatherSettings) => void
  }
}

/**
 * `?example=weather`: `@earthkit/weather`'s one setting driving the clouds, the sea, the haze, the fog, the rain or snow, lightning and drops on the lens together. Pick a preset,
 * or change the cover and the wind (live) and the visibility (live too, on the slider's release: the sky's textures reload in place).
 */
export const WeatherExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [settings, setSettings] = useState<WeatherSettings>({
    preset: requestedPreset !== null && PRESETS.includes(requestedPreset) ? requestedPreset : 'fair',
  })
  // `?cloudLayer=0` opens without the cloud layer.
  const [cloudLayer, setCloudLayer] = useState(() => new URLSearchParams(location.search).get('cloudLayer') !== '0')
  const style = useMemo(() => rasterBasemapStyle(), [])

  useEffect(() => {
    window.setWeatherSettings = setSettings
  }, [])

  return (
    <ExampleShell
      title="Weather"
      description="One weather drives the clouds, the wind on the sea and its foam, the haze, the fog, the rain or snow, lightning and drops on the lens. Cover, wind and visibility change live; a new visibility reloads the sky's textures."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      terrain={
        useFixtures ? (
          <QuantizedMeshSource url={`${import.meta.env.BASE_URL}fixtures/terrain-water/`}>
            <QuantizedMeshWaterMask />
          </QuantizedMeshSource>
        ) : (
          <RasterDemSource url={elevationTilesUrl} encoding="terrarium" maximumZoom={15} flattenBelowSeaLevel attribution={elevationAttribution} />
        )
      }
      panel={<WeatherPanel earth={earth} settings={settings} onSettings={setSettings} cloudLayer={cloudLayer} onCloudLayer={setCloudLayer} />}
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <WeatherProvider {...settings}>
        {cloudLayer ? (
          <>
            <Clouds>
              <CloudShadows />
              <WeatherClouds />
            </Clouds>
            {/* The preset's layer above the low clouds (cirrus, altostratus): nothing drawn when it has none */}
            <Clouds name="above" quality={detectCloudQuality() === 'low' ? 'auto' : 'high'} seed={2}>
              <WeatherClouds layer={1} />
            </Clouds>
          </>
        ) : null}
        <Water preset="open-ocean">
          <WeatherWater />
          <WaterWaves />
          <WaterWaveMesh />
          <WaterSeafloor />
        </Water>
        <Precipitation />
        <Lightning />
        <LensDroplets />
      </WeatherProvider>
    </ExampleShell>
  )
}
