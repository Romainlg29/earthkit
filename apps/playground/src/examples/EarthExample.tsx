import type { Earth as EarthImpl } from '@earthkit/globe'
import { GeoJsonSource, Imagery, MapStyleSource, StyleLayer } from '@earthkit/globe/react'
import { CloudShadows, Clouds } from '@earthkit/clouds/react'
import { useMemo, useState, type ComponentProps } from 'react'

import { SelectControl, SliderControl, SwitchControl } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, type Place } from './places'

const VIEWS: Place[] = [
  { name: 'Western Alps', view: { center: [7.1, 45.35, 0], distanceMeters: 260_000, headingDegrees: 15, pitchDegrees: -32 } },
  { name: 'Mont Blanc', view: { center: [6.865, 45.83, 3000], distanceMeters: 22_000, headingDegrees: 150, pitchDegrees: -18 } },
  { name: 'Whole Earth', view: { center: [8, 35, 0], distanceMeters: 14_000_000, headingDegrees: 0, pitchDegrees: -90 } },
]

/** A small app dataset: a road trip around Mont Blanc, a line and its stops. */
const ROAD_TRIP: ComponentProps<typeof GeoJsonSource>['data'] = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'Road trip' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [6.1432, 46.2044],
          [6.6413, 46.0662],
          [6.8694, 45.9237],
          [6.9706, 45.7967],
          [7.3206, 45.7376],
          [7.5376, 45.9836],
          [7.7491, 46.0207],
        ],
      },
    },
    ...[
      { name: 'Geneva', at: [6.1432, 46.2044] },
      { name: 'Chamonix', at: [6.8694, 45.9237] },
      { name: 'Courmayeur', at: [6.9706, 45.7967] },
      { name: 'Aosta', at: [7.3206, 45.7376] },
      { name: 'Zermatt', at: [7.7491, 46.0207] },
    ].map(stop => ({ type: 'Feature' as const, properties: { name: stop.name }, geometry: { type: 'Point' as const, coordinates: stop.at } })),
  ],
}

const RoadTrip = ({ style, visibility }: { style: ReturnType<typeof rasterBasemapStyle>; visibility: 'visible' | 'none' }) => (
  <Imagery>
    <MapStyleSource style={style}>
      <GeoJsonSource id="road-trip" data={ROAD_TRIP}>
        <StyleLayer
          id="road-trip-line"
          type="line"
          filter={['==', ['geometry-type'], 'LineString']}
          layout={{ visibility, 'line-cap': 'round', 'line-join': 'round' }}
          paint={{ 'line-color': '#ffffff', 'line-width': 3, 'line-opacity': 0.9 }}
        />
        <StyleLayer
          id="road-trip-stops"
          type="circle"
          filter={['==', ['geometry-type'], 'Point']}
          layout={{ visibility }}
          paint={{ 'circle-color': '#111111', 'circle-radius': 6, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }}
        />
        <StyleLayer
          id="road-trip-names"
          type="symbol"
          filter={['==', ['geometry-type'], 'Point']}
          layout={{ visibility, 'text-field': '{name}', 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.9] }}
          paint={{ 'text-color': '#ffffff', 'text-halo-color': '#111111', 'text-halo-width': 1.5 }}
        />
      </GeoJsonSource>
    </MapStyleSource>
  </Imagery>
)

/**
 * `?example=earth`, the playground's first page: the globe with terrain, the atmosphere, a cloud layer and a few
 * features from app data, with as little code as it takes.
 */
export const EarthExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [view, setView] = useState(VIEWS[0]!)
  const [clouds, setClouds] = useState(true)
  const [coverage, setCoverage] = useState(0.4)
  const [roadTrip, setRoadTrip] = useState(true)
  const style = useMemo(() => rasterBasemapStyle(), [])
  const visibility = roadTrip ? 'visible' : 'none'

  return (
    <ExampleShell
      title="Earth"
      description="The globe with terrain, the sky, a layer of clouds and a small GeoJSON dataset on top: a road trip around Mont Blanc."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={
        <>
          <SelectControl
            label="View"
            value={view.name}
            options={VIEWS.map(place => ({ value: place.name, label: place.name }))}
            onValueChange={name => {
              const place = VIEWS.find(candidate => candidate.name === name)!

              setView(place)
              flyToPlace(earth, place)
            }}
          />
          <SwitchControl label="Clouds" checked={clouds} onCheckedChange={setClouds} />
          <SliderControl
            label="Cloud coverage"
            value={coverage}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setCoverage}
            format={value => `${Math.round(value * 100)} %`}
            disabled={!clouds}
          />
          <SwitchControl label="Road trip (GeoJSON)" checked={roadTrip} onCheckedChange={setRoadTrip} />
        </>
      }
    >
      <RoadTrip style={style} visibility={visibility} />
      {clouds ? (
        <Clouds coverage={coverage}>
          <CloudShadows />
        </Clouds>
      ) : null}
    </ExampleShell>
  )
}
