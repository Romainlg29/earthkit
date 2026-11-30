import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { Clouds as CloudsImpl } from '@earthkit/clouds'
import { Clouds } from '@earthkit/clouds/react'
import { useEffect, useMemo, useState } from 'react'

import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, type Place } from './places'

declare global {
  interface Window {
    clouds?: CloudsImpl
  }
}

/** From orbit down to under the clouds: the same shell is seen from above, across and below. */
const VIEWS: Place[] = [
  { name: 'From orbit', view: { longitudeDegrees: -30, latitudeDegrees: 25, heightMeters: 0, distanceMeters: 12_000_000, headingDegrees: 0, pitchDegrees: -90 } },
  { name: 'A region', view: { longitudeDegrees: -5, latitudeDegrees: 45, heightMeters: 0, distanceMeters: 900_000, headingDegrees: 20, pitchDegrees: -45 } },
  { name: 'Above the clouds', view: { longitudeDegrees: 2.35, latitudeDegrees: 48.85, heightMeters: 0, distanceMeters: 40_000, headingDegrees: 250, pitchDegrees: -12 } },
  { name: 'Under the clouds', view: { longitudeDegrees: 2.35, latitudeDegrees: 48.85, heightMeters: 0, distanceMeters: 400, headingDegrees: 250, pitchDegrees: -2 } },
]

/**
 * `?example=clouds`: `@earthkit/clouds` with no input, procedural clouds over the whole globe, lit by the atmosphere's
 * sun and sky and hazed with its air. Fly from orbit to under the clouds and change their coverage, height, thickness
 * and wind.
 */
export function CloudsExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [clouds, setClouds] = useState<CloudsImpl | null>(null)
  const [view, setView] = useState(VIEWS[0]!)
  const [coverage, setCoverage] = useState(0.5)
  const [altitudeMeters, setAltitudeMeters] = useState(3000)
  const [densityScale, setDensityScale] = useState(1)
  const [windMetersPerSecond, setWindMetersPerSecond] = useState(20)
  const style = useMemo(() => rasterBasemapStyle(), [])

  useEffect(() => {
    if (clouds === null) return
    window.clouds = clouds // the browser checks read clouds.state
  }, [clouds])

  return (
    <ExampleShell
      title="Clouds"
      description="A cloud layer over the whole globe, procedural by default: lit by the sun and sky at its height, bright on top and grey beneath, hazed by the air."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={
        <>
          <div className="example-buttons">
            {VIEWS.map(place => (
              <button key={place.name} type="button" aria-pressed={place === view} onClick={() => (setView(place), flyToPlace(earth, place))}>
                {place.name}
              </button>
            ))}
          </div>
          <label className="example-field">
            Coverage
            <input type="range" min={0} max={1} step={0.05} value={coverage} onChange={event => setCoverage(Number(event.target.value))} />
            <output>{Math.round(coverage * 100)} %</output>
          </label>
          <label className="example-field">
            Altitude
            <input type="range" min={500} max={12_000} step={100} value={altitudeMeters} onChange={event => setAltitudeMeters(Number(event.target.value))} />
            <output>{(altitudeMeters / 1000).toFixed(1)} km</output>
          </label>
          <label className="example-field">
            Thickness
            <input type="range" min={0.1} max={3} step={0.1} value={densityScale} onChange={event => setDensityScale(Number(event.target.value))} />
            <output>{densityScale.toFixed(1)}×</output>
          </label>
          <label className="example-field">
            Wind
            <input type="range" min={-60} max={60} step={5} value={windMetersPerSecond} onChange={event => setWindMetersPerSecond(Number(event.target.value))} />
            <output>{windMetersPerSecond} m/s</output>
          </label>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <Clouds ref={setClouds} coverage={coverage} altitudeMeters={altitudeMeters} densityScale={densityScale} windMetersPerSecond={windMetersPerSecond} />
    </ExampleShell>
  )
}
