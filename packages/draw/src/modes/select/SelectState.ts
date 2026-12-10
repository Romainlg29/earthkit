import type { Position } from 'geojson'

import type { FeatureMidpoint, FeatureVertex, HitTestInput } from '../../editing.js'
import type { LocalPoint } from '../../localFrame.js'
import type { DrawFeature, DrawPointerEvent, GroundHeight, LongitudeLatitude } from '../../types.js'
import { DrawMode, NO_FEATURE_IDS } from '../DrawMode.js'
import {
  type SelectDrag,
  ELEMENT_MODES,
  type ElementMode,
  type ElementScreens,
  type Extrusion,
  type FeatureElements,
  GIZMO_SPACES,
  GIZMO_TOOLS,
  type GizmoBasis,
  type GizmoHandle,
  type GizmoPart,
  type GizmoSpace,
  type GizmoTool,
  type KeyboardTransform,
  type PickedElement,
  type PushArrow,
  type Screen,
  type SelectModeOptions,
} from './selectShared.js'

/** One edit, as what restores it: features to put back, and ids to remove (features the edit created). */
interface UndoEntry {
  restore: DrawFeature[]
}

/**
 * The state of the select mode: its options, what is selected, picked, dragged and hovered, and the undo stack.
 *
 * @internal
 */
export abstract class SelectState extends DrawMode {
  readonly name: string = 'select'
  readonly moveFeatures: boolean
  readonly editVertices: boolean
  readonly move: boolean
  readonly rotate: boolean
  readonly scale: boolean
  readonly snapping: boolean
  readonly snapDegrees: number
  readonly gizmoSizePixels: number
  protected tool: GizmoTool
  protected space: GizmoSpace
  protected readonly undoLimit: number
  /** Edit mode: the selected feature shows its elements rather than the gizmo. */
  protected vertexEditing = false
  /** The elements edit mode picks. */
  protected element: ElementMode
  /**
   * The picked elements of the selected feature in edit mode, on the stored version they were picked on, of the
   * current element mode, the last picked last (a line's or polygon's vertices: by their index in `featureVertices`).
   */
  protected picked: { feature: DrawFeature; elements: readonly PickedElement[] } | null = null
  /** The element under the mouse in edit mode, drawn highlighted, and whether it is over the push and pull arrow. */
  protected hoveredElement: PickedElement | null = null
  protected hoveredArrow = false
  /** The last tap, to tell a double tap. */
  protected lastTap: { x: number; y: number; time: number } | null = null
  /** The elements of feature versions (null: none to edit), and their screen pixels for the last view. */
  protected readonly elementsCache = new WeakMap<DrawFeature, FeatureElements | null>()
  protected readonly elementScreens = new WeakMap<DrawFeature, ElementScreens>()
  /** The push and pull arrow of each feature version, for a view and a face. */
  protected readonly arrowCache = new WeakMap<DrawFeature, { view: number; face: number; arrow: PushArrow | null }>()
  /** The triangles of the faces of feature versions, to fill a picked face. */
  protected readonly faceTriangles = new WeakMap<DrawFeature, Map<number, Array<[number, number, number]>>>()
  /** Local axes of feature versions (features are replaced, never changed, so a version's axes stay right). */
  protected readonly localAxes = new WeakMap<DrawFeature, [LocalPoint, LocalPoint, LocalPoint]>()
  protected selection: readonly string[] = NO_FEATURE_IDS
  /** Stops listening to the store. */
  protected unsubscribeStore: (() => void) | null = null
  /** True while the mode changes the store itself. */
  protected committing = false
  protected drag: SelectDrag | null = null
  /** Where the press started, in pixels, and whether it moved past the threshold. */
  protected pressStart: { x: number; y: number } | null = null
  protected dragging = false
  protected readonly undoStack: UndoEntry[] = []
  /** The gizmo handle under the mouse, drawn highlighted. */
  protected hoveredHandle: GizmoHandle | null = null
  /** Where the mouse last was over the map, for keyboard transforms. */
  protected lastPointer: Screen | null = null
  protected keyboardTransform: KeyboardTransform | null = null
  /** The ground's height under the last pointer event: where the terrain is not known yet, gizmos stand at it. */
  protected groundFallbackMeters = 0
  /** Centers, altitudes and terrain samplers of feature versions. */
  protected readonly featureGeometry = new WeakMap<
    DrawFeature,
    { center: LongitudeLatitude; range: { minimumMeters: number; maximumMeters: number } | null; ground: GroundHeight | null }
  >()

  /** The last gizmo of each feature version, valid while the view (`viewVersion`), the space and its height stay. */
  protected readonly gizmoCache = new WeakMap<DrawFeature, { view: number; space: GizmoSpace; heightMeters: number; basis: GizmoBasis }>()
  /** The last gizmo of the picked elements of each feature version, valid while the view, the space and what is picked stay. */
  protected readonly elementGizmoCache = new WeakMap<
    DrawFeature,
    { view: number; space: GizmoSpace; picked: readonly PickedElement[]; heightMeters: number; basis: GizmoBasis }
  >()

  /** What `extrude()` would do with each pick, on the feature version it was computed for. */
  protected readonly extrusionCache = new WeakMap<readonly PickedElement[], { feature: DrawFeature; extrusion: Extrusion | null }>()
  /** The pieces of each gizmo, for a tool. */
  protected readonly partsCache = new WeakMap<GizmoBasis, { tool: GizmoTool; parts: GizmoPart[] }>()
  /** Each feature version's vertices and edges' middles (features are replaced, never changed in place): read, never changed. */
  protected readonly vertexHandlesCache = new WeakMap<DrawFeature, { vertices: readonly FeatureVertex[]; midpoints: readonly FeatureMidpoint[] }>()
  /** The last pointer event's hit test input, for the view (`viewVersion`) it was made in: a hover tests it up to three times. */
  protected hitInputCache: { event: DrawPointerEvent; view: number; input: HitTestInput } | null = null

  constructor({
    moveFeatures = true,
    editVertices = true,
    elementMode = 'vertex',
    move = true,
    rotate = true,
    scale = true,
    snapping = false,
    snapDegrees = 15,
    gizmoSizePixels = 80,
    gizmoTool = 'all',
    gizmoSpace = 'world',
    undoLimit = 50,
  }: SelectModeOptions = {}) {
    super()
    this.moveFeatures = moveFeatures
    this.editVertices = editVertices
    this.element = elementMode
    this.move = move
    this.rotate = rotate
    this.scale = scale
    this.snapping = snapping
    this.snapDegrees = snapDegrees
    this.gizmoSizePixels = gizmoSizePixels
    this.tool = gizmoTool
    this.space = gizmoSpace
    this.undoLimit = undoLimit
  }

  /** Which handles the gizmo shows. */
  get gizmoTool(): GizmoTool {
    return this.tool
  }

  /** The gizmo's axes. */
  get gizmoSpace(): GizmoSpace {
    return this.space
  }

  /** Shows all the gizmo's handles (`'all'`) or only one tool's. `Draw.setGizmoTool` calls it. */
  setGizmoTool(tool: GizmoTool): void {
    if (!GIZMO_TOOLS.includes(tool)) throw new Error(`SelectMode.setGizmoTool: "${String(tool)}" is no gizmo tool; pick one of ${GIZMO_TOOLS.join(', ')}.`)

    if (tool === this.tool) return

    this.tool = tool
    this.hoveredHandle = null
    this.context?.changed()
  }

  /** Puts the gizmo's axes along east, north and up (`'world'`) or the feature's own (`'local'`). `Draw.setGizmoSpace` calls it. */
  setGizmoSpace(space: GizmoSpace): void {
    if (!GIZMO_SPACES.includes(space)) throw new Error(`SelectMode.setGizmoSpace: "${String(space)}" is no gizmo space; pick 'world' or 'local'.`)

    if (space === this.space) return

    this.space = space
    this.context?.changed()
  }

  /** The elements edit mode picks. */
  get elementMode(): ElementMode {
    return this.element
  }

  /** Picks vertices, edges or faces in edit mode (what was picked is dropped). `Draw.setElementMode` calls it. */
  setElementMode(mode: ElementMode): void {
    if (!ELEMENT_MODES.includes(mode)) throw new Error(`SelectMode.setElementMode: "${String(mode)}" is no element mode; pick 'vertex', 'edge' or 'face'.`)

    if (mode === this.element) return

    this.element = mode
    this.picked = null
    this.hoveredElement = null
    this.hoveredArrow = false
    // A drag in progress picked its element in the old mode: dropped, its release does nothing.
    this.drag = null
    this.pressStart = null
    this.context?.changed()
  }

  /** True in edit mode, while the selected feature shows its elements; false while it shows the gizmo. */
  get editingVertices(): boolean {
    return this.vertexEditing
  }

  /**
   * Edit mode: shows the selected feature's elements (true) or its gizmo (false), as a second tap on it and a tap on the
   * empty map do. Stays false with `editVertices: false`. Selecting another feature goes back to the gizmo.
   */
  setEditingVertices(editing: boolean): void {
    const next = editing && this.editVertices

    if (next === this.vertexEditing) return

    this.vertexEditing = next
    this.picked = null
    this.hoveredElement = null
    this.hoveredArrow = false
    this.drag = null
    this.keyboardTransform = null
    this.pressStart = null
    this.context?.changed()
  }

  /** Remembers where the pointer is, and the ground's height under it. */
  protected notePointer(event: DrawPointerEvent): void {
    this.lastPointer = { x: event.screen.xPixels, y: event.screen.yPixels }
    if (event.geographic !== null && Number.isFinite(event.geographic[2])) this.groundFallbackMeters = event.geographic[2]
  }

  /** Outlines of mesh versions: their vertices and sharp edges, computed once. */
  protected readonly outlines = new WeakMap<DrawFeature, { vertices: Position[]; edges: Array<[number, number]> }>()

  /** Records what restores an edit, then makes it. */
  protected commit(restore: DrawFeature[], edit: () => void): void {
    this.committing = true
    try {
      edit()
    } finally {
      this.committing = false
    }

    this.undoStack.push({ restore })
    if (this.undoStack.length > this.undoLimit) this.undoStack.shift()

    this.context?.changed()
  }
  // Members of the layers above, used by those below.
  protected abstract elementMoveUpdate(
    feature: DrawFeature,
    moved: readonly PickedElement[],
    press: DrawPointerEvent,
  ): ((event: DrawPointerEvent) => DrawFeature | null) | null
  protected abstract arrowOf(feature: DrawFeature): PushArrow | null
  protected abstract showsVertexHandles(feature: DrawFeature): boolean
}
