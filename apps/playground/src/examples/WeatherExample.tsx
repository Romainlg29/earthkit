import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource, QuantizedMeshSource, RasterDemSource } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds/react'
import { Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import { WEATHER_PRESETS, type WeatherPreset, type WeatherSettings } from '@earthkit/weather'
import { LensDroplets, Lightning, Precipitation } from '@earthkit/weather/effects/react'
import { useWeather } from '@earthkit/weather/react'
import { useEffect, useMemo, useState } from 'react'

import { elevationAttribution, elevationTilesUrl, rasterBasemapStyle, useFixtures } from './data'
import { ControlStatus, SelectControl, SliderControl, SwitchControl } from './controls'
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
const PRESET_OPTIONS = PRESETS.map(preset => ({ value: preset, label: preset }))
const VIEW_OPTIONS = VIEWS.map(place => ({ value: place.name, label: place.name }))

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
  useEffect(() => {
    window.setWeatherSettings = setSettings
  }, [])
  // Made again only when what they show changes, not on every step of a slider: Radix's selects are costly to render.
  const placeSelect = useMemo(
    () => (
      <SelectControl
        label="Place"
        value={view.name}
        options={VIEW_OPTIONS}
        onValueChange={name => {
          const place = VIEWS.find(candidate => candidate.name === name)!
          setView(place)
          flyToPlace(earth, place)
        }}
      />
    ),
    [view, earth],
  )
  const presetValue = settings.preset !== undefined && Object.keys(settings).length === 1 ? settings.preset : ''
  const presetSelect = useMemo(
    () => (
      <SelectControl
        label="Weather"
        placeholder="Custom"
        value={presetValue}
        options={PRESET_OPTIONS}
        onValueChange={preset => {
          setVisibilityDraft(null)
          setSettings({ preset: preset as WeatherPreset })
        }}
      />
    ),
    [presetValue],
  )

  return (
    <ExampleShell
      title="Weather"
      description="One weather drives the clouds, the wind on the sea and its foam, the haze, the fog, the rain or snow, lightning and drops on the lens. Cover, wind and visibility change live; a new visibility reloads the sky's textures."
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
      atmosphereSunOcclusion={weather.sunOcclusion}
      atmosphereHeightFog={weather.heightFog}
      panel={
        <>
          {placeSelect}
          {presetSelect}
          <SwitchControl label="Cloud layer" checked={cloudLayer} onCheckedChange={setCloudLayer} />
          <SliderControl label="Cloud cover" value={state.cloudCover} min={0} max={1} step={0.05} onValueChange={cloudCover => setSettings({ ...settings, cloudCover })} format={value => `${Math.round(value * 100)} %`} />
          <SliderControl label="Wind" value={state.windSpeedMetersPerSecond} min={0} max={30} step={1} onValueChange={windSpeedMetersPerSecond => setSettings({ ...settings, windSpeedMetersPerSecond })} format={value => `${value} m/s`} />
          <SliderControl label="From" value={state.windDirectionDegrees} min={0} max={359} step={15} onValueChange={windDirectionDegrees => setSettings({ ...settings, windDirectionDegrees })} format={value => `${value}°`} />
          {/* The slider takes no pointer or blur handlers, so they listen on its wrapper: the visibility applies when the drag or key press ends. */}
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the handlers only catch what the slider inside bubbles up */}
          <div onPointerUp={commitVisibility} onKeyUp={commitVisibility} onPointerCancel={commitVisibility} onBlur={commitVisibility}>
            <SliderControl label="Visibility" value={visibility} min={2000} max={100_000} step={1000} onValueChange={setVisibilityDraft} format={value => `${Math.round(value / 1000)} km`} />
          </div>
          <SliderControl label="Rain or snow" value={state.precipitationMillimetersPerHour} min={0} max={30} step={0.5} onValueChange={precipitationMillimetersPerHour => setSettings({ ...settings, precipitation: state.precipitation === 'none' ? 'rain' : state.precipitation, precipitationMillimetersPerHour })} format={value => `${value} mm/h`} />
          <SliderControl label="Lightning" value={state.lightningFlashesPerMinute} min={0} max={30} step={1} onValueChange={lightningFlashesPerMinute => setSettings({ ...settings, lightningFlashesPerMinute })} format={value => `${value} / min`} />
          <ControlStatus>
            Haze: {state.aerosol}. Clouds {(state.cloudAltitudeMeters / 1000).toFixed(1)} km up, {(state.cloudThicknessMeters / 1000).toFixed(1)} km deep.
          </ControlStatus>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      {cloudLayer ? <Clouds {...weather.clouds} /> : null}
      <Water preset="open-ocean" {...weather.water}>
        <WaterWaves />
        <WaterWaveMesh />
        <WaterSeafloor />
      </Water>
      <Precipitation {...weather.precipitation} />
      <Lightning {...weather.lightning} />
      <LensDroplets {...weather.lensDroplets} />
    </ExampleShell>
  )
}
