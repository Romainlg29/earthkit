import { FirstPersonController } from '@earthkit/controls'
import type { CameraController, Earth as EarthImpl } from '@earthkit/globe'
import { EarthControlsBoxZoom, EarthControlsDoubleClickZoom, Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { ScatterFeatureData } from '@earthkit/scatter'
import type { Grass as GrassImpl } from '@earthkit/scatter/grass'
import { Grass, ScatterFeatureSource } from '@earthkit/scatter/react'
import { useEffect, useState } from 'react'

import { SliderControl, SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import { placesFor, type Place } from './places'

declare global {
  interface Window {
    grass?: GrassImpl | null
  }
}

const VIEWS = placesFor<Place>(
  [
    { name: 'Alpine meadow', view: { center: [7.98, 46.6, 1950], distanceMeters: 14, headingDegrees: 150, pitchDegrees: -9 } },
    { name: 'Over the pasture', view: { center: [7.98, 46.6, 1950], distanceMeters: 420, headingDegrees: 150, pitchDegrees: -16 } },
    { name: 'Downs', view: { center: [-0.62, 50.89, 160], distanceMeters: 16, headingDegrees: 40, pitchDegrees: -8 } },
  ],
  [
    { name: 'In the grass', view: { center: [20, 5, 845], distanceMeters: 12, headingDegrees: 30, pitchDegrees: -12 } },
    { name: 'Over the pasture', view: { center: [20, 5, 845], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -18 } },
  ],
)

/** A pasture 60 m a side at the first place, for "Inside a map feature". */
const PASTURE: ScatterFeatureData = (() => {
  const [longitude, latitude] = VIEWS[0]!.view.center
  const half = 0.0003

  return {
    type: 'Feature',
    properties: { landuse: 'meadow' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [longitude - half, latitude - half],
          [longitude + half, latitude - half],
          [longitude + half, latitude + half],
          [longitude - half, latitude + half],
          [longitude - half, latitude - half],
        ],
      ],
    },
  }
})()
const STYLE = rasterBasemapStyle()

const walk = (earth: EarthImpl): CameraController => new FirstPersonController(earth)
/** Without the keyboard part, whose arrows would turn the view against the walk. */
const WALK_CONTROLS = [<EarthControlsBoxZoom key="box" />, <EarthControlsDoubleClickZoom key="double" />]

interface MeadowState {
  walking: boolean
  shown: boolean
  fenced: boolean
  bladeHeightMeters: number
  dryness: number
  windSpeedMetersPerSecond: number
}

interface GrassPanelProps {
  earth: EarthImpl | null
  state: MeadowState
  onChange: (changes: Partial<MeadowState>) => void
}

const GrassPanel = ({ earth, state, onChange }: GrassPanelProps) => {
  return (
    <>
      <PlaceSelect label="Place" places={VIEWS} earth={earth} />
      <SwitchControl label="Walk (W A S D)" checked={state.walking} onCheckedChange={walking => onChange({ walking })} />
      <SwitchControl label="Grass" checked={state.shown} onCheckedChange={shown => onChange({ shown })} />
      <SwitchControl label="Inside a map feature" checked={state.fenced} onCheckedChange={fenced => onChange({ fenced })} />
      <SliderControl
        label="Height"
        value={state.bladeHeightMeters}
        min={0.1}
        max={1.5}
        step={0.05}
        onValueChange={bladeHeightMeters => onChange({ bladeHeightMeters })}
        format={value => `${Math.round(value * 100)} cm`}
      />
      <SliderControl
        label="Dry patches"
        value={state.dryness}
        min={0}
        max={1}
        step={0.05}
        onValueChange={dryness => onChange({ dryness })}
        format={value => `${Math.round(value * 100)} %`}
      />
      <SliderControl
        label="Wind"
        value={state.windSpeedMetersPerSecond}
        min={0}
        max={20}
        step={1}
        onValueChange={windSpeedMetersPerSecond => onChange({ windSpeedMetersPerSecond })}
        format={value => `${value} m/s`}
      />
    </>
  )
}

/**
 * `?example=grass`: `<Grass>` from `@earthkit/scatter/react` on the terrain, with no data: blades around the camera, a
 * shaded meadow past them, wind and dry patches. "Inside a map feature" (or `&fenced`) keeps it to a polygon.
 */
export const GrassExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [grass, setGrass] = useState<GrassImpl | null>(null)
  const [state, setState] = useState<MeadowState>(() => ({
    walking: !new URLSearchParams(location.search).has('map'),
    shown: true,
    fenced: new URLSearchParams(location.search).has('fenced'),
    bladeHeightMeters: 0.45,
    dryness: 0.3,
    windSpeedMetersPerSecond: 6,
  }))
  const { walking, shown, fenced, ...settings } = state

  useEffect(() => {
    window.grass = grass
  }, [grass])

  return (
    <ExampleShell
      title="Grass and meadows"
      description="Grass on any terrain with no data: blades stand around the camera and bend in the gusts, and farther out the ground is shaded as the same meadow, up to the horizon."
      camera={VIEWS[0]!.view}
      createGlobeController={walking ? walk : undefined}
      controlsKey={walking ? 'walk' : 'map'}
      controls={{ children: walking ? WALK_CONTROLS : undefined }}
      onEarth={setEarth}
      panel={<GrassPanel earth={earth} state={state} onChange={changes => setState(previous => ({ ...previous, ...changes }))} />}
    >
      <Imagery>
        <MapStyleSource style={STYLE} />
      </Imagery>
      {shown ? (
        <Grass ref={setGrass} {...settings}>
          {fenced ? <ScatterFeatureSource data={PASTURE} filter={['==', ['get', 'landuse'], 'meadow']} /> : null}
        </Grass>
      ) : null}
    </ExampleShell>
  )
}
