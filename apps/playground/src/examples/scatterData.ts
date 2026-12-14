import type { Anchor, Earth as EarthImpl } from '@earthkit/globe'
import { createFoliageMaterial, scatterAttribute, type Scatter as ScatterImpl } from '@earthkit/scatter'
import { BoxGeometry, Mesh } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { vertexColor } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { placesFor, type Place } from './places'
import { createExampleGeometry } from './scatterObjects'

declare global {
  interface Window {
    scatters?: Record<string, ScatterImpl>
    scatterMask?: typeof MASK
    scatterLanduse?: typeof LANDUSE
    scatterModel?: Anchor | null
  }
}

export const VIEWS = placesFor<Place>(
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
export const OBJECTS = {
  conifer: createExampleGeometry('conifer'),
  broadleaf: createExampleGeometry('broadleaf'),
  rock: createExampleGeometry('rock'),
}
export const MATERIAL = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9 })
/** The conifers' material: their vertex colours, each tree a little off the next and darker at its base. */
export const CONIFER_MATERIAL = createFoliageMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.9 })
/** The conifers drawn simpler from 300 m on, then as impostors from 1.2 km, crossfaded per object. */
export const CONIFER_LEVELS = [
  { distanceMeters: 300, geometry: createExampleGeometry('conifer far') },
  { distanceMeters: 1200, impostor: true },
] as const
/** The broadleaves as impostors from 800 m. */
export const BROADLEAF_LEVELS = [{ distanceMeters: 800, impostor: { attributeValues: { shade: 1 } } }]
/** The broadleaves' material: each tree's colour shaded by its own number (`attributes.shade`), read per object. */
export const BROADLEAF_MATERIAL = new MeshStandardNodeMaterial({ roughness: 0.9 })

BROADLEAF_MATERIAL.colorNode = vertexColor().mul(scatterAttribute('shade'))

/**
 * The example's own placement rules (the package has no presets: every rule is a setting). Conifers keep the defaults;
 * broadleaves are sparser and lower; boulders stand only on steep ground, tilted with it, and are seen only up close.
 */
export const BROADLEAF_RULES = {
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
export const ROCKS = [createExampleGeometry('rock').scale(1.5, 0.45, 1.2), OBJECTS.rock]
export const ROCK_RULES = {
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
export const MASK = (() => {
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
export const LANDUSE = (() => {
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
export const FOREST_FILTER = ['==', ['get', 'landuse'], 'forest']
/** The forests' tagged canopy height, for the conifers' `scale` there (`['get', 'canopyHeight']`). */
export const FOREST_PROPERTIES = { canopyHeight: 'canopyHeight' }
/** Conifers as tall as their wood's canopy (the example's conifer is about 10 m), still varied per tree. */
export const CANOPY_SCALE = ['*', ['/', ['max', ['get', 'canopyHeight'], 5], 10], [0.85, 1.15]] as const

/**
 * The app's own model, for "On a model": three stepped terraces 600, 400 and 200 m wide, tops at 30, 60 and 90 m above
 * the first place (x east, y north, z up), in one geometry. Its tops are flat; its walls hold nothing.
 */
const MODEL_TERRACES = [
  { widthMeters: 600, bottomMeters: -100, topMeters: 30 },
  { widthMeters: 400, bottomMeters: 30, topMeters: 60 },
  { widthMeters: 200, bottomMeters: 60, topMeters: 90 },
]

export const createModel = (earth: EarthImpl): Anchor => {
  const anchor = earth.createAnchor(VIEWS[0]!.view.center)
  const terraces = MODEL_TERRACES.map(({ widthMeters, bottomMeters, topMeters }) =>
    new BoxGeometry(widthMeters, widthMeters, topMeters - bottomMeters).translate(0, 0, (topMeters + bottomMeters) / 2),
  )

  anchor.add(new Mesh(mergeGeometries(terraces), new MeshStandardNodeMaterial({ color: '#b9b2a6', roughness: 0.95 })))

  return anchor
}

let maskUrl: Promise<string> | null = null

/** The mask as an object URL, painted once off a document canvas and encoded asynchronously: no frame waits on it. */
export const createMaskUrl = (): Promise<string> => {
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
