import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { CloudCoverageMap, type CloudQuality, type Clouds as CloudsImpl } from '@earthkit/clouds'
import { CloudCoverageSource, Clouds } from '@earthkit/clouds/react'
import { useEffect, useMemo, useState } from 'react'

import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, type Place } from './places'

declare global {
  interface Window {
    clouds?: CloudsImpl
    CloudCoverageMap?: typeof CloudCoverageMap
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
 * A coverage map painted from the climate's cloud belts (plate carrée, 512 × 256): the cloudy band along the equator
 * (the intertropical convergence zone), the clear subtropics where the deserts are, and the storm tracks of the middle
 * latitudes, broken into patches. Stands in for a satellite cloud product an app would pass by URL.
 */
function paintClimateCoverage(): string {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 256
  const context = canvas.getContext('2d')!
  const gradient = context.createLinearGradient(0, 0, 0, 256)
  // Latitude 90° N at the top to 90° S at the bottom: grey values are the cover.
  for (const [latitude, cover] of [[90, 0.5], [60, 0.85], [45, 0.7], [30, 0.15], [15, 0.3], [5, 0.9], [-5, 0.8], [-15, 0.3], [-30, 0.1], [-45, 0.75], [-60, 0.9], [-90, 0.4]] as const) {
    const grey = Math.round(cover * 255)
    gradient.addColorStop((90 - latitude) / 180, `rgb(${grey}, ${grey}, ${grey})`)
  }
  context.fillStyle = gradient
  context.fillRect(0, 0, 512, 256)
  // Breaks along the belts, so the map is not a set of rings.
  for (let index = 0; index < 60; index++) {
    const x = (index * 197) % 512
    const y = 20 + ((index * 89) % 216)
    context.fillStyle = index % 2 === 0 ? 'rgba(0, 0, 0, 0.35)' : 'rgba(255, 255, 255, 0.25)'
    context.beginPath()
    context.ellipse(x, y, 30 + (index % 5) * 8, 10 + (index % 3) * 5, 0, 0, Math.PI * 2)
    context.fill()
  }
  return canvas.toDataURL()
}

/**
 * `?example=clouds`: `@earthkit/clouds` with no input, procedural clouds over the whole globe, lit by the atmosphere's
 * sun and sky, hazed with its air and shading the ground. Fly from orbit to under the clouds and change their coverage,
 * height, thickness, wind and shadows, or draw the cover from a map (here one painted from the climate's cloud belts).
 */
export function CloudsExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [clouds, setClouds] = useState<CloudsImpl | null>(null)
  const [view, setView] = useState(VIEWS[0]!)
  const [coverage, setCoverage] = useState(0.5)
  const [altitudeMeters, setAltitudeMeters] = useState(3000)
  const [densityScale, setDensityScale] = useState(1)
  const [thicknessMeters, setThicknessMeters] = useState(1500)
  const [windMetersPerSecond, setWindMetersPerSecond] = useState(20)
  const [mapped, setMapped] = useState(false)
  const [shadows, setShadows] = useState(true)
  // `?cloudQuality=high` (or ultra, low) sets the quality; it is read once, so changing it remounts the clouds.
  const [quality, setQuality] = useState<CloudQuality | 'auto'>(() => (new URLSearchParams(location.search).get('cloudQuality') as CloudQuality | null) ?? 'auto')
  // 'auto' resolves to ultra on desktops (dropping to high if too slow) and to low on phones.
  const volumetric = (clouds?.quality ?? quality) === 'ultra'
  const style = useMemo(() => rasterBasemapStyle(), [])
  const coverageUrl = useMemo(() => (mapped ? paintClimateCoverage() : null), [mapped])

  useEffect(() => {
    if (clouds === null) return
    window.clouds = clouds // the browser checks read clouds.state
    window.CloudCoverageMap = CloudCoverageMap // and give it coverage maps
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
          <div className="example-buttons">
            <button type="button" aria-pressed={!mapped} onClick={() => setMapped(false)}>
              Procedural
            </button>
            <button type="button" aria-pressed={mapped} onClick={() => setMapped(true)}>
              Coverage map
            </button>
          </div>
          <div className="example-buttons">
            <button type="button" aria-pressed={shadows} onClick={() => setShadows(!shadows)}>
              Shadows on the ground
            </button>
            <button type="button" aria-pressed={volumetric} onClick={() => setQuality(volumetric ? 'high' : 'ultra')}>
              Volumetric (ultra)
            </button>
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
            <input type="range" min={0} max={5000} step={100} value={thicknessMeters} onChange={event => setThicknessMeters(Number(event.target.value))} />
            <output>{(thicknessMeters / 1000).toFixed(1)} km</output>
          </label>
          <label className="example-field">
            Density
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
      <Clouds key={quality} ref={setClouds} quality={quality} coverage={coverage} altitudeMeters={altitudeMeters} densityScale={densityScale} thicknessMeters={thicknessMeters} windMetersPerSecond={windMetersPerSecond} shadows={shadows}>
        {coverageUrl === null ? null : <CloudCoverageSource url={coverageUrl} />}
      </Clouds>
    </ExampleShell>
  )
}
