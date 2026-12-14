import type { Earth as EarthImpl } from '@earthkit/globe'
import { resolveWeatherState, WEATHER_PRESETS, type WeatherPreset, type WeatherSettings } from '@earthkit/weather'
import { useCallback, useMemo, useState } from 'react'

import { ControlStatus, SelectControl, SliderControl, SwitchControl } from './controls'
import { flyToPlace, placesFor, type Place } from './places'

/** Along a coast, low enough for the waves, high enough to see the clouds over the sea. */
export const VIEWS = placesFor<Place>(
  [
    { name: 'Coast', view: { center: [0.196, 49.713, 0], distanceMeters: 1500, headingDegrees: 300, pitchDegrees: -6 } },
    { name: 'Above the clouds', view: { center: [-1.5, 49.9, 0], distanceMeters: 40_000, headingDegrees: 290, pitchDegrees: -15 } },
    { name: 'Region', view: { center: [-2, 49, 0], distanceMeters: 600_000, headingDegrees: 0, pitchDegrees: -50 } },
  ],
  [
    { name: 'Fixture sea', view: { center: [-60, -7.5, 0], distanceMeters: 1500, headingDegrees: 60, pitchDegrees: -6 } },
    { name: 'Above the clouds', view: { center: [-60, -7.5, 0], distanceMeters: 40_000, headingDegrees: 60, pitchDegrees: -15 } },
    { name: 'Region', view: { center: [-60, -7.5, 0], distanceMeters: 600_000, headingDegrees: 0, pitchDegrees: -50 } },
  ],
)

export const PRESETS = Object.keys(WEATHER_PRESETS) as WeatherPreset[]
const PRESET_OPTIONS = PRESETS.map(preset => ({ value: preset, label: preset }))
const VIEW_OPTIONS = VIEWS.map(place => ({ value: place.name, label: place.name }))

interface WeatherPanelProps {
  earth: EarthImpl | null
  settings: WeatherSettings
  onSettings: (settings: WeatherSettings) => void
  cloudLayer: boolean
  onCloudLayer: (cloudLayer: boolean) => void
}

/** The place and weather selects. Made again only when what they show changes: Radix's selects are costly to render. */
const useWeatherSelects = ({ earth, settings, onSettings }: WeatherPanelProps, onPreset: () => void) => {
  const [view, setView] = useState(VIEWS[0]!)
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
          onPreset()
          onSettings({ preset: preset as WeatherPreset })
        }}
      />
    ),
    [presetValue, onPreset, onSettings],
  )

  return { placeSelect, presetSelect }
}

type ResolvedWeather = ReturnType<typeof resolveWeatherState>

interface SlidersProps {
  state: ResolvedWeather
  settings: WeatherSettings
  onSettings: (settings: WeatherSettings) => void
}

/** Cloud cover and the wind: live, written into the settings. */
const CloudAndWindSliders = ({ state, settings, onSettings: setSettings }: SlidersProps) => (
  <>
    <SliderControl
      label="Cloud cover"
      value={state.cloudCover}
      min={0}
      max={1}
      step={0.05}
      onValueChange={cloudCover => setSettings({ ...settings, cloudCover })}
      format={value => `${Math.round(value * 100)} %`}
    />
    <SliderControl
      label="Wind"
      value={state.windSpeedMetersPerSecond}
      min={0}
      max={30}
      step={1}
      onValueChange={windSpeedMetersPerSecond => setSettings({ ...settings, windSpeedMetersPerSecond })}
      format={value => `${value} m/s`}
    />
    <SliderControl
      label="From"
      value={state.windDirectionDegrees}
      min={0}
      max={359}
      step={15}
      onValueChange={windDirectionDegrees => setSettings({ ...settings, windDirectionDegrees })}
      format={value => `${value}°`}
    />
  </>
)

/** Rain or snow and lightning: live, written into the settings. */
const PrecipitationSliders = ({ state, settings, onSettings: setSettings }: SlidersProps) => (
  <>
    <SliderControl
      label="Rain or snow"
      value={state.precipitationMillimetersPerHour}
      min={0}
      max={30}
      step={0.5}
      onValueChange={precipitationMillimetersPerHour =>
        setSettings({ ...settings, precipitation: state.precipitation === 'none' ? 'rain' : state.precipitation, precipitationMillimetersPerHour })
      }
      format={value => `${value} mm/h`}
    />
    <SliderControl
      label="Lightning"
      value={state.lightningFlashesPerMinute}
      min={0}
      max={30}
      step={1}
      onValueChange={lightningFlashesPerMinute => setSettings({ ...settings, lightningFlashesPerMinute })}
      format={value => `${value} / min`}
    />
  </>
)

/** The weather panel: place, preset, cloud layer and the sliders of the resolved weather. */
export const WeatherPanel = (props: WeatherPanelProps) => {
  const { settings, onSettings: setSettings, cloudLayer, onCloudLayer: setCloudLayer } = props
  const [visibilityDraft, setVisibilityDraft] = useState<number | null>(null)
  const state = useMemo(() => resolveWeatherState(settings), [settings])
  const clearDraft = useCallback(() => setVisibilityDraft(null), [])
  const { placeSelect, presetSelect } = useWeatherSelects(props, clearDraft)
  const commitVisibility = () => {
    if (visibilityDraft === null) return

    setSettings({ ...settings, visibilityMeters: visibilityDraft })
    setVisibilityDraft(null)
  }
  const visibility = visibilityDraft ?? state.visibilityMeters

  return (
    <>
      {placeSelect}
      {presetSelect}
      <SwitchControl label="Cloud layer" checked={cloudLayer} onCheckedChange={setCloudLayer} />
      <CloudAndWindSliders state={state} settings={settings} onSettings={setSettings} />
      {/* The slider takes no pointer or blur handlers, so they listen on its wrapper: the visibility applies when the drag or key press ends. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the handlers only catch what the slider inside bubbles up */}
      <div onPointerUp={commitVisibility} onKeyUp={commitVisibility} onPointerCancel={commitVisibility} onBlur={commitVisibility}>
        <SliderControl
          label="Visibility"
          value={visibility}
          min={2000}
          max={100_000}
          step={1000}
          onValueChange={setVisibilityDraft}
          format={value => `${Math.round(value / 1000)} km`}
        />
      </div>
      <PrecipitationSliders state={state} settings={settings} onSettings={setSettings} />
      <ControlStatus>
        Haze: {state.aerosol}. Clouds {(state.cloudAltitudeMeters / 1000).toFixed(1)} km up, {(state.cloudThicknessMeters / 1000).toFixed(1)} km deep.
      </ControlStatus>
    </>
  )
}
