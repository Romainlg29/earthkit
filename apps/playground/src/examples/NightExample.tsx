import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { useMemo, useState } from 'react'

import { SliderControl, SwitchControl } from './controls'
import { vectorSchema } from './data'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import { FIXTURE_PEAK, placesFor } from './places'

const CITIES = placesFor(
  [
    { name: 'New York', view: { center: [-74.0115, 40.7075, 10], distanceMeters: 1700, headingDegrees: 25, pitchDegrees: -20 } },
    { name: 'Hong Kong', view: { center: [114.1615, 22.2835, 20], distanceMeters: 2400, headingDegrees: 165, pitchDegrees: -16 } },
    { name: 'Chicago', view: { center: [-87.627, 41.8815, 180], distanceMeters: 2000, headingDegrees: -70, pitchDegrees: -20 } },
    { name: 'Paris', view: { center: [2.295, 48.8735, 50], distanceMeters: 1500, headingDegrees: 120, pitchDegrees: -28 } },
  ],
  [FIXTURE_PEAK, { name: 'Fixture streets', view: { center: [138.55, 35.35, 0], distanceMeters: 14_000, headingDegrees: 20, pitchDegrees: -45 } }],
)

/** A quiet map with buildings in 3D, whose windows light up. */
const cityStyle = (): StyleSpecification => {
  const { source, water, roads, buildings, buildingHeight, buildingBase } = vectorSchema

  return {
    version: 8,
    sources: { map: source },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#8f918c' } },
      { id: 'water', type: 'fill', source: 'map', 'source-layer': water, paint: { 'fill-color': '#4d6a80' } },
      { id: 'roads', type: 'line', source: 'map', 'source-layer': roads, paint: { 'line-color': '#5c5c60', 'line-width': 2 } },
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'map',
        'source-layer': buildings,
        minzoom: 13,
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], buildingHeight, 0, '#b3a898', 60, '#a59d92', 250, '#7f8da0'],
          'fill-extrusion-height': buildingHeight,
          'fill-extrusion-base': buildingBase,
        },
      },
    ],
  }
}

/** The streets alone, drawn as the light of their lamps: `<Imagery nightLights>` shows the layer only at night. */
const streetLightStyle = (): StyleSpecification => {
  const { source, roads, majorRoadClasses } = vectorSchema

  return {
    version: 8,
    sources: { map: source },
    layers: [
      {
        id: 'glow',
        type: 'line',
        source: 'map',
        'source-layer': roads,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['match', ['get', 'class'], majorRoadClasses, '#ffb765', '#ff9d47'],
          'line-opacity': ['match', ['get', 'class'], majorRoadClasses, 0.9, 0.45],
          'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 9, 2, 13, 5, 18, 40],
          'line-blur': ['interpolate', ['exponential', 1.7], ['zoom'], 9, 1, 13, 3, 18, 28],
        },
      },
    ],
  }
}

/**
 * `?example=night`: a city after dark. `<MapStyleSource windowLights>` lights the buildings' windows as the sun sets,
 * `<Imagery nightLights>` shows a second style's streets as rows of lamps. Drag the time bar to see dusk.
 */
export const NightExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [windows, setWindows] = useState(true)
  const [litShare, setLitShare] = useState(0.4)
  const [streets, setStreets] = useState(0.35)
  const style = useMemo(cityStyle, [])
  const lamps = useMemo(streetLightStyle, [])

  return (
    <ExampleShell
      title="Cities at night"
      description="As the sun sets, windows light up floor by floor and the streets glow. Drag the time bar through dusk."
      camera={CITIES[0]!.view}
      openingSolarHours={18.7}
      onEarth={setEarth}
      panel={
        <>
          <PlaceSelect label="City" places={CITIES} earth={earth} />
          <SwitchControl label="Windows" checked={windows} onCheckedChange={setWindows} />
          <SliderControl
            label="Windows lit"
            value={litShare}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setLitShare}
            format={value => `${Math.round(value * 100)} %`}
          />
          <SliderControl
            label="Street lights"
            value={streets}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setStreets}
            format={value => `${Math.round(value * 100)} %`}
          />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} windowLights={windows ? { litShare } : false} />
      </Imagery>
      <Imagery nightLights={streets}>
        <MapStyleSource style={lamps} />
      </Imagery>
    </ExampleShell>
  )
}
