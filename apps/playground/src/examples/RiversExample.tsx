import type { Earth as EarthImpl, MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { StyleSpecification } from '@earthkit/globe/vector'
import type { InlandWater as InlandWaterImpl, InlandWaterData, InlandWaterSource } from '@earthkit/water'
import { InlandWater } from '@earthkit/water/react'
import { useEffect, useMemo, useState } from 'react'

import { SliderControl, SwitchControl } from './controls'
import { rasterBasemapStyle, useFixtures, vectorSchema } from './data'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import { placesFor } from './places'

declare global {
  interface Window {
    inlandWater?: InlandWaterImpl | null
  }
}

const VIEWS = placesFor(
  [
    { name: 'Aare, Interlaken', view: { center: [7.853, 46.688, 565], distanceMeters: 700, headingDegrees: 60, pitchDegrees: -18 } },
    { name: 'Verdon gorge', view: { center: [6.33, 43.757, 560], distanceMeters: 900, headingDegrees: 40, pitchDegrees: -30 } },
    { name: 'Rhine falls', view: { center: [8.6155, 47.6778, 370], distanceMeters: 500, headingDegrees: 20, pitchDegrees: -22 } },
    { name: 'Seine meanders', view: { center: [1.4, 49.245, 10], distanceMeters: 6000, headingDegrees: 0, pitchDegrees: -30 } },
  ],
  [
    { name: 'River', view: { center: [20, 5, 845], distanceMeters: 260, headingDegrees: 30, pitchDegrees: -16 } },
    { name: 'Lake', view: { center: [20.0035, 5.004, 845], distanceMeters: 700, headingDegrees: 30, pitchDegrees: -30 } },
  ],
)

/** A river winding into a lake at the fixture's hills, where the browser checks can reach no map service. */
const fixtureWater = (): InlandWaterData => {
  const [longitude, latitude] = VIEWS[0]!.view.center
  const river = Array.from({ length: 60 }, (_value, index) => {
    const along = index / 30 - 1

    return [longitude + along * 0.004 + Math.sin(along * 7) * 0.0006, latitude + along * 0.004 + Math.cos(along * 7) * 0.0003]
  })
  const lake = Array.from({ length: 41 }, (_value, index) => {
    const angle = (index / 40) * Math.PI * 2
    const radius = 0.0016 + Math.sin(angle * 3) * 0.0003

    return [longitude + 0.0045 + Math.cos(angle) * radius, latitude + 0.0052 + Math.sin(angle) * radius]
  })

  return {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { class: 'river', width: 26 }, geometry: { type: 'LineString', coordinates: river } },
      { type: 'Feature', properties: { class: 'lake' }, geometry: { type: 'Polygon', coordinates: [lake] } },
    ],
  }
}

/** Satellite imagery, and the vector map's water read but not drawn: `<InlandWater>` queries both of its layers. */
const riverStyle = (): StyleSpecification => {
  const basemap = rasterBasemapStyle()

  if (useFixtures) return basemap

  return {
    ...basemap,
    sources: { ...basemap.sources, map: vectorSchema.source },
    layers: [
      ...basemap.layers,
      { id: 'water', type: 'fill', source: 'map', 'source-layer': 'water', layout: { visibility: 'none' } },
      { id: 'waterway', type: 'line', source: 'map', 'source-layer': 'waterway', layout: { visibility: 'none' } },
    ],
  }
}

const FIXTURE_WATER = useFixtures ? fixtureWater() : null

interface RiverState {
  shown: boolean
  flowSpeedFactor: number
  silt: number
  windSpeedMetersPerSecond: number
}

interface RiversPanelProps {
  earth: EarthImpl | null
  state: RiverState
  onChange: (changes: Partial<RiverState>) => void
}

const RiversPanel = ({ earth, state, onChange }: RiversPanelProps) => (
  <>
    <PlaceSelect label="Place" places={VIEWS} earth={earth} />
    <SwitchControl label="Water" checked={state.shown} onCheckedChange={shown => onChange({ shown })} />
    <SliderControl
      label="Flow"
      value={state.flowSpeedFactor}
      min={0}
      max={4}
      step={0.1}
      onValueChange={flowSpeedFactor => onChange({ flowSpeedFactor })}
      format={value => `× ${value.toFixed(1)}`}
    />
    <SliderControl
      label="Silt"
      value={state.silt}
      min={0}
      max={1}
      step={0.05}
      onValueChange={silt => onChange({ silt })}
      format={value => `${Math.round(value * 100)} %`}
    />
    <SliderControl
      label="Wind"
      value={state.windSpeedMetersPerSecond}
      min={0}
      max={15}
      step={1}
      onValueChange={windSpeedMetersPerSecond => onChange({ windSpeedMetersPerSecond })}
      format={value => `${value} m/s`}
    />
  </>
)

/**
 * `?example=rivers`: `<InlandWater>` from `@earthkit/water/react` on the rivers and lakes of OpenStreetMap: the water
 * runs along each river's line, breaks where the bed drops, and lies still on the lakes but for the wind.
 */
export const RiversExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  const [water, setWater] = useState<InlandWaterImpl | null>(null)
  const [{ shown, ...settings }, setState] = useState<RiverState>({ shown: true, flowSpeedFactor: 1, silt: 0.05, windSpeedMetersPerSecond: 3 })
  const style = useMemo(riverStyle, [])
  const source = useMemo<InlandWaterSource | null>(
    () => (useFixtures || mapStyleSource === null ? null : { mapStyleSource, sourceId: 'map', waterFilter: ['!=', ['get', 'class'], 'ocean'] }),
    [mapStyleSource],
  )

  useEffect(() => {
    window.inlandWater = water
  }, [water])

  return (
    <ExampleShell
      title="Rivers and lakes"
      description="Rivers run along their lines on the map, and white where the bed drops. Lakes lie still but for the wind."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={<RiversPanel earth={earth} state={{ shown, ...settings }} onChange={changes => setState(previous => ({ ...previous, ...changes }))} />}
    >
      <Imagery>
        <MapStyleSource ref={setMapStyleSource} style={style} />
      </Imagery>
      {shown ? <InlandWater ref={setWater} data={FIXTURE_WATER} source={source} {...settings} /> : null}
    </ExampleShell>
  )
}
