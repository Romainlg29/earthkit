import type { Earth as EarthImpl, Anchor, MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { createFoliageMaterial, scatterAttribute, ScatterDensityMap, type Scatter as ScatterImpl } from '@earthkit/scatter'
import { Scatter, ScatterContactShadow, ScatterFeatureSource, ScatterGroundTint, ScatterWindSway } from '@earthkit/scatter/react'
import { useEffect, useMemo, useState } from 'react'
import { BoxGeometry, Mesh } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { vertexColor } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { rasterBasemapStyle } from './data'
import { SelectControl, SliderControl, SwitchControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'
import { createExampleGeometry } from './scatterObjects'

declare global {
  interface Window {
    scatters?: Record<string, ScatterImpl>
    scatterMask?: typeof MASK
    scatterLanduse?: typeof LANDUSE
    scatterModel?: Anchor | null
  }
}

const VIEWS = placesFor<Place>(
  [
    { name: 'Black Forest', view: { center: [8.1, 47.9, 900], distanceMeters: 1500, headingDegrees: 30, pitchDegrees: -12 } },
    { name: 'Alpine valley', view: { center: [7.75, 46.02, 1700], distanceMeters: 2500, headingDegrees: 200, pitchDegrees: -14 } },
    { name: 'Above the woods', view: { center: [8.1, 47.9, 900], distanceMeters: 5000, headingDegrees: 30, pitchDegrees: -40 } },
  ],
  [
    { name: 'Hills', view: { center: [20, 5, 845], distanceMeters: 1200, headingDegrees: 30, pitchDegrees: -15 } },
    { name: 'Above the woods', view: { center: [20, 5, 845], distanceMeters: 4000, headingDegrees: 30, pitchDegrees: -45 } },
  ],
)

/** The example's own objects (the package ships none), made once: low-poly trees and a boulder, coloured per vertex. */
const OBJECTS = {
  conifer: createExampleGeometry('conifer'),
  broadleaf: createExampleGeometry('broadleaf'),
  rock: createExampleGeometry('rock'),
}
const MATERIAL = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9 })
/** The conifers' material: their vertex colours, each tree a little off the next and darker at its base. */
const CONIFER_MATERIAL = createFoliageMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.9 })
/** The conifers drawn simpler from 300 m on, then as impostors from 1.2 km, crossfaded per object. */
const CONIFER_LEVELS = [
  { distanceMeters: 300, geometry: createExampleGeometry('conifer far') },
  { distanceMeters: 1200, impostor: true },
] as const
/** The broadleaves as impostors from 800 m. */
const BROADLEAF_LEVELS = [{ distanceMeters: 800, impostor: { attributeValues: { shade: 1 } } }]
/** The broadleaves' material: each tree's colour shaded by its own number (`attributes.shade`), read per object. */
const BROADLEAF_MATERIAL = new MeshStandardNodeMaterial({ roughness: 0.9 })

BROADLEAF_MATERIAL.colorNode = vertexColor().mul(scatterAttribute('shade'))

/**
 * The example's own placement rules (the package has no presets: every rule is a setting). Conifers keep the defaults;
 * broadleaves are sparser and lower; boulders stand only on steep ground, tilted with it, and are seen only up close.
 */
const BROADLEAF_RULES = {
  spacingMeters: 9,
  patchSizeMeters: 500,
  slopeDegrees: [0, 30],
  elevationMeters: [1, 1500],
  // Per-object expressions: smaller higher up, still varied per tree.
  scale: ['*', ['interpolate', ['linear'], ['elevation'], 200, 1.1, 1500, 0.7], [0.8, 1.15]],
  // A number per tree for its material: darker or lighter at random, darker still on north-facing slopes.
  attributes: { shade: ['*', [0.8, 1.15], ['case', ['all', ['>', ['slope'], 8], ['any', ['<', ['aspect'], 45], ['>', ['aspect'], 315]]], 0.85, 1]] },
  seed: 2,
} as const
/** Two variants of rock: flat slabs, and the boulder itself. */
const ROCKS = [createExampleGeometry('rock').scale(1.5, 0.45, 1.2), OBJECTS.rock]
const ROCK_RULES = {
  spacingMeters: 12,
  density: 0.35,
  patchCoverage: 0.6,
  patchSizeMeters: 300,
  slopeDegrees: [12, 65],
  elevationMeters: [1, 9000],
  // The bigger the boulder, the deeper it sits: both read the same random number (key 1).
  scale: ['+', 0.5, ['*', 1.7, ['random', 1]]],
  heightOffsetMeters: ['*', -0.4, ['random', 1]],
  alignToSurface: 1,
  tiltDegrees: [0, 12],
  // Variants by slope: slabs up to 35°, boulders steeper.
  variant: ['step', ['slope'], 0, 35, 1],
  seed: 3,
  fullDensityDistanceMeters: 150,
  maximumDistanceMeters: 1500,
  thinningCompensation: 0.3,
} as const

/**
 * The app's own data, for "Woods from a map": a forest mask, here a checkerboard of 8 × 8 squares about 1 km wide around
 * the first place, white where woods stand. An app passes its land cover instead (an image over bounds, or raster tiles).
 */
const MASK = (() => {
  const [longitudeDegrees, latitudeDegrees] = VIEWS[0]!.view.center
  const half = 0.04
  const squares = 8

  return { west: longitudeDegrees - half, south: latitudeDegrees - half, east: longitudeDegrees + half, north: latitudeDegrees + half, squares }
})()

/**
 * Tagged map features, for "Woods from map features": land use polygons around the first place, as a GeoJSON source of
 * the map style (an app reads its vector tiles or PMTiles the same way). Forests are a square with a clearing (a hole)
 * and a MultiPolygon of two strips; farmland fills between them. Trees stand only in polygons tagged `landuse=forest`,
 * as tall as their `canopyHeight` (read with `properties` and `["get", "canopyHeight"]`).
 */
const LANDUSE = (() => {
  const [x, y] = VIEWS[0]!.view.center
  const box = (west: number, south: number, east: number, north: number) => [
    [x + west, y + south],
    [x + east, y + south],
    [x + east, y + north],
    [x + west, y + north],
    [x + west, y + south],
  ]

  return {
    type: 'FeatureCollection' as const,
    features: [
      {
        type: 'Feature' as const,
        properties: { landuse: 'forest', canopyHeight: 14 },
        geometry: { type: 'Polygon' as const, coordinates: [box(-0.03, -0.01, 0, 0.02), box(-0.02, 0, -0.01, 0.01)] },
      },
      {
        type: 'Feature' as const,
        properties: { landuse: 'forest', canopyHeight: 7 },
        geometry: { type: 'MultiPolygon' as const, coordinates: [[box(0.005, -0.01, 0.012, 0.02)], [box(0.02, -0.01, 0.027, 0.02)]] },
      },
      { type: 'Feature' as const, properties: { landuse: 'farmland' }, geometry: { type: 'Polygon' as const, coordinates: [box(0, -0.03, 0.03, -0.01)] } },
    ],
  }
})()
/** The MapLibre filter picking the forests. */
const FOREST_FILTER = ['==', ['get', 'landuse'], 'forest']
/** The forests' tagged canopy height, for the conifers' `scale` there (`['get', 'canopyHeight']`). */
const FOREST_PROPERTIES = { canopyHeight: 'canopyHeight' }
/** Conifers as tall as their wood's canopy (the example's conifer is about 10 m), still varied per tree. */
const CANOPY_SCALE = ['*', ['/', ['max', ['get', 'canopyHeight'], 5], 10], [0.85, 1.15]] as const

/**
 * The app's own model, for "On a model": three stepped terraces 600, 400 and 200 m wide, tops at 30, 60 and 90 m above
 * the first place (x east, y north, z up), in one geometry. Its tops are flat; its walls hold nothing.
 */
const MODEL_TERRACES = [
  { widthMeters: 600, bottomMeters: -100, topMeters: 30 },
  { widthMeters: 400, bottomMeters: 30, topMeters: 60 },
  { widthMeters: 200, bottomMeters: 60, topMeters: 90 },
]

const createModel = (earth: EarthImpl): Anchor => {
  const anchor = earth.createAnchor(VIEWS[0]!.view.center)
  const terraces = MODEL_TERRACES.map(({ widthMeters, bottomMeters, topMeters }) =>
    new BoxGeometry(widthMeters, widthMeters, topMeters - bottomMeters).translate(0, 0, (topMeters + bottomMeters) / 2),
  )

  anchor.add(new Mesh(mergeGeometries(terraces), new MeshStandardNodeMaterial({ color: '#b9b2a6', roughness: 0.95 })))

  return anchor
}

let maskUrl: Promise<string> | null = null

/** The mask as an object URL, painted once off a document canvas and encoded asynchronously: no frame waits on it. */
const createMaskUrl = (): Promise<string> => {
  return (maskUrl ??= paintMask())
}

const paintMask = async (): Promise<string> => {
  const pixelsPerSquare = 8
  const canvas = new OffscreenCanvas(MASK.squares * pixelsPerSquare, MASK.squares * pixelsPerSquare)
  // A canvas on the CPU: a GPU one takes a while to set up on its first use, in the frame.
  const context = canvas.getContext('2d', { willReadFrequently: true })!

  context.fillStyle = '#000'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#fff'
  // Squares counted from the south-west corner, woods where the column and row add up to an even number.
  for (let row = 0; row < MASK.squares; row++) {
    for (let column = 0; column < MASK.squares; column++) {
      if ((column + row) % 2 === 0) context.fillRect(column * pixelsPerSquare, (MASK.squares - 1 - row) * pixelsPerSquare, pixelsPerSquare, pixelsPerSquare)
    }
  }

  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

/**
 * `?example=scatter`: `@earthkit/scatter` with the app's own objects and no data: conifer and broadleaf woods in patches
 * and boulders on steep ground, placed on the terrain by slope, elevation and procedural patches (the example's own rules), the same at every zoom, thinned with distance. "Woods from a map" (or `&density`)
 * places the trees from a forest mask instead of the patches; "Woods from map features" (or `&features`) inside the land
 * use polygons tagged `landuse=forest` of a GeoJSON source of the style, picked by a MapLibre filter; "On a model" (or `&surface`) on the app's own model, stepped
 * terraces anchored at the first place, instead of the terrain.
 */
export const ScatterExample = () => {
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
  const [model, setModel] = useState<Anchor | null>(null)
  const [fromFeatures, setFromFeatures] = useState(() => new URLSearchParams(location.search).has('features'))
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  // The land use is a source of the style from the start, so turning on map features finds it loaded; its layer shows
  // the forests faintly only then (a hidden layer still loads the source).
  const style = useMemo((): StyleSpecification => {
    const base = rasterBasemapStyle()

    return {
      ...base,
      sources: { ...base.sources, landuse: { type: 'geojson', data: LANDUSE } },
      layers: [
        ...base.layers,
        {
          id: 'landuse',
          type: 'fill',
          source: 'landuse',
          layout: { visibility: fromFeatures ? 'visible' : 'none' },
          paint: { 'fill-color': ['match', ['get', 'landuse'], 'forest', '#2f7d32', '#d9b44a'], 'fill-opacity': 0.25 },
        },
      ],
    }
  }, [fromFeatures])
  const featureSource = useMemo(() => (mapStyleSource === null ? undefined : { mapStyleSource, sourceId: 'landuse' }), [mapStyleSource])
  // One map shared by both kinds of trees, so the image is decoded once (a <ScatterDensitySource> inside each would read it
  // twice). Left to the garbage collector: it holds no fetch once the image is read.
  const [densityMap, setDensityMap] = useState<ScatterDensityMap | null>(null)

  useEffect(() => {
    if (!fromMap) return setDensityMap(null)

    let current = true

    createMaskUrl().then(
      url => current && setDensityMap(new ScatterDensityMap({ url, bounds: MASK })),
      (error: unknown) => console.error('Scatter example: could not paint the forest mask', error),
    )

    return () => void (current = false)
  }, [fromMap])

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
    window.scatterLanduse = LANDUSE
    window.scatters = Object.fromEntries(Object.entries({ conifers, broadleaves, rocks }).filter(([, scatter]) => scatter !== null)) as Record<
      string,
      ScatterImpl
    >
  }, [conifers, broadleaves, rocks])

  return (
    <ExampleShell
      title="Trees and rocks"
      description="Your own trees and boulders scattered on the terrain with no data: placed by slope, elevation and procedural patches, the same at every zoom, fewer far away."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={
        <>
          <SelectControl
            label="Place"
            value={view.name}
            options={VIEWS.map(place => ({ value: place.name, label: place.name }))}
            onValueChange={name => {
              const place = VIEWS.find(candidate => candidate.name === name)!

              setView(place)
              flyToPlace(earth, place)
            }}
          />
          <SwitchControl label="Trees" checked={showTrees} onCheckedChange={setShowTrees} />
          <SwitchControl label="Rocks" checked={showRocks} onCheckedChange={setShowRocks} />
          <SwitchControl label="Woods from a map" checked={fromMap} onCheckedChange={setFromMap} />
          <SwitchControl label="Woods from map features" checked={fromFeatures} onCheckedChange={setFromFeatures} />
          <SwitchControl label="On a model" checked={onModel} onCheckedChange={setOnModel} />
          <SliderControl
            label="Density"
            value={density}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setDensity}
            format={value => `${Math.round(value * 100)} %`}
          />
          <SliderControl
            label="Woodland"
            value={patchCoverage}
            min={0}
            max={1}
            step={0.05}
            onValueChange={setPatchCoverage}
            disabled={fromMap || fromFeatures}
            format={value => `${Math.round(value * 100)} %`}
          />
          <SliderControl
            label="Draw distance"
            value={maximumDistanceMeters}
            min={1000}
            max={15_000}
            step={500}
            onValueChange={setMaximumDistanceMeters}
            format={value => `${(value / 1000).toFixed(1)} km`}
          />
        </>
      }
    >
      <Imagery>
        <MapStyleSource ref={setMapStyleSource} style={style} />
      </Imagery>
      {showTrees ? (
        <>
          <Scatter
            ref={setConifers}
            name="conifers"
            geometry={OBJECTS.conifer}
            material={CONIFER_MATERIAL}
            levelsOfDetail={CONIFER_LEVELS}
            density={density}
            patchCoverage={patchCoverage}
            maximumDistanceMeters={maximumDistanceMeters}
            surface={model}
            {...(fromFeatures ? { scale: CANOPY_SCALE } : { densityMap })}
          >
            <ScatterGroundTint color="#1d3b22" />
            <ScatterContactShadow opacity={0.7} />
            <ScatterWindSway degrees={2.5} />
            {fromFeatures && featureSource !== undefined ? (
              <ScatterFeatureSource source={featureSource} filter={FOREST_FILTER} properties={FOREST_PROPERTIES} />
            ) : null}
          </Scatter>
          <Scatter
            ref={setBroadleaves}
            name="broadleaves"
            geometry={OBJECTS.broadleaf}
            material={BROADLEAF_MATERIAL}
            levelsOfDetail={BROADLEAF_LEVELS}
            {...BROADLEAF_RULES}
            density={density * 0.8}
            patchCoverage={patchCoverage * 0.7}
            maximumDistanceMeters={maximumDistanceMeters}
            surface={model}
            {...(fromFeatures ? {} : { densityMap })}
          >
            <ScatterGroundTint color="#34522a" />
            <ScatterContactShadow opacity={0.7} />
            <ScatterWindSway degrees={2.5} />
            {fromFeatures && featureSource !== undefined ? <ScatterFeatureSource source={featureSource} filter={FOREST_FILTER} weight={0.6} /> : null}
          </Scatter>
        </>
      ) : null}
      {showRocks ? (
        <Scatter
          ref={setRocks}
          name="rocks"
          geometry={ROCKS}
          material={MATERIAL}
          {...ROCK_RULES}
          avoid={conifers && showTrees ? [{ scatter: conifers, distanceMeters: 0.5 }] : []}
        />
      ) : null}
    </ExampleShell>
  )
}
