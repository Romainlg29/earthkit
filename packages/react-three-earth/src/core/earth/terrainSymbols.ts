import type { Camera, Vector2 } from 'three'

import type { SymbolFrame } from '../../vector/symbols/ScreenSymbols.js'
import type { ViewMorph } from '../../view/ViewMorph.js'
import type { MapView } from '../EarthCamera.js'
import type { Terrain } from '../Terrain.js'

/** Terrain height reads for labels per frame, and the time they may take. */
const SYMBOL_ELEVATION_READS_PER_FRAME = 512
const SYMBOL_ELEVATION_MILLISECONDS_PER_FRAME = 1
/** The centre ray's sine against the ground is taken as at least this, so a view along the ground keeps a sane zoom. */
const MINIMUM_CENTER_RAY_SINE = 0.2
/** How many zoom levels the ground under the screen centre may add to the ellipsoid's zoom. */
const MAXIMUM_GROUND_ZOOM_GAIN = 4
/** Terrain height reads under 3D buildings per frame, and milliseconds of reading. */
const EXTRUSION_ELEVATION_READS_PER_FRAME = 1024
const EXTRUSION_ELEVATION_MILLISECONDS_PER_FRAME = 1

/** This frame's camera and view, for the labels and buildings of the terrain's map style sources: made once, refilled each frame. */
export class TerrainSymbolsFrame {
  camera: Camera | null = null
  /** The camera's view on the ellipsoid (no terrain raycast). */
  view: MapView | null = null
  deltaSeconds = 0
  timeMilliseconds = 0

  /** `viewportSize`: the canvas's size in CSS pixels. */
  constructor(
    readonly viewportSize: Vector2,
    readonly morph: ViewMorph,
    readonly requestFrame: () => void,
  ) {}
}
/**
 * Places the labels of the terrain's map style sources that face the viewer, and sets their buildings standing in 3D
 * (`Earth.updateSymbols`). Returns true while they need another frame.
 *
 * @internal
 */
export const updateTerrainSymbols = (
  terrain: Terrain,
  { camera, view, viewportSize, morph, deltaSeconds, timeMilliseconds, requestFrame }: TerrainSymbolsFrame,
): boolean => {
  if (camera === null || view === null) return false

  // The view on the ellipsoid (no raycast), brought up to the terrain at the screen centre with one height read: on a
  // plateau the ground is nearer than the ellipsoid, so the zoom is deeper (MapLibre's zoom follows the terrain too).
  const degrees = Math.PI / 180
  const groundHeightMeters = terrain.sampleElevation(view.center[0] * degrees, view.center[1] * degrees) ?? 0
  const sine = Math.max(MINIMUM_CENTER_RAY_SINE, Math.sin(-view.pitchDegrees * degrees))
  // At most MAXIMUM_GROUND_ZOOM_GAIN levels deeper: ground at or above the camera (a ridge behind the ellipsoid point,
  // seen from a valley) must not send the zoom to the maximum.
  const centerDistanceMeters = Math.max(view.distanceMeters / 2 ** MAXIMUM_GROUND_ZOOM_GAIN, view.distanceMeters - groundHeightMeters / sine)
  const centerHeightMeters = (view.distanceMeters - centerDistanceMeters) * sine
  const frame = {
    camera,
    widthPixels: viewportSize.x,
    heightPixels: viewportSize.y,
    zoom: view.zoom + Math.log2(view.distanceMeters / centerDistanceMeters),
    centerDistanceMeters,
    centerHeightMeters,
    view: morph,
    sampleTerrainElevation: (longitudeRadians, latitudeRadians) => terrain.sampleElevation(longitudeRadians, latitudeRadians),
    terrainExaggeration: terrain.exaggeration,
    elevationBudget: { remaining: SYMBOL_ELEVATION_READS_PER_FRAME, milliseconds: SYMBOL_ELEVATION_MILLISECONDS_PER_FRAME },
    timeMilliseconds,
    deltaSeconds,
    requestFrame,
  } satisfies SymbolFrame
  const symbolsNeedFrame = terrain.hasScreenSymbols && terrain.updateSymbols(frame)
  // Buildings read the terrain under them with a budget of their own.
  const extrusionsNeedFrame =
    terrain.hasExtrusions &&
    terrain.updateExtrusions({
      ...frame,
      terrainVersion: terrain.visibleTilesVersion,
      elevationBudget: { remaining: EXTRUSION_ELEVATION_READS_PER_FRAME, milliseconds: EXTRUSION_ELEVATION_MILLISECONDS_PER_FRAME },
    })

  return symbolsNeedFrame || extrusionsNeedFrame
}
