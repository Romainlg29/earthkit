import { Group, Vector2, type Camera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { EarthPlugin } from '../plugins/plugin.js'
import { DrapedLayerRegistry } from '../plugins/drapedLayers.js'
import { PluginManager } from '../plugins/PluginManager.js'
import { RenderPassRegistry } from '../plugins/renderPasses.js'
import { SkyLayerRegistry } from '../plugins/skyLayers.js'
import { StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import { SunShadowRegistry } from '../plugins/sunShadows.js'
import { SymbolEffectRegistry } from '../plugins/symbolEffects.js'
import { TerrainShadingRegistry } from '../plugins/terrainShadings.js'
import type { StyleRoot } from '../vector/styleRoot.js'
import { ViewMorph, type ViewMode, type ViewTransitionOptions } from '../view/ViewMorph.js'
import { Anchor, updateAnchors, type AnchorOptions } from './Anchor.js'
import type { Atmosphere } from './Atmosphere.js'
import { collectAttributions } from './attribution.js'
import { enableBackgroundCompilation, onBackgroundCompilationSettled, releaseUnusedPipelines } from './backgroundCompilation.js'
import { AtmosphereHaze, AtmosphereMirror, drawAtmosphereMaps, type AtmosphereMapLayers } from './earth/atmosphereLink.js'
import { EarthAttributions } from './earth/EarthAttributions.js'
import { EarthStyles } from './earth/EarthStyles.js'
import { earthIsLoading, isNearEarthCenter, nextLoadEvent } from './earth/frameStatus.js'
import {
  createAtmosphereStore,
  createControlsStore,
  createEarthStateStore,
  createViewStore,
  type EarthAtmosphereState,
  type EarthControlsState,
  type EarthInspection,
  type EarthOptions,
  type EarthState,
  type EarthViewState,
} from './earth/earthState.js'
import { inspectEarth } from './earth/inspectEarth.js'
import { listenToPointerEvents } from './earth/pointerEvents.js'
import { RenderedFeatureQuery } from './earth/RenderedFeatureQuery.js'
import { syncStatusStore, syncViewStore } from './earth/storeSync.js'
import { connectTerrain, disconnectTerrain } from './earth/terrainLink.js'
import { NightLights } from './earth/nightLights.js'
import { TerrainSymbolsFrame } from './earth/terrainSymbols.js'
import { EarthCamera, type MapView, type MapViewChange } from './EarthCamera.js'
import { CameraMotionDetector, EarthEventTracker, type EarthEventMap, type EarthFrameState, type ViewSample } from './events.js'
import type { RenderedFeature, RenderedFeatureQueryOptions, ScreenQueryGeometry } from './featureQuery.js'
import type { ElevatedTuple, GeographicTuple, GroundedTuple } from './geographicTuple.js'
import type { Imagery } from './Imagery.js'
import { LayerEvents } from './LayerEvents.js'
import { PointerInteractions } from './PointerInteractions.js'
import type { ProjectedPosition, ScreenPosition } from './projection.js'
import type { Store } from './store.js'
import type { Terrain } from './Terrain.js'
import { EarthTilesets, type TilesetHit } from './tileset/EarthTilesets.js'
import type { Tileset } from './Tileset.js'

export type {
  EarthAtmosphereState,
  EarthControlsState,
  EarthInspection,
  EarthOptions,
  EarthState,
  EarthViewState,
  TilesetInspection,
} from './earth/earthState.js'

/**
 * The root of a map: holds the terrain, imagery and atmosphere, all in Earth-centred, Earth-fixed
 * (ECEF, WGS84) metres. Add it to the scene and call `update` once per frame.
 *
 * @example
 * ```ts
 * import { Earth, Imagery, RasterTileSource, Terrain, QuantizedMeshSource } from '@earthkit/globe'
 * import { PerspectiveCamera, Scene } from 'three'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 *
 * const earth = new Earth({ initialView: { center: [2.35, 48.85], zoom: 5 } })
 * earth.setTerrain(new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain/' })] }))
 * earth.addImagery(new Imagery({ sources: [new RasterTileSource({ url: 'https://example.com/{z}/{x}/{y}.png' })] }))
 *
 * const scene = new Scene()
 * const camera = new PerspectiveCamera(60, 16 / 9, 1, 1e8)
 * scene.add(earth)
 * earth.connect(renderer)
 * renderer.setAnimationLoop(() => {
 *   earth.update(camera, renderer)
 *   renderer.render(scene, camera)
 * })
 * ```
 */
export class Earth extends Group<EarthEventMap> {
  date: Date
  terrain: Terrain | null = null
  atmosphere: Atmosphere | null = null
  /** The 3D Tiles layers on it. Add and remove them with `addTileset` and `removeTileset`; iterate this to list them. */
  readonly tilesets: EarthTilesets = new EarthTilesets(this)
  /** The globe-to-map morph, shared with the terrain, atmosphere and controls. Change it with `setView`. */
  readonly view = new ViewMorph()
  /** Zoom, centre, bounds and screen conversions for the camera the Earth is seen through. */
  readonly camera = new EarthCamera(this)
  /**
   * The Earth's status for UI, read in React with `useEarth(selector)`. `update` writes it only when a field changed, so
   * an idle map notifies nobody.
   */
  readonly store: Store<EarthState> = createEarthStateStore(this)

  /** The attached controls and the features they have on, read in React with `useEarthControls(selector)`. Written by `EarthViewControls`. */
  readonly controlsStore: Store<EarthControlsState> = createControlsStore()

  /**
   * The atmosphere's features, its instance and `setHaze`, read in React with `useAtmosphere(selector)`, also outside the canvas
   * and before `<Atmosphere>` mounts. Mirrors the atmosphere set with `setAtmosphere`.
   */
  readonly atmosphereStore: Store<EarthAtmosphereState> = createAtmosphereStore(parameters => this.haze.set(parameters))

  /** The haze `setHaze` gave, applied to the atmosphere and kept for one set later. */
  protected readonly haze: AtmosphereHaze = new AtmosphereHaze(() => this.atmosphere)
  protected readonly atmosphereMirror = new AtmosphereMirror(this.atmosphereStore)
  /** The camera's view for UI, read in React with `useEarthView(selector)`. Written when the camera moves. */
  readonly viewStore: Store<EarthViewState> = createViewStore()

  /** Main-thread time of the last `update()`, in milliseconds. */
  lastUpdateMilliseconds = 0
  /** Seconds since the previous `update()` if that one asked for this frame (returned true), else NaN: the gap was a pause. */
  frameIntervalSeconds = Number.NaN
  /** The installed plugins, in install order. Add and remove them with `addPlugin` and `removePlugin`. */
  readonly plugins: PluginManager = new PluginManager(this)
  /** Custom style layer types plugins registered (`context.registerStyleLayerType`), drawn by map style sources. */
  readonly styleLayerTypes = new StyleLayerTypeRegistry()
  /** Symbol effects plugins registered (`context.registerSymbolEffect`), for labels of layers whose metadata names one. */
  readonly symbolEffects = new SymbolEffectRegistry()
  /** Terrain shadings plugins registered (`context.registerTerrainShading`), run by the terrain's tile materials over the imagery. */
  readonly terrainShadings = new TerrainShadingRegistry()
  /** What plugins put between the sun and the ground (`context.registerSunShadow`: clouds), dimming the atmosphere's sunlight. */
  readonly sunShadows = new SunShadowRegistry()
  /** What plugins put in the sky (`context.registerSkyLayer`: clouds), for materials that reflect it (a sea). */
  readonly skyLayers = new SkyLayerRegistry()
  /** Screen effects plugins registered (`context.registerRenderPass`), built into the output by `EarthRenderPipeline`. */
  readonly renderPasses = new RenderPassRegistry()
  /** Layers plugins drape above every imagery layer (`context.registerDrapedLayer`), drawn by the terrain. */
  readonly drapedLayers = new DrapedLayerRegistry()
  /**
   * Pointer events scoped to style layers (`click`, `pointerenter`, `pointerleave`…), a pointer cursor over
   * layers, and hover feature-state. See `LayerEvents`.
   */
  readonly layerEvents: LayerEvents = new LayerEvents(this)
  /**
   * Presses plugins and apps take from the camera controls (dragging a vertex, a gizmo handle). Connected to the
   * canvas by `attachPointerEvents`. See `PointerInteractions`.
   */
  readonly interactions: PointerInteractions = new PointerInteractions(this.camera)
  /** The renderer that compiles `compileInBackground` materials asynchronously, once `update` has seen it initialised. */
  protected backgroundCompilationRenderer: WebGPURenderer | null = null
  /** What `whenLoaded` returns, once asked for. */
  protected loadedPromise: Promise<void> | null = null
  /** Removes the request for a frame when a background compile settles. */
  protected removeCompilationListener: (() => void) | null = null
  /** Anchors made by `createAnchor`, placed for the morph every frame. */
  protected readonly anchors = new Set<Anchor>()
  protected readonly events = new EarthEventTracker()
  protected readonly frameState: EarthFrameState = { cameraMoved: false, busy: false, view: undefined, pressHeld: false }
  protected readonly cameraMotion = new CameraMotionDetector()
  protected readonly viewportSize = new Vector2()
  protected readonly imagery = new Set<Imagery>()
  protected readonly attributions = new EarthAttributions(() => this.dispatchEvent({ type: 'attributionchange' }))
  /** `performance.now()` at the last `update()`, for the morph's clock. NaN before the first: a field that only holds numbers is not boxed. */
  protected lastUpdateTimestamp = Number.NaN
  protected askedForNextFrame = false
  /** The ellipsoid view `updateSymbols` read in this update, for `sampleView` (null outside an update, or when it read none). */
  protected frameEllipsoidView: MapView | null = null
  /** Whether the camera moved while nobody listened to `viewStore`. */
  protected viewStoreStale = false
  /** Applied by the first `update`. */
  protected pendingInitialView: MapViewChange | null
  /** Whether the app chose the view (`view` option, `setView`): styles' root `projection` then leaves it alone. */
  protected viewChosen: boolean
  /** The view the last style's root `projection` asked for, so only a change to it morphs again. */
  protected styleView: ViewMode | null = null
  /** Whether the starting camera is settled (`initialView`, or a style's root `center`…): later styles leave it. */
  protected initialViewSettled: boolean
  /** The camera of the last `update`, to tell whether the app placed it before a style's view arrived. */
  protected lastCamera: Camera | null = null
  /** Answers `queryRenderedFeatures`. */
  protected readonly featureQuery = new RenderedFeatureQuery({ camera: this.camera, imagery: this.imagery, viewportSize: this.viewportSize })
  /** What `drawAtmosphereMaps` draws on the globe. */
  protected readonly atmosphereMapLayers: AtmosphereMapLayers = { sunShadows: this.sunShadows, skyLayers: this.skyLayers }
  /** The map styles' root properties followed, and the terrain built from a style's root `terrain`. */
  protected readonly styles: EarthStyles = new EarthStyles({
    imagery: this.imagery,
    currentTerrain: () => this.terrain,
    attachTerrain: terrain => this.attachTerrain(terrain),
    applyRootView: root => this.applyStyleView(root),
    requestFrame: () => this.requestFrame(),
  })

  /** The element `attachPointerEvents` listens to, and how to stop listening. */
  protected pointerTarget: { element: HTMLElement; remove: () => void } | null = null
  protected readonly viewSample: ViewSample = { groundMetersPerPixel: 0, headingDegrees: 0, pitchDegrees: 0 }
  /** The imagery layers shown as lights at night (`Imagery.nightLights`). */
  protected readonly nightLights = new NightLights({ shadings: this.terrainShadings, imagery: this.imagery, earth: this })
  /** Places the terrain's labels and buildings for `updateSymbols`, with a frame made once and refilled each frame. */
  protected readonly symbolsFrame = new TerrainSymbolsFrame(this.viewportSize, this.view, () => this.requestFrame())

  constructor({ date = new Date(), view, initialView, cameraLimits }: EarthOptions = {}) {
    super()
    this.name = 'Earth'
    this.date = date
    this.pendingInitialView = initialView ?? null
    this.initialViewSettled = initialView !== undefined
    if (cameraLimits !== undefined) this.camera.setLimits(cameraLimits)

    this.viewChosen = view !== undefined
    if (view === '2d') this.view.setMode('2d', { durationSeconds: 0 })

    // Both are drawn into the atmosphere's maps each frame (`drawAtmosphereMaps`): a change needs a frame, no shader rebuild.
    this.skyLayers.subscribe(() => this.requestFrame())
    this.sunShadows.subscribe(() => this.requestFrame())
  }

  /**
   * Listens to pointer input on `element`, for the `click`, `doubleclick`, `contextmenu` and `pointermove`
   * events. `element` is the canvas, or the element that receives its events (R3F's `eventSource`); screen
   * positions are measured from `canvas` (default: `element`). `<Earth>` calls it. Calling it again moves
   * the listeners.
   */
  attachPointerEvents(element: HTMLElement, { canvas = element }: { canvas?: HTMLElement } = {}): void {
    this.detachPointerEvents()
    const stopListening = listenToPointerEvents({
      element,
      canvas,
      camera: this.camera,
      hasListeners: type => this.hasListeners(type),
      dispatch: event => this.dispatchEvent(event as never),
    })

    this.interactions.attach(element, canvas)
    this.pointerTarget = {
      element,
      remove: () => {
        this.interactions.detach()
        stopListening()
      },
    }
  }

  /** True when a listener waits for this event type. */
  protected hasListeners(type: string): boolean {
    const listeners = (this as unknown as { _listeners?: Record<string, unknown[] | undefined> })._listeners

    return (listeners?.[type]?.length ?? 0) > 0
  }

  /** The element `attachPointerEvents` listens to, or null. `layerEvents.addCursor` sets its cursor. */
  get pointerEventsElement(): HTMLElement | null {
    return this.pointerTarget?.element ?? null
  }

  /** Stops listening to pointer input. */
  detachPointerEvents(): void {
    this.pointerTarget?.remove()
    this.pointerTarget = null
  }

  /**
   * Morphs to the globe (`'3d'`) or the flat Web Mercator map (`'2d'`), over `durationSeconds` (default
   * 1.8, 0 switches at once). The map is anchored where the camera looks, and on the way to 2D the camera
   * turns to look straight down. The morph runs in `update`; `view.transitioning` tells when it is done.
   */
  setView(mode: ViewMode, options?: ViewTransitionOptions): void {
    this.viewChosen = true
    this.view.setMode(mode, options)
  }

  /**
   * Prepares the renderer for planet-scale coordinates: model-view matrices are computed in 64-bit on
   * the CPU (relative to the camera), so vertices stay stable at centimetre scale anywhere on Earth.
   */
  connect(renderer: WebGPURenderer): void {
    renderer.highPrecision = true
  }

  /**
   * Installs a plugin: it registers what it adds through a `PluginContext`, and `removePlugin` undoes all of
   * it. Throws if a different plugin with the same name is installed, or if the plugin was built for another
   * plugin API version (`PLUGIN_API_VERSION`). Adding the same plugin twice does nothing.
   */
  addPlugin(plugin: EarthPlugin): void {
    this.plugins.add(plugin)
  }

  /** Removes a plugin (or the plugin with this name) and undoes everything it registered. */
  removePlugin(plugin: EarthPlugin | string): void {
    this.plugins.remove(plugin)
  }

  /**
   * An `Object3D` at a geographic position, oriented east-north-up (x east, y north, z up, metres), that the
   * earth keeps on its spot through the globe-to-map morph, at the map's scale. Add it under the earth
   * (`earth.add(anchor)`, or `context.addObject(anchor)` in a plugin) and put your objects in it.
   * `anchor.dispose()` stops the updates and removes it.
   * @example
   * const anchor = earth.createAnchor([138.73, 35.36, 3800])
   * anchor.add(new Mesh(new SphereGeometry(100), material))
   * earth.add(anchor)
   */
  createAnchor(position: GeographicTuple, options?: AnchorOptions): Anchor {
    const anchor = new Anchor(position, options)

    this.trackAnchor(anchor)

    return anchor
  }

  /** Places an `Anchor` made with `new Anchor` for the morph every frame, until it is disposed. `createAnchor` does it for you. */
  trackAnchor(anchor: Anchor): void {
    anchor.update(this.view)
    this.anchors.add(anchor)
  }

  /**
   * Sets the ground. Without one (null), the earth builds terrain from the root `terrain` of its first map style
   * that has one (a `RasterDemSource` of the raster-dem source it names, with its exaggeration), and drops it when
   * the app sets a terrain again.
   */
  setTerrain(terrain: Terrain | null): void {
    const styles = this.styles

    if (styles.appTerrain === terrain && this.terrain === (terrain ?? styles.styleTerrain?.terrain ?? null)) return

    styles.appTerrain = terrain
    styles.updateTerrain()
  }

  protected attachTerrain(terrain: Terrain | null): void {
    if (this.terrain === terrain) return

    const previous = this.terrain

    if (previous !== null) disconnectTerrain(this, previous, this.imagery)

    this.terrain = terrain
    if (terrain !== null) connectTerrain(this, terrain, this.imagery)

    this.attributions.replace(previous, terrain)
  }

  /** Throws, stating the fix, when the terrain has no layer slot left for its sources (nothing changes then). */
  addImagery(imagery: Imagery): void {
    this.terrain?.addImagery(imagery)
    this.imagery.add(imagery)
    this.styles.follow()
    this.attributions.replace(null, imagery)
  }

  removeImagery(imagery: Imagery): void {
    this.imagery.delete(imagery)
    this.terrain?.removeImagery(imagery)
    this.styles.follow()
    this.attributions.replace(imagery, null)
  }

  /** Puts a 3D Tiles layer on the earth: photogrammetry, buildings, point clouds, Gaussian splats. */
  addTileset(tileset: Tileset): void {
    if (this.tilesets.add(tileset)) this.attributions.replace(null, tileset)
  }

  /** Takes a tileset off the earth. It keeps its tiles, to be added again; `tileset.dispose()` frees them. */
  removeTileset(tileset: Tileset): void {
    if (this.tilesets.delete(tileset)) this.attributions.replace(tileset, null)
  }

  /**
   * The tile, feature and place of a tileset under a screen point, or null where there is none or the terrain hides it.
   * `through: true` finds it behind the terrain too.
   * @example
   * earth.addEventListener('click', ({ screen }) => console.log(earth.pickTileset(screen)?.properties))
   */
  pickTileset(screen: ScreenPosition, options?: { through?: boolean }): TilesetHit | null {
    return this.tilesets.pick(screen, options)
  }

  /** A style's root `projection` (unless the app chose the view) and its starting view (first load, camera unplaced). */
  protected applyStyleView(root: StyleRoot): void {
    if (!this.viewChosen && root.view !== null && root.view !== this.styleView) {
      // The first style's projection applies at once; a later change morphs, as `setView` does.
      this.view.setMode(root.view, this.styleView === null ? { durationSeconds: 0 } : undefined)
      this.styleView = root.view
    }

    if (!this.initialViewSettled && root.initialView !== null) {
      this.initialViewSettled = true
      if (this.cameraUnplaced()) {
        this.pendingInitialView = root.initialView
        this.requestFrame()
      }
    }
  }

  /**
   * A pipeline done compiling: draw it, and fire `load` or `idle` if it was all that was left. Apart from `update`, which
   * runs every frame: a closure there would allocate its context on every call.
   */
  protected watchBackgroundCompilation(renderer: WebGPURenderer): void {
    this.backgroundCompilationRenderer = renderer
    this.removeCompilationListener ??= onBackgroundCompilationSettled(() => this.requestFrame())
  }

  /**
   * True while nothing placed the camera: no `jumpTo` or animation, and the camera is still where a fresh three.js
   * camera starts, near the Earth's centre (an app's `setCameraView`, controls or its own code put it outside).
   */
  protected cameraUnplaced(): boolean {
    return !this.camera.hasPlacedView && isNearEarthCenter(this.lastCamera)
  }

  /**
   * The credits of everything on the earth, de-duplicated: the terrain first, then the imagery layers in the
   * order they were added, then the tilesets. Each is a string of text, possibly with `<a href>` links (`parseAttribution` splits it
   * safely). `AttributionControl` shows them; listen to the `attributionchange` event to follow changes.
   */
  getAttributions(): string[] {
    return collectAttributions([...(this.terrain === null ? [] : [this.terrain]), ...this.imagery, ...this.tilesets])
  }

  setAtmosphere(atmosphere: Atmosphere | null): void {
    if (this.atmosphere !== null) {
      this.remove(this.atmosphere.light)
      this.atmosphere.objectShadows.requestFrame = null
    }

    this.atmosphere = atmosphere
    if (atmosphere !== null) {
      this.add(atmosphere.light)
      this.haze.apply(atmosphere)
      atmosphere.objectShadows.requestFrame = () => this.requestFrame()
    }

    this.atmosphereMirror.follow(atmosphere)
  }

  /**
   * Draws `sunShadows` into the atmosphere's sun shadow map (`SunShadowMap.update`) and `skyLayers` into its sky layer
   * map (`SkyLayerMap.update`), for this frame's camera and sun.
   */
  protected drawAtmosphereMaps(camera: Camera, renderer: WebGPURenderer): void {
    // Not before the renderer is initialised (it draws nothing until then): `enableBackgroundCompilation` succeeded.
    if (this.atmosphere === null || this.backgroundCompilationRenderer !== renderer) return

    // The flat map is unlit: nothing reads the maps there.
    drawAtmosphereMaps(this.atmosphere, camera, renderer, this.view.morph < 1 ? this.atmosphereMapLayers : null)
  }

  /**
   * Advances the view morph, loads tiles for the camera and moves the sun. Call once per frame, before
   * rendering. `deltaSeconds` (time since the last frame) drives the morph; without it the clock is used.
   * Returns true while the view is morphing, so hosts that render on demand can ask for another frame.
   */
  update(camera: Camera, renderer: WebGPURenderer, deltaSeconds?: number): boolean {
    const now = performance.now()
    const delta = deltaSeconds ?? (Number.isNaN(this.lastUpdateTimestamp) ? 0 : (now - this.lastUpdateTimestamp) / 1000)

    this.frameIntervalSeconds = this.askedForNextFrame ? (now - this.lastUpdateTimestamp) / 1000 : Number.NaN
    this.lastUpdateTimestamp = now
    this.frameEllipsoidView = null
    this.prepareFrame(camera, renderer)
    // Before the morph and the tiles, so they follow this frame's camera.
    const animating = this.camera.advanceAnimation(delta)

    this.applyCameraLimits()

    const morphing = this.view.transitioning && this.view.update(camera, Math.min(delta, 0.1))

    this.view.updateWorldCopies(camera)
    updateAnchors(this.anchors, this.view)
    this.terrain?.update(camera, renderer)
    this.tilesets.update(camera, renderer)
    const atmosphereNeedsFrame = this.updateAtmosphere(camera)

    this.nightLights.update(this.atmosphere?.sunDirectionECEF ?? null)
    const symbolsNeedFrame = this.updateSymbols(camera, renderer, delta, now)
    const cameraMoved = this.dispatchFrameEvents(camera, morphing)

    this.syncStores(cameraMoved)
    const pluginsNeedFrame = this.plugins.update(camera, delta, renderer)

    // After the plugins, so the shadows' own uniforms (the clouds' wind) are this frame's.
    this.drawAtmosphereMaps(camera, renderer)
    if (this.hasListeners('update')) this.dispatchEvent({ type: 'update' })

    this.frameEllipsoidView = null
    this.lastUpdateMilliseconds = performance.now() - now

    // After a move, one more frame tells whether the camera stopped (`moveend`).
    return (this.askedForNextFrame =
      morphing || this.view.transitioning || cameraMoved || animating || pluginsNeedFrame || symbolsNeedFrame || atmosphereNeedsFrame)
  }

  /** Keeps the camera within its limits: after the animation and the controls (which ran before this update), so every move does. */
  protected applyCameraLimits(): void {
    // Not before the camera is placed: a fresh camera inside the Earth would be moved out, and a style's start view lost.
    if (this.camera.hasLimits && this.pendingInitialView === null && !this.cameraUnplaced()) this.camera.applyLimits()
  }

  /** The renderer's size and background compilation, this frame's camera, and the initial view once the camera is known. */
  protected prepareFrame(camera: Camera, renderer: WebGPURenderer): void {
    renderer.getSize(this.viewportSize)
    if (this.backgroundCompilationRenderer !== renderer && enableBackgroundCompilation(renderer)) this.watchBackgroundCompilation(renderer)

    if (this.backgroundCompilationRenderer === renderer) releaseUnusedPipelines(renderer, this.lastUpdateTimestamp)

    this.camera.setCamera(camera)
    this.camera.setViewportSize(this.viewportSize.x, this.viewportSize.y)
    this.lastCamera = camera
    if (this.pendingInitialView !== null && this.camera.ready && !this.view.transitioning) {
      this.camera.jumpToInitialView(this.pendingInitialView)
      this.pendingInitialView = null
    }
  }

  /** Fades the sky and sunlight with the morph and moves the sun. True while the stand-in sky fades into the real one. */
  protected updateAtmosphere(camera: Camera): boolean {
    const atmosphere = this.atmosphere

    if (atmosphere === null) return false

    // The sky and haze belong to the globe: they fade out on the flat map.
    atmosphere.opacity = 1 - this.view.morph
    // The sun keeps lighting the ground the unroll has not reached yet; the flat map is unlit.
    atmosphere.light.intensity = this.view.morph < 1 ? 1 : 0

    return atmosphere.update(camera, this.date)
  }

  /**
   * Places the labels of map style sources that face the viewer, and sets their buildings standing in 3D. Returns
   * true while they need another frame.
   */
  protected updateSymbols(camera: Camera, renderer: WebGPURenderer, deltaSeconds: number, timeMilliseconds: number): boolean {
    const terrain = this.terrain

    if (terrain === null || (!terrain.hasScreenSymbols && !terrain.hasExtrusions) || !this.camera.ready) return false

    // The camera does not move for the rest of this update: `sampleView` reads this view too.
    this.frameEllipsoidView = this.camera.readEllipsoidView()
    this.symbolsFrame.setCamera(camera, this.frameEllipsoidView, renderer)
    this.symbolsFrame.setTime(deltaSeconds, timeMilliseconds)

    return this.symbolsFrame.update(terrain, this.atmosphere?.sunDirectionECEF ?? null)
  }

  /** Mirrors this frame's status and camera into the stores, touching them only when something changed. */
  protected syncStores(cameraMoved: boolean): void {
    syncStatusStore(this.store, this.events, this.view)
    if (!this.camera.ready) return

    // Nobody reads the view store: skip the camera read, and catch up when the first listener subscribes.
    if (this.viewStore.listenerCount === 0) {
      this.viewStoreStale ||= cameraMoved

      return
    }

    if (!cameraMoved && this.viewStore.getState().ready && !this.viewStoreStale) return

    this.viewStoreStale = false
    // The view on the ellipsoid, as `sampleView` reads it: no terrain raycast.
    syncViewStore(this.viewStore, this.frameEllipsoidView ?? this.camera.readEllipsoidView())
  }

  /** Fires this frame's `move*`, `load` and `idle` events. Returns true when the camera moved. */
  protected dispatchFrameEvents(camera: Camera, morphing: boolean): boolean {
    camera.updateMatrixWorld()
    // A running morph counts as one move, even on frames where the camera itself holds still.
    const cameraMoved = this.cameraMotion.update(camera, this.viewportSize.x, this.viewportSize.y) || morphing
    const view = (cameraMoved || this.events.needsViewSample) && this.camera.ready ? this.sampleView() : undefined
    // One state object for every frame, not a literal: the frame loop allocates nothing at rest.
    const state = this.frameState

    state.cameraMoved = cameraMoved
    state.busy = morphing || this.view.transitioning || this.camera.animating || this.isLoading()
    state.view = view
    state.pressHeld = this.camera.pressHeld
    for (const type of this.events.update(state)) this.dispatchEvent({ type })

    return cameraMoved
  }

  /** The scale, heading and pitch at the centre, on the ellipsoid (cheap: no terrain raycast). */
  protected sampleView(): ViewSample {
    const view = this.frameEllipsoidView ?? this.camera.readEllipsoidView()

    this.viewSample.groundMetersPerPixel = this.camera.distanceToGroundMetersPerPixel(view.distanceMeters)
    this.viewSample.headingDegrees = view.headingDegrees
    this.viewSample.pitchDegrees = view.pitchDegrees

    return this.viewSample
  }

  /** True while terrain tiles or imagery are loading or waiting to be composed, shaders compile in the background, or the atmosphere is generating. */
  protected isLoading(): boolean {
    return earthIsLoading(this, this.backgroundCompilationRenderer)
  }

  /** True once the first view finished loading (the `load` event fired). */
  get loaded(): boolean {
    return this.events.loaded
  }

  /**
   * Resolves once the first view has finished loading (the `load` event): its terrain and imagery, the atmosphere, the
   * plugins' own loading (the clouds' noise) and the shaders compiling in the background. At once if it already has.
   * Every call returns the same promise, so React's `use` can suspend on it (`useEarthLoaded({ suspend: true })`). It never
   * settles if the earth is disposed before it loads.
   * @example await earth.whenLoaded(); hideLoadingScreen()
   */
  whenLoaded(): Promise<void> {
    this.loadedPromise ??= this.loaded ? Promise.resolve() : nextLoadEvent(this)

    return this.loadedPromise
  }

  /** True while nothing is moving, loading or composing (since the last `idle` event). */
  get idle(): boolean {
    return this.events.idle
  }

  /** Asks the host for a frame (the `framerequest` event), for changes made between frames. */
  requestFrame(): void {
    this.dispatchEvent({ type: 'framerequest' })
  }

  /** Where a geographic position appears on the screen. See `EarthCamera.project`. */
  project(position: GeographicTuple): ProjectedPosition {
    return this.camera.project(position)
  }

  /** The geographic position under a screen point, or null on sky. See `EarthCamera.unproject`. */
  unproject(screen: ScreenPosition): ElevatedTuple | null {
    return this.camera.unproject(screen)
  }

  /**
   * The features drawn at a screen point, or in a screen box (two opposite corners), or on the whole screen (no
   * geometry), in every `MapStyleSource`: MapLibre's `queryRenderedFeatures`. Top-most first: the top imagery
   * layer first, and within a style, labels (they draw above every shape) then shapes from the top style layer
   * down. Hits follow what is drawn: line widths, circle radii, placed label boxes, the zoom the terrain is
   * textured at there. Asynchronous: the vector worker answers. A box is followed on the ground along its outline;
   * its parts on the sky are left out.
   * @example
   * const [feature] = await earth.queryRenderedFeatures(event.screen, { layers: ['countries'] })
   * if (feature) feature.mapStyleSource.setFeatureState(feature, { selected: true })
   */
  queryRenderedFeatures(geometry?: ScreenQueryGeometry, options: RenderedFeatureQueryOptions = {}): Promise<RenderedFeature[]> {
    return this.featureQuery.query(geometry, options)
  }

  /**
   * Height of the ground as drawn at a position (radians): the terrain's, or the top of a tileset that counts as ground
   * where it is higher. Null where neither is loaded. Reads the terrain's mesh, and casts a ray only where a tileset
   * stands. To keep something above the ground, pass its height as `belowMeters`: no ray is cast from above
   * every top of the tilesets, and null can then also mean that it stands above them.
   */
  sampleGroundElevation(longitudeRadians: number, latitudeRadians: number, belowMeters?: number): number | null {
    const terrain = this.terrain?.sampleElevation(longitudeRadians, latitudeRadians) ?? null
    const tileset = this.tilesets.sampleElevation(longitudeRadians, latitudeRadians, belowMeters)

    return terrain === null || tileset === null ? (terrain ?? tileset) : Math.max(terrain, tileset)
  }

  /** Height of the loaded terrain at a position, or null where none is loaded. See `EarthCamera.queryTerrainElevation`. */
  queryTerrainElevation(position: GroundedTuple): number | null {
    return this.camera.queryTerrainElevation(position)
  }

  inspect(): EarthInspection {
    return inspectEarth(this, {
      terrainFromStyle: this.terrain !== null && this.styles.styleTerrain?.terrain === this.terrain,
      imageryLayers: this.imagery.size,
      compilationRenderer: this.backgroundCompilationRenderer,
    })
  }

  override dispose(): void {
    this.removeCompilationListener?.()
    this.removeCompilationListener = null
    this.layerEvents.dispose()
    this.plugins.clear()
    // The stores keep their last values and their listeners: React unsubscribes them as the components unmount.
    for (const anchor of this.anchors) anchor.dispose()

    this.anchors.clear()
    this.detachPointerEvents()
    this.camera.stop()
    this.attributions.dispose()
    this.styles.dispose()
    this.terrain?.dispose()
    this.tilesets.dispose()
    this.atmosphereMirror.follow(null)
    this.atmosphere?.dispose()
  }
}
