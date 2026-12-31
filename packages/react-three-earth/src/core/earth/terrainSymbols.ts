import { PerspectiveCamera, type Camera, type Vector2, type Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { ExtrusionFrame } from '../../vector/extrusions/Extrusions.js'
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

/**
 * Places the labels of the terrain's map style sources that face the viewer, and sets their buildings standing in 3D
 * (`Earth.updateSymbols`). Its frame and budgets are made once and refilled each frame.
 *
 * @internal
 */
export class TerrainSymbolsFrame {
  protected camera: Camera | null = null
  protected view: MapView | null = null
  protected deltaSeconds = 0
  protected timeMilliseconds = 0
  protected terrain: Terrain | null = null
  protected readonly symbolsBudget = { remaining: 0, milliseconds: 0 }
  protected readonly extrusionsBudget = { remaining: 0, milliseconds: 0 }
  /** What the labels read, then the buildings with their own budget and `terrainVersion`. */
  protected readonly frame: ExtrusionFrame

  /** `viewportSize`: the canvas's size in CSS pixels. */
  constructor(
    readonly viewportSize: Vector2,
    readonly morph: ViewMorph,
    requestFrame: () => void,
  ) {
    this.frame = {
      camera: new PerspectiveCamera(),
      widthPixels: 0,
      heightPixels: 0,
      zoom: 0,
      centerDistanceMeters: 0,
      centerHeightMeters: 0,
      view: morph,
      sampleTerrainElevation: (longitudeRadians, latitudeRadians) => this.terrain?.sampleElevation(longitudeRadians, latitudeRadians) ?? null,
      terrainExaggeration: 1,
      elevationBudget: this.symbolsBudget,
      timeMilliseconds: 0,
      deltaSeconds: 0,
      requestFrame,
      terrainVersion: 0,
      sunDirection: null,
      renderer: null,
    }
  }

  /** This frame's camera, its view on the ellipsoid (no terrain raycast) and what draws it, before `update`. @hot */
  setCamera(camera: Camera, view: MapView, renderer: WebGPURenderer): void {
    this.frame.renderer = renderer
    this.camera = camera
    this.view = view
  }

  /** This frame's clock, before `update`. @hot */
  setTime(deltaSeconds: number, timeMilliseconds: number): void {
    this.deltaSeconds = deltaSeconds
    this.timeMilliseconds = timeMilliseconds
  }

  /**
   * Places the labels and buildings of `terrain` for the camera and view set on this frame. Returns true while they
   * need another frame. `sunDirection` points to the sun in ECEF (null without an atmosphere): windows light up at night.
   *
   * @hot
   */
  update(terrain: Terrain, sunDirection: Vector3 | null): boolean {
    const camera = this.camera
    const view = this.view

    if (camera === null || view === null) return false

    // The view on the ellipsoid (no raycast), brought up to the terrain at the screen centre with one height read: on a
    // plateau the ground is nearer than the ellipsoid, so the zoom is deeper (MapLibre's zoom follows the terrain too).
    const degrees = Math.PI / 180
    const groundHeightMeters = terrain.sampleElevation(view.center[0] * degrees, view.center[1] * degrees) ?? 0
    const sine = Math.max(MINIMUM_CENTER_RAY_SINE, Math.sin(-view.pitchDegrees * degrees))
    // At most MAXIMUM_GROUND_ZOOM_GAIN levels deeper: ground at or above the camera (a ridge behind the ellipsoid point,
    // seen from a valley) must not send the zoom to the maximum.
    const centerDistanceMeters = Math.max(view.distanceMeters / 2 ** MAXIMUM_GROUND_ZOOM_GAIN, view.distanceMeters - groundHeightMeters / sine)
    const frame = this.frame

    this.terrain = terrain
    frame.camera = camera
    frame.widthPixels = this.viewportSize.x
    frame.heightPixels = this.viewportSize.y
    frame.zoom = view.zoom + Math.log2(view.distanceMeters / centerDistanceMeters)
    frame.centerDistanceMeters = centerDistanceMeters
    frame.centerHeightMeters = (view.distanceMeters - centerDistanceMeters) * sine
    frame.terrainExaggeration = terrain.exaggeration
    frame.timeMilliseconds = this.timeMilliseconds
    frame.deltaSeconds = this.deltaSeconds
    this.symbolsBudget.remaining = SYMBOL_ELEVATION_READS_PER_FRAME
    this.symbolsBudget.milliseconds = SYMBOL_ELEVATION_MILLISECONDS_PER_FRAME
    frame.elevationBudget = this.symbolsBudget
    const symbolsNeedFrame = terrain.hasScreenSymbols && terrain.updateSymbols(frame)

    // Buildings read the terrain under them with a budget of their own.
    this.extrusionsBudget.remaining = EXTRUSION_ELEVATION_READS_PER_FRAME
    this.extrusionsBudget.milliseconds = EXTRUSION_ELEVATION_MILLISECONDS_PER_FRAME
    frame.elevationBudget = this.extrusionsBudget
    frame.terrainVersion = terrain.visibleTilesVersion
    frame.sunDirection = sunDirection
    const extrusionsNeedFrame = terrain.hasExtrusions && terrain.updateExtrusions(frame)

    return symbolsNeedFrame || extrusionsNeedFrame
  }
}
