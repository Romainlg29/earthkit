import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { Scatter as ScatterImpl } from '@earthkit/scatter'
import { Scatter } from '@earthkit/scatter/react'
import { useEffect, useMemo, useState } from 'react'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'
import { createExampleGeometry } from './scatterObjects'

declare global {
  interface Window {
    scatters?: Record<string, ScatterImpl>
  }
}

const VIEWS = placesFor<Place>(
  [
    { name: 'Black Forest', view: { longitudeDegrees: 8.1, latitudeDegrees: 47.9, heightMeters: 900, distanceMeters: 1500, headingDegrees: 30, pitchDegrees: -12 } },
    { name: 'Alpine valley', view: { longitudeDegrees: 7.75, latitudeDegrees: 46.02, heightMeters: 1700, distanceMeters: 2500, headingDegrees: 200, pitchDegrees: -14 } },
    { name: 'Above the woods', view: { longitudeDegrees: 8.1, latitudeDegrees: 47.9, heightMeters: 900, distanceMeters: 5000, headingDegrees: 30, pitchDegrees: -40 } },
  ],
  [
    { name: 'Hills', view: { longitudeDegrees: 20, latitudeDegrees: 5, heightMeters: 845, distanceMeters: 1200, headingDegrees: 30, pitchDegrees: -15 } },
    { name: 'Above the woods', view: { longitudeDegrees: 20, latitudeDegrees: 5, heightMeters: 845, distanceMeters: 4000, headingDegrees: 30, pitchDegrees: -45 } },
  ],
)

/** The example's own objects (the package ships none), made once: low-poly trees and a boulder, coloured per vertex. */
const OBJECTS = {
  conifer: createExampleGeometry('conifer'),
  broadleaf: createExampleGeometry('broadleaf'),
  rock: createExampleGeometry('rock'),
}
const MATERIAL = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9 })

/**
 * `?example=scatter`: `@earthkit/scatter` with the app's own objects and no data: conifer and broadleaf woods in patches
 * and boulders on steep ground, placed on the terrain by slope, elevation and procedural patches (the `forest`,
 * `woodland` and `boulders` rules), the same at every zoom, thinned with distance.
 */
export function ScatterExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [view, setView] = useState(VIEWS[0]!)
  const [conifers, setConifers] = useState<ScatterImpl | null>(null)
  const [broadleaves, setBroadleaves] = useState<ScatterImpl | null>(null)
  const [rocks, setRocks] = useState<ScatterImpl | null>(null)
  const [showTrees, setShowTrees] = useState(true)
  const [showRocks, setShowRocks] = useState(true)
  const [density, setDensity] = useState(0.75)
  const [patchCoverage, setPatchCoverage] = useState(0.5)
  const [maximumDistanceMeters, setMaximumDistanceMeters] = useState(6000)
  const style = useMemo(() => rasterBasemapStyle(), [])

  useEffect(() => {
    // The browser checks read and drive them.
    window.scatters = Object.fromEntries(Object.entries({ conifers, broadleaves, rocks }).filter(([, scatter]) => scatter !== null)) as Record<string, ScatterImpl>
  }, [conifers, broadleaves, rocks])

  return (
    <ExampleShell
      title="Trees and rocks"
      description="Your own trees and boulders scattered on the terrain with no data: placed by slope, elevation and procedural patches, the same at every zoom, fewer far away."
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
            <button type="button" aria-pressed={showTrees} onClick={() => setShowTrees(!showTrees)}>
              Trees
            </button>
            <button type="button" aria-pressed={showRocks} onClick={() => setShowRocks(!showRocks)}>
              Rocks
            </button>
          </div>
          <label className="example-field">
            Density
            <input type="range" min={0} max={1} step={0.05} value={density} onChange={event => setDensity(Number(event.target.value))} />
            <output>{Math.round(density * 100)} %</output>
          </label>
          <label className="example-field">
            Woodland
            <input type="range" min={0} max={1} step={0.05} value={patchCoverage} onChange={event => setPatchCoverage(Number(event.target.value))} />
            <output>{Math.round(patchCoverage * 100)} %</output>
          </label>
          <label className="example-field">
            Draw distance
            <input type="range" min={1000} max={15_000} step={500} value={maximumDistanceMeters} onChange={event => setMaximumDistanceMeters(Number(event.target.value))} />
            <output>{(maximumDistanceMeters / 1000).toFixed(1)} km</output>
          </label>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      {showTrees ? (
        <>
          <Scatter ref={setConifers} name="conifers" geometry={OBJECTS.conifer} material={MATERIAL} preset="forest" density={density} patchCoverage={patchCoverage} maximumDistanceMeters={maximumDistanceMeters} />
          <Scatter ref={setBroadleaves} name="broadleaves" geometry={OBJECTS.broadleaf} material={MATERIAL} preset="woodland" density={density * 0.8} patchCoverage={patchCoverage * 0.7} maximumDistanceMeters={maximumDistanceMeters} />
        </>
      ) : null}
      {showRocks ? <Scatter ref={setRocks} name="rocks" geometry={OBJECTS.rock} material={MATERIAL} preset="boulders" /> : null}
    </ExampleShell>
  )
}
