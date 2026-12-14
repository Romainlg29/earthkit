import type { Earth as EarthImpl } from '@earthkit/globe'
import { WATER_PRESETS, WATER_QUALITY_LEVELS, type WaterPreset, type WaterQuality, type WaterSettings } from '@earthkit/water'
import { useWater } from '@earthkit/water/react'
import { useEffect, useMemo, useState } from 'react'

import { useFixtures } from './data'
import { ActionButton, ActionButtons, ControlStatus, SegmentedControl, SelectControl, SliderControl, SwitchControl } from './controls'
import { trackTimestamp } from './ExampleShell'
import { requestedQuality } from './SeaParts'
import { flyToPlace, placesFor, type Place } from './places'

export interface Coast extends Place {
  /** The sea the place is known for. */
  preset: WaterPreset
}

/** Low over the water, looking along it: the waves draw within a few kilometres of the camera. */
export const COASTS = placesFor<Coast>(
  [
    { name: 'Étretat', preset: 'breeze', view: { center: [0.196, 49.713, 0], distanceMeters: 900, headingDegrees: 200, pitchDegrees: -12 } },
    { name: 'Big Sur', preset: 'open-ocean', view: { center: [-121.91, 36.37, 0], distanceMeters: 1500, headingDegrees: 230, pitchDegrees: -10 } },
    { name: 'Whitsundays', preset: 'coastal', view: { center: [149.04, -20.28, 0], distanceMeters: 2500, headingDegrees: 30, pitchDegrees: -25 } },
    { name: 'North Atlantic', preset: 'storm', view: { center: [-14, 53, 0], distanceMeters: 400, headingDegrees: 90, pitchDegrees: -12 } },
  ],
  [{ name: 'Fixture sea', preset: 'open-ocean', view: { center: [-60, -7.5, 0], distanceMeters: 300, headingDegrees: 60, pitchDegrees: -12 } }],
)

const PRESETS = Object.keys(WATER_PRESETS) as WaterPreset[]
const QUALITIES = Object.keys(WATER_QUALITY_LEVELS) as WaterQuality[]

export interface SeaSettings {
  settings: WaterSettings & { quality: WaterQuality | 'auto' }
  /** Show the seafloor from the terrain's own elevation (Terrarium), not only the shore's slope. */
  elevationSeafloor: boolean
}

/** What the panel edits: the coast, the preset, the wind, the seafloor and the seed, and the settings they make. */
export const useSeaControls = (earth: EarthImpl | null) => {
  const [coast, setCoast] = useState<Coast>(COASTS[0]!)
  const [preset, setPreset] = useState<WaterPreset>(COASTS[0]!.preset)
  // null: the preset's own wind.
  const [wind, setWind] = useState<number | null>(null)
  const [windDirection, setWindDirection] = useState(270)
  const [seafloor, setSeafloor] = useState(true)
  const [seed, setSeed] = useState(1)
  const settings = useMemo<SeaSettings>(
    () => ({
      settings: { quality: requestedQuality, preset, windSpeedMetersPerSecond: wind ?? undefined, windDirectionDegrees: windDirection, waveSeed: seed },
      elevationSeafloor: seafloor && !useFixtures,
    }),
    [preset, wind, windDirection, seed, seafloor],
  )
  const goTo = (place: Coast) => {
    setCoast(place)
    setPreset(place.preset)
    setWind(null)
    flyToPlace(earth, place)
  }
  const choosePreset = (name: WaterPreset) => {
    setPreset(name)
    setWind(null)
  }

  return { coast, preset, wind, windDirection, seafloor, seed, settings, goTo, choosePreset, setWind, setWindDirection, setSeafloor, setSeed }
}

export type SeaControls = ReturnType<typeof useSeaControls>

/** The example's panel: coast, preset, seafloor, wind, seed, quality and what the sea resolved to. */
export const SeaPanel = ({ sea }: { sea: SeaControls }) => {
  const windShown = sea.wind ?? WATER_PRESETS[sea.preset].windSpeedMetersPerSecond

  return (
    <>
      <SelectControl
        label="Coast"
        value={sea.coast.name}
        options={COASTS.map(place => ({ value: place.name, label: place.name }))}
        onValueChange={name => sea.goTo(COASTS.find(candidate => candidate.name === name)!)}
      />
      <SelectControl label="Preset" value={sea.preset} options={PRESETS.map(name => ({ value: name, label: name }))} onValueChange={sea.choosePreset} />
      <SwitchControl label="Seafloor in shallow water" checked={sea.seafloor} onCheckedChange={sea.setSeafloor} disabled={useFixtures} />
      <SliderControl label="Wind" value={windShown} min={0} max={25} step={0.5} onValueChange={sea.setWind} format={value => `${value.toFixed(0)} m/s`} />
      <SliderControl label="From" value={sea.windDirection} min={0} max={359} step={1} onValueChange={sea.setWindDirection} format={value => `${value}°`} />
      <ActionButtons>
        <ActionButton onClick={() => sea.setSeed(sea.seed + 1)}>Another sea (seed {sea.seed})</ActionButton>
      </ActionButtons>
      <QualityPicker />
      {trackTimestamp ? <GpuTimes /> : null}
      <SeaState />
    </>
  )
}

/**
 * The quality the sea draws at, and buttons to change it: `'auto'` may have picked `'minimal'` (no wave mesh) on a software
 * renderer, and `adaptiveQuality` lowers high to low when frames run slow: the store follows both.
 */
const QualityPicker = () => {
  const [quality, setQuality] = useWater(state => [state.quality, state.setQuality] as const)

  return (
    <SegmentedControl
      label="Quality"
      value={quality}
      options={QUALITIES.map(level => ({
        value: level,
        label: level,
        name: level === 'minimal' ? 'minimal (no wave mesh)' : `${level} quality`,
      }))}
      onValueChange={choice => setQuality(choice as WaterQuality)}
    />
  )
}

/**
 * `?timings`: the sea's GPU time per pass, read every half second (null until the device's timestamps come back; none
 * on devices without timestamp queries).
 */
const GpuTimes = () => {
  const water = useWater()
  const [text, setText] = useState('GPU times: waiting')

  useEffect(() => {
    const format = (milliseconds: number | null) => (milliseconds === null ? 'n/a' : `${milliseconds.toFixed(2)} ms`)
    const timer = setInterval(() => {
      const { waveFieldMilliseconds, depthCacheMilliseconds, probesMilliseconds } = water.gpuTimes

      setText(`GPU: waves ${format(waveFieldMilliseconds)}, depth cache ${format(depthCacheMilliseconds)}, probes ${format(probesMilliseconds)}`)
    }, 500)

    return () => clearInterval(timer)
  }, [water])

  return <ControlStatus>{text}</ControlStatus>
}

/** What the sea resolved to, from the store: it follows the settings above. */
const SeaState = () => {
  const [significantWaveHeightMeters, whitecapCoverage, waves] = useWater(
    state => [state.significantWaveHeightMeters, state.whitecapCoverage, state.waves] as const,
  )

  return (
    <ControlStatus>
      {waves ? `Waves of ${significantWaveHeightMeters.toFixed(1)} m (significant height)` : 'No waves'}, {(whitecapCoverage * 100).toFixed(1)} % whitecaps.
    </ControlStatus>
  )
}
