import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, QuantizedMeshSource, RasterDemSource } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds/react'
import { Water } from '@earthkit/water/react'
import { WEATHER_PRESETS, type WeatherPreset, type WeatherSettings } from '@earthkit/weather'
import { useWeather } from '@earthkit/weather/react'
import { useMemo, useState } from 'react'

import { elevationAttribution, elevationTilesUrl, rasterBasemapStyle, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'

/** Along a coast, low enough for the waves, high enough to see the clouds over the sea. */
const VIEWS = placesFor<Place>(
  [
    { name: 'Coast', view: { longitudeDegrees: 0.196, latitudeDegrees: 49.713, heightMeters: 0, distanceMeters: 1500, headingDegrees: 300, pitchDegrees: -6 } },
    { name: 'Above the clouds', view: { longitudeDegrees: -1.5, latitudeDegrees: 49.9, heightMeters: 0, distanceMeters: 40_000, headingDegrees: 290, pitchDegrees: -15 } },
    { name: 'Region', view: { longitudeDegrees: -2, latitudeDegrees: 49, heightMeters: 0, distanceMeters: 600_000, headingDegrees: 0, pitchDegrees: -50 } },
  ],
  [
    { name: 'Fixture sea', view: { longitudeDegrees: -60, latitudeDegrees: -7.5, heightMeters: 0, distanceMeters: 1500, headingDegrees: 60, pitchDegrees: -6 } },
    { name: 'Above the clouds', view: { longitudeDegrees: -60, latitudeDegrees: -7.5, heightMeters: 0, distanceMeters: 40_000, headingDegrees: 60, pitchDegrees: -15 } },
    { name: 'Region', view: { longitudeDegrees: -60, latitudeDegrees: -7.5, heightMeters: 0, distanceMeters: 600_000, headingDegrees: 0, pitchDegrees: -50 } },
  ],
)

const PRESETS = Object.keys(WEATHER_PRESETS) as WeatherPreset[]

/** `?weather=storm` opens on a preset, for the browser checks and shared links. */
const requestedPreset = new URLSearchParams(location.search).get('weather') as WeatherPreset | null

/**
 * With the cloud layer drawn, until the clouds set the atmosphere's `sunOcclusion` themselves, the sky stays in full sun
 * under a thick deck: lower the exposure with the cover, from the atmosphere's default 10 to 4 under full cloud. Without
 * the layer, the weather's `sunOcclusion` darkens the sky instead.
 */
const exposureForCover = (cloudCover: number): number => 10 - 6 * cloudCover * cloudCover

/**
 * `?example=weather`: `@earthkit/weather`'s one setting driving the clouds, the sea and the haze together. Pick a preset,
 * or change the cover and the wind (live) and the visibility (remounts the atmosphere when the slider is released).
 */
export function WeatherExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [view, setView] = useState(VIEWS[0]!)
  const [settings, setSettings] = useState<WeatherSettings>({ preset: requestedPreset !== null && PRESETS.includes(requestedPreset) ? requestedPreset : 'fair' })
  // `?cloudLayer=0` opens without the cloud layer.
  const [cloudLayer, setCloudLayer] = useState(() => new URLSearchParams(location.search).get('cloudLayer') !== '0')
  // Without a cloud layer, the sea takes the cover itself and the atmosphere the overcast's light.
  const weather = useWeather(settings, { cloudLayer, cloudShadows: cloudLayer })
  const [visibilityDraft, setVisibilityDraft] = useState<number | null>(null)
  const style = useMemo(() => rasterBasemapStyle(), [])
  const { state } = weather
  const commitVisibility = () => {
    if (visibilityDraft === null) return
    setSettings({ ...settings, visibilityMeters: visibilityDraft })
    setVisibilityDraft(null)
  }
  const visibility = visibilityDraft ?? state.visibilityMeters

  return (
    <ExampleShell
      title="Weather"
      description="One weather drives the clouds, the wind on the sea and its foam, and the haze. Cover and wind change live; a new visibility rebuilds the sky."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      terrain={
        useFixtures ? (
          <QuantizedMeshSource url={`${import.meta.env.BASE_URL}fixtures/terrain-water/`} />
        ) : (
          <RasterDemSource url={elevationTilesUrl} encoding="terrarium" maximumZoom={15} flattenBelowSeaLevel attribution={elevationAttribution} />
        )
      }
      atmosphereParameters={weather.atmosphereParameters}
      atmosphereKey={weather.atmosphereKey}
      atmosphereExposure={cloudLayer ? exposureForCover(state.cloudCover) : undefined}
      atmosphereSunOcclusion={weather.sunOcclusion}
      panel={
        <>
          <div className="example-buttons">
            {VIEWS.map(place => (
              <button key={place.name} type="button" aria-pressed={place === view} onClick={() => (setView(place), flyToPlace(earth, place))}>
                {place.name}
              </button>
            ))}
          </div>
          <div className="example-buttons">
            {PRESETS.map(preset => (
              <button key={preset} type="button" aria-pressed={settings.preset === preset && Object.keys(settings).length === 1} onClick={() => (setVisibilityDraft(null), setSettings({ preset }))}>
                {preset}
              </button>
            ))}
          </div>
          <div className="example-buttons">
            <button type="button" aria-pressed={cloudLayer} onClick={() => setCloudLayer(!cloudLayer)}>
              Cloud layer
            </button>
          </div>
          <label className="example-field">
            Cloud cover
            <input type="range" min={0} max={1} step={0.05} value={state.cloudCover} onChange={event => setSettings({ ...settings, cloudCover: Number(event.target.value) })} />
            <output>{Math.round(state.cloudCover * 100)} %</output>
          </label>
          <label className="example-field">
            Wind
            <input type="range" min={0} max={30} step={1} value={state.windSpeedMetersPerSecond} onChange={event => setSettings({ ...settings, windSpeedMetersPerSecond: Number(event.target.value) })} />
            <output>{state.windSpeedMetersPerSecond} m/s</output>
          </label>
          <label className="example-field">
            From
            <input type="range" min={0} max={359} step={15} value={state.windDirectionDegrees} onChange={event => setSettings({ ...settings, windDirectionDegrees: Number(event.target.value) })} />
            <output>{state.windDirectionDegrees}°</output>
          </label>
          <label className="example-field">
            Visibility
            <input
              type="range"
              min={2000}
              max={100_000}
              step={1000}
              value={visibility}
              onChange={event => setVisibilityDraft(Number(event.target.value))}
              onPointerUp={commitVisibility}
              onKeyUp={commitVisibility}
              onPointerCancel={commitVisibility}
              onBlur={commitVisibility}
            />
            <output>{Math.round(visibility / 1000)} km</output>
          </label>
          <p>
            Haze: {state.aerosol}. Clouds {(state.cloudAltitudeMeters / 1000).toFixed(1)} km up, {(state.cloudThicknessMeters / 1000).toFixed(1)} km deep.
          </p>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      {cloudLayer ? <Clouds {...weather.clouds} /> : null}
      <Water preset="open-ocean" {...weather.water} />
    </ExampleShell>
  )
}
