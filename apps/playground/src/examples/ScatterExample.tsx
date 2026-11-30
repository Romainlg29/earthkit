import type { Earth as EarthImpl, GeographicAnchor } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { ScatterDensityMap, type Scatter as ScatterImpl } from '@earthkit/scatter'
import { Scatter } from '@earthkit/scatter/react'
import { useEffect, useMemo, useState } from 'react'
import { BoxGeometry, Mesh } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'
import { createExampleGeometry } from './scatterObjects'

declare global {
  interface Window {
    scatters?: Record<string, ScatterImpl>
    scatterMask?: typeof MASK
    scatterModel?: GeographicAnchor | null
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
 * The app's own data, for "Woods from a map": a forest mask, here a checkerboard of 8 × 8 squares about 1 km wide around
 * the first place, white where woods stand. An app passes its land cover instead (an image over bounds, or raster tiles).
 */
const MASK = (() => {
  const { longitudeDegrees, latitudeDegrees } = VIEWS[0]!.view
  const half = 0.04
  const squares = 8
  return { west: longitudeDegrees - half, south: latitudeDegrees - half, east: longitudeDegrees + half, north: latitudeDegrees + half, squares }
})()

/**
 * The app's own model, for "On a model": three stepped terraces 600, 400 and 200 m wide, tops at 30, 60 and 90 m above
 * the first place (x east, y north, z up), in one geometry. Its tops are flat; its walls hold nothing.
 */
const MODEL_TERRACES = [
  { widthMeters: 600, bottomMeters: -100, topMeters: 30 },
  { widthMeters: 400, bottomMeters: 30, topMeters: 60 },
  { widthMeters: 200, bottomMeters: 60, topMeters: 90 },
]

function createModel(earth: EarthImpl): GeographicAnchor {
  const { longitudeDegrees, latitudeDegrees, heightMeters } = VIEWS[0]!.view
  const anchor = earth.createGeographicAnchor({ longitudeDegrees, latitudeDegrees, heightMeters })
  const terraces = MODEL_TERRACES.map(({ widthMeters, bottomMeters, topMeters }) =>
    new BoxGeometry(widthMeters, widthMeters, topMeters - bottomMeters).translate(0, 0, (topMeters + bottomMeters) / 2),
  )
  anchor.add(new Mesh(mergeGeometries(terraces), new MeshStandardNodeMaterial({ color: '#b9b2a6', roughness: 0.95 })))
  return anchor
}

function createMaskUrl(): string {
  const pixelsPerSquare = 8
  const canvas = Object.assign(document.createElement('canvas'), { width: MASK.squares * pixelsPerSquare, height: MASK.squares * pixelsPerSquare })
  const context = canvas.getContext('2d')!
  context.fillStyle = '#000'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#fff'
  // Squares counted from the south-west corner, woods where the column and row add up to an even number.
  for (let row = 0; row < MASK.squares; row++) {
    for (let column = 0; column < MASK.squares; column++) {
      if ((column + row) % 2 === 0) context.fillRect(column * pixelsPerSquare, (MASK.squares - 1 - row) * pixelsPerSquare, pixelsPerSquare, pixelsPerSquare)
    }
  }
  return canvas.toDataURL('image/png')
}

/**
 * `?example=scatter`: `@earthkit/scatter` with the app's own objects and no data: conifer and broadleaf woods in patches
 * and boulders on steep ground, placed on the terrain by slope, elevation and procedural patches (the `forest`,
 * `woodland` and `boulders` rules), the same at every zoom, thinned with distance. "Woods from a map" (or `&density`)
 * places the trees from a forest mask instead of the patches; "On a model" (or `&surface`) on the app's own model, stepped
 * terraces anchored at the first place, instead of the terrain.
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
  const [fromMap, setFromMap] = useState(() => new URLSearchParams(location.search).has('density'))
  const [onModel, setOnModel] = useState(() => new URLSearchParams(location.search).has('surface'))
  const [model, setModel] = useState<GeographicAnchor | null>(null)
  const style = useMemo(() => rasterBasemapStyle(), [])
  // One map shared by both kinds of trees, so the image is decoded once (a <ScatterDensitySource> inside each would read it
  // twice). Left to the garbage collector: it holds no fetch once the image is read.
  const densityMap = useMemo(() => (fromMap ? new ScatterDensityMap({ url: createMaskUrl(), bounds: MASK }) : null), [fromMap])

  useEffect(() => {
    if (earth === null || !onModel) return
    const anchor = createModel(earth)
    earth.add(anchor)
    setModel(anchor)
    return () => {
      setModel(null)
      earth.remove(anchor)
      anchor.dispose()
    }
  }, [earth, onModel])

  useEffect(() => {
    window.scatterModel = model
  }, [model])

  useEffect(() => {
    // The browser checks read and drive them.
    window.scatterMask = MASK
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
            <button type="button" aria-pressed={fromMap} onClick={() => setFromMap(!fromMap)}>
              Woods from a map
            </button>
            <button type="button" aria-pressed={onModel} onClick={() => setOnModel(!onModel)}>
              On a model
            </button>
          </div>
          <label className="example-field">
            Density
            <input type="range" min={0} max={1} step={0.05} value={density} onChange={event => setDensity(Number(event.target.value))} />
            <output>{Math.round(density * 100)} %</output>
          </label>
          <label className="example-field">
            Woodland
            <input type="range" min={0} max={1} step={0.05} value={patchCoverage} disabled={fromMap} onChange={event => setPatchCoverage(Number(event.target.value))} />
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
          <Scatter ref={setConifers} name="conifers" geometry={OBJECTS.conifer} material={MATERIAL} preset="forest" density={density} patchCoverage={patchCoverage} maximumDistanceMeters={maximumDistanceMeters} densityMap={densityMap} surface={model} />
          <Scatter ref={setBroadleaves} name="broadleaves" geometry={OBJECTS.broadleaf} material={MATERIAL} preset="woodland" density={density * 0.8} patchCoverage={patchCoverage * 0.7} maximumDistanceMeters={maximumDistanceMeters} densityMap={densityMap} surface={model} />
        </>
      ) : null}
      {showRocks ? <Scatter ref={setRocks} name="rocks" geometry={OBJECTS.rock} material={MATERIAL} preset="boulders" /> : null}
    </ExampleShell>
  )
}
