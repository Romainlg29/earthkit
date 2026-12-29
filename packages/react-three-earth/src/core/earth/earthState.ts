import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'
import type { DrapedLayerInspection } from '../../plugins/drapedLayers.js'
import type { PluginInspection } from '../../plugins/PluginManager.js'
import type { RenderPassInspection } from '../../plugins/renderPasses.js'
import type { ExtrusionsInspection } from '../../vector/extrusions/Extrusions.js'
import type { ScreenSymbolsInspection } from '../../vector/symbols/ScreenSymbols.js'
import type { ViewMode } from '../../view/ViewMorph.js'
import type { Atmosphere, AtmosphereFeatures } from '../Atmosphere.js'
import type { CameraController } from '../CameraController.js'
import type { CameraLimits } from '../cameraLimits.js'
import type { Earth } from '../Earth.js'
import type { MapView, MapViewChange } from '../EarthCamera.js'
import type { EarthViewControls } from '../EarthViewControls.js'
import { createStore, type Store } from '../store.js'

/**
 * How an `Earth` starts: the date of the sun, the view, the camera and its limits.
 */
export interface EarthOptions {
  /** Drives the sun's position. Default: now. */
  date?: Date
  /**
   * The view to start in: `'3d'` (globe) or `'2d'` (flat Web Mercator map). Default: the first map style's root
   * `projection` (`'mercator'` is `'2d'`), else '3d'.
   */
  view?: ViewMode
  /**
   * Where the camera starts: `earth.camera.jumpTo(initialView)` on the first `update`, once the camera
   * is known. Default: the first map style's root `center`, `zoom`, `bearing` and `pitch` when it loads, if
   * nothing moved the camera before; otherwise the camera stays where it is.
   */
  initialView?: MapViewChange
  /** Bounds the camera stays within: zoom, tilt and the box the centre stays in (`earth.camera.setLimits`). Default: none. */
  cameraLimits?: CameraLimits
}

/** One 3D Tiles layer in `Earth.inspect()`. */
export interface TilesetInspection {
  /** The root tileset's address, without its query, which may hold a token. */
  url: string
  visible: boolean
  /** True once the root has loaded. */
  ready: boolean
  tilesLoaded: number
  tilesVisible: number
  tilesDownloading: number
  tilesParsing: number
  tilesFailed: number
  memoryUsedBytes: number
  memoryBudgetBytes: number
}

/** A JSON snapshot of what the Earth is doing, for agents and devtools. */
export interface EarthInspection {
  date: string
  /** Main-thread time of the last `update()`: tile traversal, imagery composition and the sun. */
  updateMilliseconds: number
  terrain: null | {
    url: string
    /** True when the earth built it from a map style's root `terrain` (the app set no terrain). */
    fromStyle: boolean
    tilesLoaded: number
    tilesVisible: number
    tilesDownloading: number
    tilesParsing: number
    memoryUsedBytes: number
    memoryBudgetBytes: number
    /** Terrain-tile imagery textures composed on the GPU over the last frame, redraws after `invalidate` included. */
    imageryTilesComposited: number
    /** Main-thread milliseconds spent on imagery over the last frame (composition, layer setup, tile splitting). */
    imageryMainThreadMilliseconds: number
    /** Imagery compositions waiting for a later frame's budget. */
    imageryCompositionsPending: number
    /** Imagery textures waiting to be redrawn after `MapStyleSource.invalidate`, or being redrawn. */
    imageryRecompositionsPending: number
    /** Terrain-tile imagery textures composed since the terrain was created. */
    imageryTilesCompositedTotal: number
    /** Main-thread milliseconds spent on imagery since the terrain was created. */
    imageryMainThreadMillisecondsTotal: number
    /** Labels of map style sources that face the viewer, summed over the sources; null when none draws them. */
    symbols: ScreenSymbolsInspection | null
    /** Buildings of map style sources standing in 3D (`fill-extrusion`), summed over the sources; null when none draws them. */
    extrusions: ExtrusionsInspection | null
  }
  imageryLayers: number
  /** The 3D Tiles layers (`earth.tilesets`), in the order they were added. */
  tilesets: TilesetInspection[]
  /** `earth.camera.getView()`, or null before the first `update`. */
  camera: MapView | null
  /** True once the first view finished loading (the `load` event fired). */
  loaded: boolean
  /** True while nothing is moving, loading or composing (since the last `idle` event). */
  idle: boolean
  /**
   * Shaders compiling in the background, on every renderer: what they draw is not on screen yet (a new atmosphere or
   * render pass shows once its composite has compiled, the previous output staying meanwhile).
   */
  shadersCompiling: number
  /**
   * Shader pipelines nothing draws with now, kept a while for objects that come back (a scatter placed again, a layer
   * switched on again), which then draw at once instead of compiling. Up to 64, each for a minute.
   */
  shadersKept: number
  /** The globe-to-map morph: `morph` is 0 on the globe and 1 on the flat map. */
  view: { mode: ViewMode; morph: number; anchorLongitudeDegrees: number; anchorLatitudeDegrees: number }
  /** Null without an atmosphere. */
  atmosphere: {
    /** True once the lookup textures are generated; until then the scene renders without haze or sky. */
    ready: boolean
    /** True once the skylight is copied to the CPU too (`Atmosphere.getSunAndSkyIlluminance`), shortly after `ready`. */
    skylightOnCpu: boolean
    /** Time the lookup textures took to generate, or to load from the cache. */
    generationTimeMilliseconds: number | null
    /** Animation frames they took. */
    generationFrames: number | null
    loadedFromCache: boolean
  } | null
  /** Installed plugins by name, in install order. */
  plugins: Record<string, PluginInspection>
  /** Render passes (`earth.renderPasses` and built-in ones such as `fxaa`), in the order they run. */
  renderPasses: RenderPassInspection[]
  /** Draped layers (`earth.drapedLayers`), bottom to top. */
  drapedLayers: DrapedLayerInspection[]
  /** Terrain shadings (`earth.terrainShadings`) by name, in the order they run. */
  terrainShadings: string[]
  /** Sun shadows (`earth.sunShadows`) by name. */
  sunShadows: string[]
  /** Sky layers (`earth.skyLayers`) by name. */
  skyLayers: string[]
}

/** What `useEarth(selector)` reads: the instance and its slow-changing status, kept up to date by `Earth.update`. */
export interface EarthState {
  /** The vanilla `Earth` itself, so a selector can reach everything else. */
  instance: Earth
  /** True once the first view finished loading (the `load` event fired). */
  loaded: boolean
  /** True while nothing is moving, loading or composing. */
  idle: boolean
  /** The view shown, or being morphed to: `'3d'` globe or `'2d'` map. */
  viewMode: ViewMode
  /** 0 on the globe, 1 on the flat map, between while the view morphs. */
  viewMorph: number
  /** True while the globe-to-map morph runs. */
  viewTransitioning: boolean
}

/**
 * What `useEarthView(selector)` reads: the camera's view on the ellipsoid, without terrain (`center[2]` about 0 on the
 * globe, `zoom` not following the ground; `camera.getView()` gives terrain values), zeros until the camera is `ready`.
 */
export interface EarthViewState extends MapView {
  /** False until the first `update` placed the camera; the other fields are zeros before. */
  ready: boolean
}

/**
 * What `useEarthControls(selector)` reads: which of the pointer and keyboard features the mounted `<EarthControls>` has on.
 * Every field is false (and `instance` null) while no controls are attached. The vanilla `EarthViewControls` is the source
 * of truth and mirrors its settings here; change them by mounting the `EarthControls*` parts (or, in vanilla, through its properties). `doubleClickZoom` is the setting, not whether a tool holds it off right now.
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const keyboardOn = earth.controlsStore.getState().keyboard
 * ```
 */
export interface EarthControlsState {
  /** The attached controls, or null before `<EarthControls>` mounts. */
  instance: EarthViewControls<CameraController, CameraController> | null
  /** Arrows, `+` / `-` and `Shift` + arrows move the camera while the map has focus. */
  keyboard: boolean
  /** `Shift` + drag zooms to the box drawn. */
  boxZoom: boolean
  /** Double-click or double-tap zooms in on that point. */
  doubleClickZoom: boolean
  /** The wheel zooms only with `Ctrl` and one finger scrolls the page. */
  cooperativeGestures: boolean
}

/**
 * What `useAtmosphere(selector)` reads: the features of the mounted `<Atmosphere>` (see `AtmosphereFeatures`), its vanilla
 * `instance`, and `setHaze`. Every feature is false (and `instance` null) while no atmosphere is mounted.
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const { instance, lightShaftsReady } = earth.atmosphereStore.getState()
 * ```
 *
 * @internal
 */
export interface EarthAtmosphereState extends AtmosphereFeatures {
  /** The attached atmosphere, or null before `<Atmosphere>` mounts. */
  instance: Atmosphere | null
  /**
   * Changes the haze live (`Atmosphere.setParameters`): the lookup textures for it load aside while the sky on screen stays,
   * then swap in, and no shader compiles. Takes the parameters `AtmosphereParameters.fromVisibility` or `fromAerosol` make.
   * Remembered, and applied to each atmosphere set later that it fits (one with other compiled-in fields skips it). Fields beyond the haze are compiled
   * in: they warn and change nothing.
   */
  setHaze: (parameters: AtmosphereParameters) => void
}

/**
 * Every atmosphere feature off: the atmosphere store without an atmosphere.
 *
 * @internal
 */
export const NO_ATMOSPHERE_FEATURES: AtmosphereFeatures = {
  ready: false,
  stars: false,
  starFieldRevision: 0,
  heightFog: false,
  objectShadows: false,
  lightShafts: false,
  lightShaftsReady: false,
  aerialPerspectiveVolume: false,
  aerialPerspectiveVolumeReady: false,
  standInSky: false,
}

/**
 * The store `Earth.store` starts with: not loaded, not idle, on the globe.
 *
 * @internal
 */
export const createEarthStateStore = (instance: Earth): Store<EarthState> => {
  return createStore<EarthState>({ instance, loaded: false, idle: false, viewMode: '3d', viewMorph: 0, viewTransitioning: false })
}

/**
 * The store `Earth.controlsStore` starts with: no controls attached.
 *
 * @internal
 */
export const createControlsStore = (): Store<EarthControlsState> => {
  return createStore<EarthControlsState>({ instance: null, keyboard: false, boxZoom: false, doubleClickZoom: false, cooperativeGestures: false })
}

/**
 * The store `Earth.atmosphereStore` starts with: no atmosphere, and `setHaze` calling the earth's.
 *
 * @internal
 */
export const createAtmosphereStore = (setHaze: (parameters: AtmosphereParameters) => void): Store<EarthAtmosphereState> => {
  return createStore<EarthAtmosphereState>({ ...NO_ATMOSPHERE_FEATURES, instance: null, setHaze })
}

/**
 * The store `Earth.viewStore` starts with: not ready, zeros.
 *
 * @internal
 */
export const createViewStore = (): Store<EarthViewState> => {
  return createStore<EarthViewState>({ ready: false, center: [0, 0, 0], zoom: 0, headingDegrees: 0, pitchDegrees: 0, distanceMeters: 0 })
}
