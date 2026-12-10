import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { CloudCoverageMap, type CloudQuality, type CloudType, type Clouds as CloudsImpl } from '@earthkit/clouds'
import { CloudCoverageSource, Clouds, CloudShadows } from '@earthkit/clouds/react'
import { useEffect, useMemo, useState } from 'react'

import { SegmentedControl, SelectControl, SliderControl, SwitchControl } from './controls'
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
  { name: 'From orbit', view: { center: [-30, 25, 0], distanceMeters: 12_000_000, headingDegrees: 0, pitchDegrees: -90 } },
  { name: 'A region', view: { center: [-5, 45, 0], distanceMeters: 900_000, headingDegrees: 20, pitchDegrees: -45 } },
  { name: 'Above the clouds', view: { center: [2.35, 48.85, 0], distanceMeters: 40_000, headingDegrees: 250, pitchDegrees: -12 } },
  { name: 'Under the clouds', view: { center: [2.35, 48.85, 0], distanceMeters: 400, headingDegrees: 250, pitchDegrees: -2 } },
]

/**
 * A coverage map painted from the climate's cloud belts (plate carrée, 512 × 256): the cloudy band along the equator
 * (the intertropical convergence zone), the clear subtropics where the deserts are, and the storm tracks of the middle
 * latitudes, broken into patches. Stands in for a satellite cloud product an app would pass by URL.
 */
const paintClimateCoverage = async (): Promise<string> => {
  // Off screen and kept on the CPU, encoded asynchronously: a PNG encode of an on-screen canvas blocked the page.
  const canvas = new OffscreenCanvas(512, 256)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  const gradient = context.createLinearGradient(0, 0, 0, 256)

  // Latitude 90° N at the top to 90° S at the bottom: grey values are the cover.
  for (const [latitude, cover] of [
    [90, 0.5],
    [60, 0.85],
    [45, 0.7],
    [30, 0.15],
    [15, 0.3],
    [5, 0.9],
    [-5, 0.8],
    [-15, 0.3],
    [-30, 0.1],
    [-45, 0.75],
    [-60, 0.9],
    [-90, 0.4],
  ] as const) {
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

  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

/** The painted coverage map's URL while `mapped`, null otherwise (painted once, freed when the example unmounts). */
const useClimateCoverage = (mapped: boolean): string | null => {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!mapped || url !== null) return

    let cancelled = false

    void paintClimateCoverage().then(
      painted => {
        if (cancelled) URL.revokeObjectURL(painted)
        else setUrl(painted)
      },
      (error: unknown) => console.warn('The example could not paint its coverage map.', error),
    )

    return () => void (cancelled = true)
  }, [mapped, url])
  useEffect(() => () => void (url !== null && URL.revokeObjectURL(url)), [url])

  return mapped ? url : null
}

/**
 * `?example=clouds`: `@earthkit/clouds` with no input, procedural clouds over the whole globe, lit by the atmosphere's
 * sun and sky, hazed with its air and shading the ground. Fly from orbit to under the clouds and change their coverage,
 * height, thickness, wind and shadows, or draw the cover from a map (here one painted from the climate's cloud belts).
 */
export const CloudsExample = () => {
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
  // `?cloudType=stratus` (or cirrus, stratocumulus, cumulus) starts on one type; `?cirrus` adds a high cirrus layer over it.
  const [cloudType, setCloudType] = useState<CloudType | 'varied'>(
    () => (new URLSearchParams(location.search).get('cloudType') as CloudType | null) ?? 'varied',
  )
  // `?cloudQuality=high` (or ultra, low) sets the quality; it is read once, so changing it remounts the clouds.
  const [cirrusAbove, setCirrusAbove] = useState(() => new URLSearchParams(location.search).has('cirrus'))
  const [quality, setQuality] = useState<CloudQuality | 'auto'>(
    () => (new URLSearchParams(location.search).get('cloudQuality') as CloudQuality | null) ?? 'auto',
  )
  // 'auto' resolves to ultra on desktops (dropping to high if too slow) and to low on phones.
  const volumetric = (clouds?.quality ?? quality) === 'ultra'
  const style = useMemo(() => rasterBasemapStyle(), [])
  const coverageUrl = useClimateCoverage(mapped)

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
          <SegmentedControl
            label="Coverage from"
            value={mapped ? 'map' : 'procedural'}
            options={[
              { value: 'procedural', label: 'Procedural' },
              { value: 'map', label: 'Coverage map' },
            ]}
            onValueChange={value => setMapped(value === 'map')}
          />
          <SelectControl
            label="Cloud type"
            value={cloudType}
            options={[
              { value: 'varied', label: 'Varied' },
              { value: 'cirrus', label: 'Cirrus' },
              { value: 'stratus', label: 'Stratus' },
              { value: 'stratocumulus', label: 'Stratocumulus' },
              { value: 'cumulus', label: 'Cumulus' },
            ]}
            onValueChange={value => setCloudType(value as CloudType | 'varied')}
          />
          <SwitchControl label="Cirrus layer above (9 km)" checked={cirrusAbove} onCheckedChange={setCirrusAbove} />
          <SwitchControl label="Shadows on the ground" checked={shadows} onCheckedChange={setShadows} />
          <SwitchControl label="Volumetric (ultra)" checked={volumetric} onCheckedChange={checked => setQuality(checked ? 'ultra' : 'high')} />
          <SliderControl
            label="Coverage"
            value={coverage}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setCoverage}
            format={value => `${Math.round(value * 100)} %`}
          />
          <SliderControl
            label="Altitude"
            value={altitudeMeters}
            min={500}
            max={12_000}
            step={100}
            onValueChange={setAltitudeMeters}
            format={value => `${(value / 1000).toFixed(1)} km`}
          />
          <SliderControl
            label="Thickness"
            value={thicknessMeters}
            min={0}
            max={5000}
            step={100}
            onValueChange={setThicknessMeters}
            format={value => `${(value / 1000).toFixed(1)} km`}
          />
          <SliderControl
            label="Density"
            value={densityScale}
            min={0.1}
            max={3}
            step={0.1}
            onValueChange={setDensityScale}
            format={value => `${value.toFixed(1)}×`}
          />
          <SliderControl
            label="Wind"
            value={windMetersPerSecond}
            min={-60}
            max={60}
            step={5}
            onValueChange={setWindMetersPerSecond}
            format={value => `${value} m/s`}
          />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <Clouds
        key={quality}
        ref={setClouds}
        quality={quality}
        coverage={coverage}
        altitudeMeters={altitudeMeters}
        densityScale={densityScale}
        thicknessMeters={thicknessMeters}
        windMetersPerSecond={windMetersPerSecond}
        cloudType={cloudType}
      >
        {shadows ? <CloudShadows /> : null}
        {coverageUrl === null ? null : <CloudCoverageSource url={coverageUrl} />}
      </Clouds>
      {cirrusAbove ? (
        <Clouds
          key={`cirrus-${quality}`}
          name="cirrus"
          cloudType="cirrus"
          quality={quality}
          coverage={0.3}
          altitudeMeters={9000}
          thicknessMeters={0}
          windMetersPerSecond={windMetersPerSecond * 2}
          seed={5}
        >
          {shadows ? <CloudShadows /> : null}
        </Clouds>
      ) : null}
    </ExampleShell>
  )
}
