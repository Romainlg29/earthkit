import type { FeatureCollection } from 'geojson'
import { PLUGIN_API_VERSION, type PluginContext, type StatefulPlugin } from '@earthkit/globe/plugin'
import { shallowEqual, type Earth } from '@earthkit/globe'
import { type GeoJsonSource } from '@earthkit/globe/vector'

import type { DrawFeatureInput, DrawOptions, DrawState, DrawStateListener } from './drawTypes.js'
import { DrawInput } from './drawInput.js'
import { INVALIDATE_PADDING_DEGREES, INVALIDATE_PADDING_FRACTION } from './drawRendering.js'
import { createFeatureId, FeatureStore, type FeatureStoreChange } from './FeatureStore.js'
import { padBounds } from './geometry/positions.js'
import type { DrawMode } from './modes/DrawMode.js'
import { StaticMode, type DrawModeContext } from './modes/DrawMode.js'
import { ELEMENT_MODES, GIZMO_SPACES, GIZMO_TOOLS, SelectMode, type ElementMode, type GizmoSpace, type GizmoTool } from './modes/SelectMode.js'
import { LineStringMode, PointMode, PolygonMode } from './modes/PathModes.js'
import { CircleMode, RectangleMode, SphereMode } from './modes/ShapeModes.js'
import { LiveOverlay } from './render/LiveOverlay.js'
import { SolidFeatures } from './render/SolidFeatures.js'
import { resolveStyle } from './style.js'
import type { DrawFeature, DrawGeometry, DrawStyle, DrawStyleInput, DrawStyleState } from './types.js'

export type { DrawEventMap, DrawFeatureInput, DrawOptions, DrawState, DrawStateListener } from './drawTypes.js'

/** The state of a feature that is neither selected nor being drawn. */
const PLAIN_STATE: DrawStyleState = Object.freeze({ selected: false, drawing: false })

/**
 * Headless drawing on the globe and the flat map, as an earthkit plugin: points, line strings, polygons and
 * solid meshes (multipolygons of faces with altitudes), output as GeoJSON. It draws the features (draped on the terrain, styled by `style`) and the handles of the feature in
 * progress, and nothing else: no buttons, no CSS. Build your toolbar from `getState()`, `subscribe` and the actions.
 *
 * Taps place vertices; one finger still pans the map between taps and two fingers still pinch, on the globe and on the
 * flat map. Finished features are draped like an imagery layer (redrawn once when they change); what is being drawn
 * moves in a screen-space overlay every frame.
 *
 * @example
 * ```ts
 * import { Draw } from '@earthkit/draw'
 * const draw = new Draw()
 * const polygonButton = document.createElement('button')
 * const finishButton = document.createElement('button')
 * const save = (features: unknown) => localStorage.setItem('features', JSON.stringify(features))
 * earth.addPlugin(draw)
 * polygonButton.onclick = () => draw.setMode('polygon')
 * draw.addEventListener('create', ({ features }) => save(features))
 * draw.subscribe(state => (finishButton.disabled = !state.canFinish))
 * ```
 */
export class Draw extends DrawInput implements StatefulPlugin<DrawState> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly store = new FeatureStore()
  protected readonly modes = new Map<string, DrawMode>()
  protected mode: DrawMode
  protected styleInput: DrawStyleInput | undefined
  /** Whether keys act on the mode (`DrawOptions.keyboard`). */
  readonly keyboard: boolean
  protected gizmoTool: GizmoTool = 'all'
  protected gizmoSpace: GizmoSpace = 'world'
  protected readonly makeId: () => string
  protected readonly listeners = new Set<DrawStateListener>()
  protected state: DrawState
  protected readonly modeContext: DrawModeContext
  constructor({ name = 'draw', modes, mode = 'static', style, features, keyboard = false, createId = createFeatureId, source }: DrawOptions = {}) {
    super()
    this.name = name
    this.styleInput = style
    this.keyboard = keyboard
    this.makeId = createId
    for (const each of modes ?? [
      new StaticMode(),
      new SelectMode(),
      new PointMode(),
      new LineStringMode(),
      new PolygonMode(),
      new CircleMode(),
      new RectangleMode(),
      new SphereMode(),
    ]) {
      if (this.modes.has(each.name)) throw new Error(`Draw: two modes are named "${each.name}"; give each mode a unique name.`)

      this.modes.set(each.name, each)
    }

    const first = this.modes.get(mode)

    if (first === undefined) throw new Error(`Draw: no mode named "${mode}"; pick one of ${[...this.modes.keys()].join(', ')}, or add it to \`modes\`.`)

    this.mode = first
    // The gizmo settings start as the first select mode's.
    const select = [...this.modes.values()].find((each): each is SelectMode => each instanceof SelectMode)

    if (select !== undefined) {
      this.gizmoTool = select.gizmoTool
      this.gizmoSpace = select.gizmoSpace
    }

    this.modeContext = this.createModeContext()
    if (features !== undefined) this.store.replace(this.withIds(features))

    this.store.subscribe(this.onStoreChange)
    this.state = this.computeState()
    if (source !== undefined) this.setSource(source)
  }

  /** The current state. The same object until something changes. */
  getState = (): DrawState => this.state

  /** Calls `listener` on each change of state, and returns the function that stops it. */
  subscribe = (listener: DrawStateListener): (() => void) => {
    this.listeners.add(listener)

    return () => this.listeners.delete(listener)
  }

  /** Switches to a mode by name, dropping whatever the old mode had in progress. */
  setMode(name: string): void {
    const next = this.modes.get(name)

    if (next === undefined) throw new Error(`Draw.setMode: no mode named "${name}"; pick one of ${[...this.modes.keys()].join(', ')}, or add it to \`modes\`.`)

    if (next === this.mode) return

    const previous = this.mode

    if (this.earth !== null) this.exitMode()

    this.mode = next
    if (this.earth !== null) next.enter(this.modeContext)

    this.refresh()
    this.dispatchEvent({ type: 'modechange', mode: next.name, previousMode: previous.name })
  }

  /** The active mode. */
  getMode(): DrawMode {
    return this.mode
  }

  /** Completes the feature being drawn, when it has enough vertices. */
  finish(): void {
    this.mode.finish()
  }

  /** Drops the feature being drawn. */
  cancel(): void {
    this.mode.cancel()
  }

  /** Removes the last vertex of the feature being drawn, or takes back the last edit in the select mode. */
  undo(): void {
    this.mode.undo()
  }

  /**
   * Which handles the select mode's gizmo shows: `'all'` (arrows, planes, the center ring, rotation arcs and scale cubes
   * together), or only those of `'move'`, `'rotate'` or `'scale'`. Headless: build the buttons from `state.gizmoTool`.
   */
  setGizmoTool(tool: GizmoTool): void {
    if (!GIZMO_TOOLS.includes(tool)) throw new Error(`Draw.setGizmoTool: "${String(tool)}" is no gizmo tool; pick one of ${GIZMO_TOOLS.join(', ')}.`)

    this.gizmoTool = tool
    for (const mode of this.modes.values()) if (mode instanceof SelectMode) mode.setGizmoTool(tool)

    this.refresh()
  }

  /** The gizmo's axes: east, north and up (`'world'`), or the selected feature's own (`'local'`, see `featureAxes`). */
  setGizmoSpace(space: GizmoSpace): void {
    if (!GIZMO_SPACES.includes(space)) throw new Error(`Draw.setGizmoSpace: "${String(space)}" is no gizmo space; pick 'world' or 'local'.`)

    this.gizmoSpace = space
    for (const mode of this.modes.values()) if (mode instanceof SelectMode) mode.setGizmoSpace(space)

    this.refresh()
  }

  /**
   * Which elements the select mode's edit mode picks: `'vertex'`, `'edge'` or `'face'` (what was picked is dropped).
   * Headless: build the buttons from `state.elementMode`; a double tap on a mesh switches to `'face'`.
   */
  setElementMode(mode: ElementMode): void {
    if (!ELEMENT_MODES.includes(mode)) throw new Error(`Draw.setElementMode: "${String(mode)}" is no element mode; pick 'vertex', 'edge' or 'face'.`)

    for (const each of this.modes.values()) if (each instanceof SelectMode) each.setElementMode(mode)

    this.refresh()
  }

  /**
   * Extrudes what is picked in edit mode, as E does with `keyboard`: a mesh's faces along their mean normal as one
   * region (a polygon's face becomes a prism), edges straight up into new faces, and a line, whatever is picked of it,
   * into a wall. One `update`, one undo step; what it made stays picked. Without `distanceMeters`, half the arrow's
   * length (about 40 px on the screen). Returns false when nothing can be extruded (`state.canExtrude`), and for a
   * negative distance on a line or a polygon's face (a mesh's faces extrude inwards, its edges down).
   */
  extrude(distanceMeters?: number): boolean {
    return this.mode instanceof SelectMode ? this.mode.extrude(distanceMeters) : false
  }

  /**
   * Picks every vertex, edge or face (`state.elementMode`) of the selected feature in edit mode, as A does with
   * `keyboard`: a drag on one of them, or the move gizmo over them, moves them all. Returns false outside edit mode.
   */
  selectAllElements(): boolean {
    const done = this.mode instanceof SelectMode && this.mode.selectAllElements()

    this.refresh()

    return done
  }

  /** Drops what is picked in edit mode, as Alt+A does with `keyboard`. Returns false when nothing was picked. */
  clearElementSelection(): boolean {
    const done = this.mode instanceof SelectMode && this.mode.clearElementSelection()

    this.refresh()

    return done
  }

  /** Ids of the selected features. */
  getSelectedIds(): readonly string[] {
    return this.mode.selectedFeatureIds()
  }

  /**
   * Selects features by id (an empty list clears the selection). Switches to the `'select'` mode first when the active
   * mode does not select.
   */
  select(ids: readonly string[]): void {
    if (this.mode.setSelection(ids)) {
      this.refresh()

      return
    }

    if (!this.modes.has('select')) throw new Error('Draw.select: no mode selects features; add a SelectMode to `modes`.')

    this.setMode('select')
    this.mode.setSelection(ids)
    // Before install the mode has no context to refresh through.
    this.refresh()
  }

  /** Deletes what is selected: the picked vertex of the selected feature, or else the selected features. Fires `update` or `delete`. */
  deleteSelected(): boolean {
    return this.mode.deleteSelection()
  }

  /** Every finished feature, as a GeoJSON feature collection (the same object until something changes). */
  getFeatures(): FeatureCollection<DrawGeometry> {
    return this.store.toFeatureCollection()
  }

  getFeature(id: string): DrawFeature | undefined {
    return this.store.get(id)
  }

  /**
   * Adds features, giving those without an id one; a feature whose id is taken replaces it. Returns the ids. Fires
   * `create` for new ones and `update` for replaced ones.
   */
  addFeatures(features: DrawFeatureInput): string[] {
    const withIds = this.withIds(features)
    const added = withIds.filter(feature => !this.store.has(feature.id))
    const updated = withIds.filter(feature => this.store.has(feature.id))

    this.store.set(withIds)
    if (added.length > 0) this.dispatchEvent({ type: 'create', features: added })

    if (updated.length > 0) this.dispatchEvent({ type: 'update', features: updated })

    this.dispatchChange()

    return withIds.map(feature => feature.id)
  }

  /** Removes features by id. Fires `delete`. */
  removeFeatures(ids: readonly string[]): void {
    const removed = ids.map(id => this.store.get(id)).filter((feature): feature is DrawFeature => feature !== undefined)

    if (removed.length === 0) return

    this.store.remove(ids)
    this.dispatchEvent({ type: 'delete', features: removed })
    this.dispatchChange()
  }

  /** Removes every feature. Fires `delete`. */
  clear(): void {
    this.removeFeatures([...this.store.values()].map(feature => feature.id))
  }

  /**
   * Edits a `GeoJsonSource` in place: its features become Draw's features (no copy of their coordinates), and every
   * change is written back to it with `updateData` once made (on release, not on each frame of a drag). Its layers keep
   * drawing its features; Draw only draws, in its overlay, the ones it edits, hidden from its tiles meanwhile. The
   * features Draw held before are dropped; `null` stops editing. Points, lines, polygons and multipolygons are
   * editable, others stay untouched; features without an id are given one first. The source's data must be an object,
   * not a URL; call `setSource` again after changing it elsewhere (the selection drops only when the source changes).
   */
  setSource(source: GeoJsonSource | null): void {
    if (source === null && this.source === null) return

    if (source === null) this.sourceKeys.clear()

    const features = source === null ? [] : this.featuresOfSource(source)

    if (source !== this.source) {
      this.source?.setHiddenFeatureIds([])
      // Another data set: what was selected there must not select a feature of the same id here.
      for (const mode of this.modes.values()) mode.setSelection([])
    }

    this.source = source
    this.fillingFromSource = true
    try {
      // Checked once already, in `featuresOfSource`.
      this.store.replace(features, { validated: true })
    } finally {
      this.fillingFromSource = false
    }

    this.refreshDraped(null, true)
    this.dispatchChange()
  }

  /** The GeoJSON source edited in place (`setSource`), or null. */
  getSource(): GeoJsonSource | null {
    return this.source
  }

  /** Changes how features look, and redraws them. */
  setStyle(style: DrawStyleInput | undefined): void {
    this.styleInput = style
    this.refreshDraped(null, true)
    this.overlayDirty = true
    this.earth?.requestFrame()
  }

  /** The full style of a feature. */
  styleOf(feature: DrawFeature, state?: DrawStyleState): DrawStyle {
    return resolveStyle(this.styleInput, feature, state ?? PLAIN_STATE)
  }

  install(context: PluginContext): void {
    const earth = context.earth

    this.earth = earth
    const overlay = new LiveOverlay(earth)

    this.overlay = overlay
    context.addObject(overlay.object)
    const solids = new SolidFeatures(earth)

    this.solids = solids
    context.addObject(solids.object)
    this.drapedLayer = context.registerDrapedLayer({
      id: `${this.name}:features`,
      premultipliedAlpha: true,
      bounds: () => {
        const bounds = this.draped.bounds()

        return bounds === null ? null : padBounds(bounds, INVALIDATE_PADDING_FRACTION, INVALIDATE_PADDING_DEGREES)
      },
      draw: inputs => this.draped.draw(inputs),
    })
    this.installPointerEvents(context)
    if (this.keyboard && typeof window !== 'undefined') this.installKeyboard(context)

    context.onUpdate(frame => {
      solids.update()
      this.updateOverlay(frame)
    })
    context.onDispose(() => {
      this.exitMode()
      this.source?.setHiddenFeatureIds([])
      this.applyCursor(null)
      overlay.dispose()
      this.overlay = null
      solids.dispose()
      this.solids = null
      this.drapedLayer = null
      this.earth = null
    })
    this.mode.enter(this.modeContext)
    this.refresh()
    this.refreshDraped(null, true)
  }

  protected installPointerEvents(context: PluginContext): void {
    // A press goes to the mode that took it until it ends: a mode switched to mid-press never sees it.
    context.addPointerInteraction({
      pointerDown: event => {
        const taken = this.mode.pointerDown(this.fromInteraction(event))

        if (taken) this.pressMode = this.mode

        return taken
      },
      pointerMove: event => this.pressMode?.pointerMove(this.fromInteraction(event)),
      pointerUp: event => {
        const mode = this.pressMode

        this.pressMode = null
        mode?.pointerUp(this.fromInteraction(event))
      },
      pointerCancel: () => this.cancelPress(),
    })
    context.addEventListener('click', event => this.mode.click(this.fromEarthEvent(event)))
    context.addEventListener('doubleclick', event => this.mode.doubleClick(this.fromEarthEvent(event)))
    context.addEventListener('pointermove', event => {
      if ((event.originalEvent as PointerEvent).pointerType !== 'touch' && (event.originalEvent as PointerEvent).buttons === 0) {
        this.mode.hover(this.fromEarthEvent(event))
      }
    })
  }

  protected installKeyboard(context: PluginContext): void {
    window.addEventListener('keydown', this.onKeyDown)
    // Captured on the window, before the camera controls see a right press.
    window.addEventListener('pointerdown', this.onSecondaryPress, true)
    window.addEventListener('pointerup', this.onSecondaryRelease, true)
    window.addEventListener('contextmenu', this.onContextMenu, true)
    window.addEventListener('blur', this.onFocusLost)
    window.addEventListener('focusout', this.onFocusOut, true)
    context.onDispose(() => {
      window.removeEventListener('keydown', this.onKeyDown)
      window.removeEventListener('pointerdown', this.onSecondaryPress, true)
      window.removeEventListener('pointerup', this.onSecondaryRelease, true)
      window.removeEventListener('contextmenu', this.onContextMenu, true)
      window.removeEventListener('blur', this.onFocusLost)
      window.removeEventListener('focusout', this.onFocusOut, true)
    })
  }

  uninstall(): void {
    this.draped.dispose()
  }

  inspect(): unknown {
    return { mode: this.mode.name, features: this.store.size, solids: this.solids?.size ?? 0, live: [...this.liveIds], modeState: this.mode.inspect() }
  }

  protected createModeContext(): DrawModeContext {
    const context: DrawModeContext = {
      earth: undefined as never,
      store: this.store,
      heights: undefined as never,
      style: (feature, state) => this.styleOf(feature, state),
      createId: () => this.makeId(),
      project: (position, fallbackHeightMeters = 0) =>
        this.overlay?.project(position[0], position[1], this.overlay.heights.heightAt(position[0], position[1], fallbackHeightMeters), { x: 0, y: 0 }) ?? null,
      projectAtHeight: (position, heightMeters) => this.overlay?.project(position[0], position[1], heightMeters, { x: 0, y: 0 }) ?? null,
      depthAtHeight: (position, heightMeters) => this.overlay?.depth(position[0], position[1], heightMeters) ?? null,
      viewVersion: () => this.viewVersionNumber,
      changed: () => this.refresh(),
      create: features => {
        this.store.set(features)
        this.dispatchEvent({ type: 'create', features })
        this.dispatchChange()
      },
      update: features => {
        this.store.set(features)
        this.dispatchEvent({ type: 'update', features })
        this.dispatchChange()
      },
      remove: ids => this.removeFeatures(ids),
      setCursor: cursor => this.applyCursor(cursor),
      holdDoubleClickZoom: () => {
        this.doubleClickZoomRelease ??= this.earth?.interactions.holdDoubleClickZoom() ?? null
      },
      releaseDoubleClickZoom: () => {
        this.doubleClickZoomRelease?.()
        this.doubleClickZoomRelease = null
      },
    }

    // Read when used, once the earth is installed.
    Object.defineProperties(context, {
      earth: { get: () => this.requireEarth(), enumerable: true },
      heights: { get: () => this.requireOverlay().heights, enumerable: true },
    })

    return context
  }

  protected requireEarth(): Earth {
    if (this.earth === null) throw new Error(`Draw "${this.name}": not installed. Add it with earth.addPlugin(draw) or mount <DrawProvider>.`)

    return this.earth
  }

  /** The features with string ids (a new one when missing) and properties. */
  protected withIds(features: DrawFeatureInput): DrawFeature[] {
    const list = 'features' in features ? features.features : features
    // Editing a source with `promoteId`, a feature without an id is known by that property when it has it.
    const promoteId = this.source === null ? undefined : this.sourcePromoteId
    const idOf = (feature: (typeof list)[number]): string => {
      if (feature.id !== undefined && feature.id !== null) return String(feature.id)

      const promoted: unknown = promoteId === undefined ? undefined : feature.properties?.[promoteId]

      return typeof promoted === 'string' || typeof promoted === 'number' ? String(promoted) : this.makeId()
    }

    return list.map(feature => ({ ...feature, id: idOf(feature), properties: feature.properties ?? {} }) as DrawFeature)
  }

  protected requireOverlay(): LiveOverlay {
    if (this.overlay === null) throw new Error(`Draw "${this.name}": not installed. Add it with earth.addPlugin(draw) or mount <DrawProvider>.`)

    return this.overlay
  }

  protected onStoreChange = (change: FeatureStoreChange): void => {
    this.writeToSource(change)
    const changed = new Set<string>([...change.added, ...change.updated, ...change.removed.map(feature => feature.id)])

    this.refreshDraped(changed, false)
    this.refresh()
  }

  protected dispatchChange(): void {
    this.dispatchEvent({ type: 'change', features: this.store.toFeatureCollection() })
  }

  /** Recomputes the state and redraws the overlay after a mode or the store changed. */
  protected refresh(): void {
    // The mode may have taken features live or let them go.
    const live = this.mode.liveFeatureIds()

    if (live.length !== this.liveIds.size || live.some(id => !this.liveIds.has(id))) this.refreshDraped(null, false)

    this.overlayDirty = true
    this.earth?.requestFrame()
    const next = this.computeState()

    if (shallowEqual(next, this.state)) return

    this.state = next
    for (const listener of [...this.listeners]) listener(next)
  }

  protected computeState(): DrawState {
    const status = this.mode.status()

    return {
      mode: this.mode.name,
      modes: this.modeNames(),
      features: this.store.toFeatureCollection(),
      selectedIds: this.mode.selectedFeatureIds(),
      ...status,
      editingVertices: status.editingVertices ?? false,
      elementMode: status.elementMode ?? [...this.modes.values()].find((each): each is SelectMode => each instanceof SelectMode)?.elementMode ?? 'vertex',
      canExtrude: status.canExtrude ?? false,
      pickedElementCount: status.pickedElementCount ?? 0,
      gizmoTool: this.gizmoTool,
      gizmoSpace: this.gizmoSpace,
    }
  }

  protected cachedModeNames: readonly string[] = []

  protected modeNames(): readonly string[] {
    const names = [...this.modes.keys()]

    if (names.length !== this.cachedModeNames.length || names.some((name, index) => name !== this.cachedModeNames[index])) this.cachedModeNames = names

    return this.cachedModeNames
  }
}
