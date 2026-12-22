import type { Earth as EarthImpl } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { useMemo, useState } from 'react'

import { SelectControl, SwitchControl } from './controls'
import { vectorSchema } from './data'
import { ExampleShell } from './ExampleShell'
import { FIXTURE_PEAK, flyToPlace, placesFor, type Place } from './places'
import { TowerCrane } from './TowerCrane'

const CITIES = placesFor(
  [
    { name: 'New York', view: { center: [-74.0115, 40.7075, 10], distanceMeters: 2400, headingDegrees: 25, pitchDegrees: -28 } },
    { name: 'Hong Kong', view: { center: [114.1615, 22.2835, 20], distanceMeters: 3200, headingDegrees: 165, pitchDegrees: -22 } },
    { name: 'Tokyo', view: { center: [139.6935, 35.6905, 40], distanceMeters: 2600, headingDegrees: -35, pitchDegrees: -32 } },
    { name: 'Chicago', view: { center: [-87.627, 41.8815, 180], distanceMeters: 2600, headingDegrees: -70, pitchDegrees: -28 } },
  ],
  [FIXTURE_PEAK],
)

/**
 * A light map with buildings standing in 3D (`fill-extrusion`), tinted from warm stone to blue glass with their
 * height. Built from the OpenMapTiles `building` layer: `render_height` and `render_min_height`.
 */
const cityStyle = (): StyleSpecification => {
  const { source, water, roads, majorRoadClasses, buildings, buildingHeight, buildingBase } = vectorSchema

  return {
    version: 8,
    sources: { map: source },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#ece7de' } },
      { id: 'water', type: 'fill', source: 'map', 'source-layer': water, paint: { 'fill-color': '#9fc4e4' } },
      {
        id: 'roads',
        type: 'line',
        source: 'map',
        'source-layer': roads,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['match', ['get', 'class'], majorRoadClasses, '#f6cf7e', '#ffffff'],
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 10, 0.5, 18, 22],
        },
      },
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'map',
        'source-layer': buildings,
        minzoom: 13,
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], buildingHeight, 0, '#e3dacb', 40, '#d2c1a6', 120, '#9fb0c8', 300, '#5f83bb'],
          'fill-extrusion-height': buildingHeight,
          'fill-extrusion-base': buildingBase,
          'fill-extrusion-opacity': 1,
        },
      },
    ],
  }
}

/** `?example=city`: 3D buildings and a turning crane in four skylines, casting shadows, flown between with `earth.camera.flyTo`. */
export const CityExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [city, setCity] = useState<Place>(CITIES[0]!)
  const [shadows, setShadows] = useState(true)
  const style = useMemo(cityStyle, [])

  return (
    <ExampleShell
      title="3D buildings"
      description="Buildings from OpenStreetMap stand on the terrain, lit by the sun, tinted by height. They and the crane cast shadows: move the time of day to turn them. Drag to orbit, pinch or scroll to zoom."
      camera={CITIES[0]!.view}
      onEarth={setEarth}
      objectShadows={shadows ? {} : undefined}
      panel={
        <>
          {CITIES.length > 1 ? (
            <SelectControl
              label="City"
              value={city.name}
              options={CITIES.map(place => ({ value: place.name, label: place.name }))}
              onValueChange={name => {
                const place = CITIES.find(candidate => candidate.name === name)!

                setCity(place)
                flyToPlace(earth, place)
              }}
            />
          ) : null}
          <SwitchControl label="Shadows" checked={shadows} onCheckedChange={setShadows} />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <TowerCrane key={city.name} position={city.view.center} />
    </ExampleShell>
  )
}
