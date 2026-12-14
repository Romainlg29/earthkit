import type { OverlayContent } from '../render/LiveOverlay.js'
import type { DrawFeature, DrawPointerEvent } from '../types.js'
import { DrawMode, type DrawModeContext, type DrawModeStatus, IDLE_STATUS, NO_FEATURE_IDS } from './DrawMode.js'
import { inspectSelect, selectKeyDown } from './select/selectKeys.js'
import {
  ELEMENT_MODES,
  type ElementMode,
  type ElementScreens,
  type FeatureElements,
  GIZMO_SPACES,
  GIZMO_TOOLS,
  type GizmoHandleOnScreen,
  type GizmoSpace,
  type GizmoTool,
  type SelectModeOptions,
  type TransformKind,
} from './select/selectShared.js'
import { SelectState } from './select/SelectState.js'

export {
  ELEMENT_MODES,
  GIZMO_SPACES,
  GIZMO_TOOLS,
  type ElementMode,
  type FeatureElements,
  type GizmoBasis,
  type GizmoHandle,
  type GizmoHandleOnScreen,
  type GizmoSpace,
  type GizmoTool,
  type PickedElement,
  type SelectDrag,
  type SelectModeOptions,
  type TransformKind,
} from './select/selectShared.js'

/**
 * Selects and edits finished features: a tap selects, a selected line, polygon or mesh shows a gizmo to move, turn and
 * scale it, and a second tap enters edit mode for its vertices, edges or faces. Every edit fires `update` once, on
 * release. The gestures are in the draw-features skill, "Selecting and editing features"; edit mode in edit-shapes.
 *
 * @example
 * ```ts
 * import { Draw, StaticMode, PolygonMode, SelectMode } from '@earthkit/draw'
 * const draw = new Draw({ modes: [new StaticMode(), new PolygonMode(), new SelectMode({ snapping: true, gizmoSizePixels: 96 })] })
 * draw.setMode('select')
 * ```
 */
export class SelectMode extends DrawMode {
  readonly name: string = 'select'
  readonly moveFeatures: boolean
  readonly editVertices: boolean
  readonly move: boolean
  readonly rotate: boolean
  readonly scale: boolean
  readonly snapping: boolean
  readonly snapDegrees: number
  readonly gizmoSizePixels: number
  /** What is selected, picked, dragged and hovered, and the collaborators that hit test, draw and edit. */
  protected readonly state: SelectState

  constructor(options: SelectModeOptions = {}) {
    super()
    this.state = new SelectState(options, {
      selectedFeatureIds: () => this.selectedFeatureIds(),
      setSelection: ids => this.setSelection(ids),
      setEditingVertices: editing => this.setEditingVertices(editing),
      setElementMode: mode => this.setElementMode(mode),
      canEditVertices: feature => this.canEditVertices(feature),
      editsElements: feature => this.editsElements(feature),
      showsVertexHandles: feature => this.showsVertexHandles(feature),
      showsGizmo: feature => this.showsGizmo(feature),
      rememberGround: ground => this.rememberGround(ground),
      elementsOf: feature => this.elementsOf(feature),
      screensOf: (feature, elements) => this.screensOf(feature, elements),
      click: event => this.click(event),
      pointerCancel: () => this.pointerCancel(),
      liveFeatureIds: () => this.liveFeatureIds(),
      canExtrude: () => this.canExtrude,
    })
    this.moveFeatures = this.state.moveFeatures
    this.editVertices = this.state.editVertices
    this.move = this.state.move
    this.rotate = this.state.rotate
    this.scale = this.state.scale
    this.snapping = this.state.snapping
    this.snapDegrees = this.state.snapDegrees
    this.gizmoSizePixels = this.state.gizmoSizePixels
  }

  override enter(context: DrawModeContext): void {
    super.enter(context)
    const state = this.state

    state.context = context
    context.setCursor(null)
    // Changes made elsewhere (addFeatures, clear, another tool) end what was picked and what undo would restore.
    state.unsubscribeStore = context.store.subscribe(() => {
      if (state.committing) return

      state.undoStack.length = 0
      if (state.picked !== null && context.store.get(state.picked.feature.id) !== state.picked.feature) state.picked = null

      // The feature may have fewer vertices now: what was under the mouse is found again on the next move.
      state.hoveredElement = null
      state.hoveredArrow = false
      if (state.keyboardTransform !== null && context.store.get(state.keyboardTransform.base.id) !== state.keyboardTransform.base) {
        state.keyboardTransform = null
      }
    })
  }

  override exit(): void {
    const state = this.state

    state.drag = null
    state.pressStart = null
    state.keyboardTransform = null
    state.hoveredHandle = null
    state.hoveredElement = null
    state.hoveredArrow = false
    this.setSelection([])
    state.unsubscribeStore?.()
    state.unsubscribeStore = null
    state.undoStack.length = 0
    state.hitInputCache = null
    super.exit()
    state.context = null
  }

  /** Which handles the gizmo shows. */
  get gizmoTool(): GizmoTool {
    return this.state.tool
  }

  /** The gizmo's axes. */
  get gizmoSpace(): GizmoSpace {
    return this.state.space
  }

  /** Shows all the gizmo's handles (`'all'`) or only one tool's. `Draw.setGizmoTool` calls it. */
  setGizmoTool(tool: GizmoTool): void {
    if (!GIZMO_TOOLS.includes(tool)) throw new Error(`SelectMode.setGizmoTool: "${String(tool)}" is no gizmo tool; pick one of ${GIZMO_TOOLS.join(', ')}.`)

    if (tool === this.state.tool) return

    this.state.tool = tool
    this.state.hoveredHandle = null
    this.context?.changed()
  }

  /** Puts the gizmo's axes along east, north and up (`'world'`) or the feature's own (`'local'`). `Draw.setGizmoSpace` calls it. */
  setGizmoSpace(space: GizmoSpace): void {
    if (!GIZMO_SPACES.includes(space)) throw new Error(`SelectMode.setGizmoSpace: "${String(space)}" is no gizmo space; pick 'world' or 'local'.`)

    if (space === this.state.space) return

    this.state.space = space
    this.context?.changed()
  }

  /** The elements edit mode picks. */
  get elementMode(): ElementMode {
    return this.state.element
  }

  /** Picks vertices, edges or faces in edit mode (what was picked is dropped). `Draw.setElementMode` calls it. */
  setElementMode(mode: ElementMode): void {
    if (!ELEMENT_MODES.includes(mode)) throw new Error(`SelectMode.setElementMode: "${String(mode)}" is no element mode; pick 'vertex', 'edge' or 'face'.`)

    const state = this.state

    if (mode === state.element) return

    state.element = mode
    state.picked = null
    state.hoveredElement = null
    state.hoveredArrow = false
    // A drag in progress picked its element in the old mode: dropped, its release does nothing.
    state.drag = null
    state.pressStart = null
    this.context?.changed()
  }

  override selectedFeatureIds(): readonly string[] {
    const state = this.state
    // Features removed elsewhere leave the selection.
    const store = this.context?.store

    if (store !== undefined && state.selection.some(id => !store.has(id))) {
      const remaining = state.selection.filter(id => store.has(id))

      state.selection = remaining.length === 0 ? NO_FEATURE_IDS : remaining
      if (state.picked !== null && !store.has(state.picked.feature.id)) state.picked = null

      state.hoveredElement = null
      state.hoveredArrow = false
      if (remaining.length === 0) {
        state.vertexEditing = false
        this.context?.releaseDoubleClickZoom()
      }
    }

    return state.selection
  }

  override setSelection(ids: readonly string[]): boolean {
    const state = this.state
    const store = this.context?.store
    const next = store === undefined ? [...ids] : ids.filter(id => store.has(id))
    const same = next.length === state.selection.length && next.every((id, index) => id === state.selection[index])

    // While something is selected, a double tap enters edit mode rather than zooming, even on presses nobody takes
    // (`moveFeatures: false`). The first tap selects, so the hold is in place before the second press.
    if (next.length > 0) this.context?.holdDoubleClickZoom()
    else this.context?.releaseDoubleClickZoom()

    if (!same) {
      state.selection = next.length === 0 ? NO_FEATURE_IDS : next
      state.picked = null
      state.vertexEditing = false
      state.drag = null
      state.keyboardTransform = null
      state.hoveredHandle = null
      state.hoveredElement = null
      state.hoveredArrow = false
      this.context?.changed()
    } else if (next.length === 0 && state.vertexEditing) {
      state.vertexEditing = false
      this.context?.changed()
    }

    return true
  }

  /** True in edit mode, while the selected feature shows its elements; false while it shows the gizmo. */
  get editingVertices(): boolean {
    return this.state.vertexEditing
  }

  /**
   * Edit mode: shows the selected feature's elements (true) or its gizmo (false), as a second tap on it and a tap on the
   * empty map do. Stays false with `editVertices: false`. Selecting another feature goes back to the gizmo.
   */
  setEditingVertices(editing: boolean): void {
    const state = this.state
    const next = editing && this.editVertices

    if (next === state.vertexEditing) return

    state.vertexEditing = next
    state.picked = null
    state.hoveredElement = null
    state.hoveredArrow = false
    state.drag = null
    state.keyboardTransform = null
    state.pressStart = null
    this.context?.changed()
  }

  override deleteSelection(): boolean {
    const context = this.context
    const state = this.state

    if (context === null) return false

    // Edit mode deletes the picked vertices of a line or polygon, never the feature (nor a mesh's elements).
    if (state.vertexEditing) return state.editing.deletePickedVertices()

    const features = this.selectedFeatureIds()
      .map(id => context.store.get(id))
      .filter((feature): feature is DrawFeature => feature !== undefined)

    if (features.length === 0) return false

    state.selection = NO_FEATURE_IDS
    state.vertexEditing = false
    state.keyboardTransform = null
    context.releaseDoubleClickZoom()
    state.commit(features, () => context.remove(features.map(feature => feature.id)))

    return true
  }

  override click(event: DrawPointerEvent): void {
    this.state.pointer.click(event)
  }

  override doubleClick(event: DrawPointerEvent): void {
    this.state.pointer.doubleClick(event)
  }

  override pointerDown(event: DrawPointerEvent): boolean {
    return this.state.pointer.pointerDown(event)
  }

  override pointerMove(event: DrawPointerEvent): void {
    this.state.pointer.pointerMove(event)
  }

  override pointerUp(event: DrawPointerEvent): void {
    this.state.pointer.pointerUp(event)
  }

  override pointerCancel(): void {
    this.state.pointer.pointerCancel()
  }

  override hover(event: DrawPointerEvent): void {
    this.state.pointer.hover(event)
  }

  override keyDown(event: KeyboardEvent): boolean {
    return selectKeyDown(this, this.state, event)
  }

  override focusLost(): void {
    this.state.keyboard.cancelKeyboardTransform()
  }

  override secondaryPress(): boolean {
    if (this.state.keyboardTransform === null) return false

    this.state.keyboard.cancelKeyboardTransform()

    return true
  }

  /** Drops a transform or drag in progress, then edit mode (back to the gizmo), then the selection. */
  override cancel(): void {
    const state = this.state

    if (state.keyboardTransform !== null) state.keyboard.cancelKeyboardTransform()
    else if (state.drag !== null) this.pointerCancel()
    else if (state.vertexEditing && state.selection.length > 0) this.setEditingVertices(false)
    else this.setSelection([])
  }

  /** Takes back the last edit. */
  override undo(): void {
    const context = this.context
    const state = this.state
    const entry = context === null ? undefined : state.undoStack.pop()

    if (context === null || entry === undefined) return

    const existing = entry.restore.filter(feature => context.store.has(feature.id))
    const removed = entry.restore.filter(feature => !context.store.has(feature.id))

    state.picked = null
    state.hoveredElement = null
    state.hoveredArrow = false
    state.keyboardTransform = null
    state.committing = true
    try {
      if (existing.length > 0) context.update(existing)

      if (removed.length > 0) context.create(removed)
    } finally {
      state.committing = false
    }

    context.changed()
  }

  override status(): DrawModeStatus {
    // Features removed elsewhere leave the selection, and with the last one edit mode ends.
    this.selectedFeatureIds()

    return {
      ...IDLE_STATUS,
      canUndo: this.state.undoStack.length > 0,
      editingVertices: this.state.vertexEditing,
      elementMode: this.state.element,
      canExtrude: this.canExtrude,
      pickedElementCount: this.pickedElementCount,
    }
  }

  override liveFeatureIds(): readonly string[] {
    return this.state.overlay.liveFeatureIds()
  }

  override overlay(content: OverlayContent): void {
    this.state.overlay.overlay(content)
  }

  override inspect(): unknown {
    return { ...this.status(), ...inspectSelect(this.state) }
  }

  /** The keyboard transform in progress (G, R, S), or null. */
  get transforming(): TransformKind | null {
    return this.state.keyboard.transforming
  }

  /**
   * Starts moving, turning or scaling the selected feature under the pointer, as G, R and S do with the `keyboard`
   * option: it follows the mouse with no press; a click or Enter confirms, Escape or a right click cancels, X, Y and Z
   * lock it to a gizmo axis. In edit mode only a move starts, of the picked elements. Returns false when nothing can
   * start (no selected line, polygon or mesh, nothing picked in edit mode, a drag in progress). The edit-shapes skill
   * covers the rest.
   */
  startTransform(kind: TransformKind): boolean {
    return this.state.keyboard.startTransform(kind)
  }

  /** Whether `extrude()` can act: in edit mode, with faces, edges or a line's elements picked on its stored version. */
  get canExtrude(): boolean {
    return this.state.editing.canExtrude
  }

  /** How many elements are picked in edit mode (`selectAllElements` picks them all). */
  get pickedElementCount(): number {
    return this.state.editing.pickedElementCount
  }

  /**
   * Picks every element of the selected feature in edit mode, of the element mode (every vertex, edge or face, those
   * turned away from the camera too), as A does with the `keyboard` option. Returns false outside edit mode, or when
   * the feature has none of them (a line's faces).
   */
  selectAllElements(): boolean {
    return this.state.editing.selectAllElements()
  }

  /** Drops what is picked in edit mode, as Alt+A does with the `keyboard` option. Returns false when nothing was picked. */
  clearElementSelection(): boolean {
    return this.state.editing.clearElementSelection()
  }

  /**
   * Extrudes what is picked, as E does with the `keyboard` option, as Blender's extrude: faces out as one region, edges
   * up, a line to a wall, a polygon's face to a prism; what it made stays picked. Without `distanceMeters`, half the
   * arrow's length. One `update`, one undo step. Returns false when nothing can be extruded (`canExtrude`). Negative
   * distances and what each element does: the edit-shapes skill, "Extrude".
   */
  extrude(distanceMeters?: number): boolean {
    return this.state.editing.extrude(distanceMeters)
  }

  /** Where a press grabs the picked face's push and pull arrow on the screen (for tests and tutorials), or null without one. */
  pushPullHandle(): { x: number; y: number } | null {
    return this.state.editing.pushPullHandle()
  }

  /**
   * Screen positions of the selected feature's gizmo handles, where a press grabs them (for tests and tutorials): one
   * entry per drawn piece, so `scale-uniform` comes twice with the scale tool (the center ring, then the outer ring).
   * Empty without a selected line, polygon or mesh showing its gizmo.
   */
  gizmoHandles(): GizmoHandleOnScreen[] {
    return this.state.gizmoParts.gizmoHandles()
  }

  /** Whether a feature can enter edit mode: a line, polygon or mesh, with `editVertices`. */
  protected canEditVertices(feature: DrawFeature): boolean {
    return this.state.elements.canEditVertices(feature)
  }

  /** Whether edit mode shows a feature's vertices, edges and faces (rather than vertex and midpoint handles). */
  protected editsElements(feature: DrawFeature): boolean {
    return this.state.elements.editsElements(feature)
  }

  /** Whether edit mode shows a feature's vertex and midpoint handles. */
  protected showsVertexHandles(feature: DrawFeature): boolean {
    return this.state.elements.showsVertexHandles(feature)
  }

  /** Whether a selected feature shows the gizmo. */
  protected showsGizmo(feature: DrawFeature): boolean {
    return this.state.elements.showsGizmo(feature)
  }

  /** A feature version's vertices, edges and faces, or null when it has none to edit. */
  protected elementsOf(feature: DrawFeature): FeatureElements | null {
    return this.state.elements.elementsOf(feature)
  }

  /** Where a feature's elements are on the screen for the current view, and which of them face the camera. */
  protected screensOf(feature: DrawFeature, elements: FeatureElements): ElementScreens {
    return this.state.elements.screensOf(feature, elements)
  }
}
