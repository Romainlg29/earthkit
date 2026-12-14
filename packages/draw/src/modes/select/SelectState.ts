import type { Position } from 'geojson'

import type { FeatureMidpoint, FeatureVertex, HitTestInput } from '../../editing.js'
import type { LocalPoint } from '../../localFrame.js'
import type { DrawFeature, DrawPointerEvent, GroundHeight, LongitudeLatitude } from '../../types.js'
import { type DrawModeContext, NO_FEATURE_IDS } from '../DrawMode.js'
import { SelectArrows } from './SelectArrows.js'
import { SelectElementEditing } from './SelectElementEditing.js'
import { SelectElementModel } from './SelectElementModel.js'
import { SelectGizmoBasis } from './SelectGizmoBasis.js'
import { SelectGizmoDrag } from './SelectGizmoDrag.js'
import { SelectGizmoParts } from './SelectGizmoParts.js'
import { SelectHitTesting } from './SelectHitTesting.js'
import { SelectKeyboardTransform } from './SelectKeyboardTransform.js'
import { SelectOverlay } from './SelectOverlay.js'
import { SelectPointer } from './SelectPointer.js'
import {
  type SelectDrag,
  type ElementMode,
  type ElementScreens,
  type Extrusion,
  type FeatureElements,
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

/** One edit, as what restores it: the features as they were; undo updates those still stored and creates those that are gone (a delete). */
interface UndoEntry {
  restore: DrawFeature[]
}

/** What the collaborators call on the mode: its operations and the hooks a subclass of `SelectMode` overrides. */
export interface SelectModeCallbacks {
  selectedFeatureIds(): readonly string[]
  setSelection(ids: readonly string[]): boolean
  setEditingVertices(editing: boolean): void
  setElementMode(mode: ElementMode): void
  canEditVertices(feature: DrawFeature): boolean
  editsElements(feature: DrawFeature): boolean
  showsVertexHandles(feature: DrawFeature): boolean
  showsGizmo(feature: DrawFeature): boolean
  rememberGround(ground: DrawPointerEvent['geographic']): LongitudeLatitude | null
  elementsOf(feature: DrawFeature): FeatureElements | null
  screensOf(feature: DrawFeature, elements: FeatureElements): ElementScreens
  click(event: DrawPointerEvent): void
  pointerCancel(): void
  liveFeatureIds(): readonly string[]
  canExtrude(): boolean
}

/**
 * The select mode's state (its options, what is selected, picked, dragged and hovered, the undo stack and the caches)
 * and the collaborators that act on it. `SelectMode` holds one.
 *
 * @internal
 */
export class SelectState {
  readonly mode: SelectModeCallbacks
  /** Set on `enter`, cleared on `exit`: the collaborators read it here, as the mode's own `context` is protected. */
  context: DrawModeContext | null = null
  readonly hitTesting = new SelectHitTesting(this)
  readonly elements = new SelectElementModel(this)
  readonly gizmo = new SelectGizmoBasis(this)
  readonly gizmoParts = new SelectGizmoParts(this)
  readonly gizmoDrag = new SelectGizmoDrag(this)
  readonly editing = new SelectElementEditing(this)
  readonly arrows = new SelectArrows(this)
  readonly keyboard = new SelectKeyboardTransform(this)
  readonly overlay = new SelectOverlay(this)
  readonly pointer = new SelectPointer(this)

  readonly moveFeatures: boolean
  readonly editVertices: boolean
  readonly move: boolean
  readonly rotate: boolean
  readonly scale: boolean
  readonly snapping: boolean
  readonly snapDegrees: number
  readonly gizmoSizePixels: number
  tool: GizmoTool
  space: GizmoSpace
  readonly undoLimit: number
  /** Edit mode: the selected feature shows its elements rather than the gizmo. */
  vertexEditing = false
  /** The elements edit mode picks. */
  element: ElementMode
  /**
   * The picked elements of the selected feature in edit mode, on the stored version they were picked on, of the
   * current element mode, the last picked last (a line's or polygon's vertices: by their index in `featureVertices`).
   */
  picked: { feature: DrawFeature; elements: readonly PickedElement[] } | null = null
  /** The element under the mouse in edit mode, drawn highlighted, and whether it is over the push and pull arrow. */
  hoveredElement: PickedElement | null = null
  hoveredArrow = false
  /** The last tap, to tell a double tap. */
  lastTap: { x: number; y: number; time: number } | null = null
  /** The elements of feature versions (null: none to edit), and their screen pixels for the last view. */
  readonly elementsCache = new WeakMap<DrawFeature, FeatureElements | null>()
  readonly elementScreens = new WeakMap<DrawFeature, ElementScreens>()
  /** The push and pull arrow of each feature version, for a view and a face. */
  readonly arrowCache = new WeakMap<DrawFeature, { view: number; face: number; arrow: PushArrow | null }>()
  /** The triangles of the faces of feature versions, to fill a picked face. */
  readonly faceTriangles = new WeakMap<DrawFeature, Map<number, Array<[number, number, number]>>>()
  /** Local axes of feature versions (features are replaced, never changed, so a version's axes stay right). */
  readonly localAxes = new WeakMap<DrawFeature, [LocalPoint, LocalPoint, LocalPoint]>()
  selection: readonly string[] = NO_FEATURE_IDS
  /** Stops listening to the store. */
  unsubscribeStore: (() => void) | null = null
  /** True while the mode changes the store itself. */
  committing = false
  drag: SelectDrag | null = null
  /** Where the press started, in pixels, and whether it moved past the threshold. */
  pressStart: { x: number; y: number } | null = null
  dragging = false
  readonly undoStack: UndoEntry[] = []
  /** The gizmo handle under the mouse, drawn highlighted. */
  hoveredHandle: GizmoHandle | null = null
  /** Where the mouse last was over the map, for keyboard transforms. */
  lastPointer: Screen | null = null
  keyboardTransform: KeyboardTransform | null = null
  /** The ground's height under the last pointer event: where the terrain is not known yet, gizmos stand at it. */
  groundFallbackMeters = 0
  /** Centers, altitudes and terrain samplers of feature versions. */
  readonly featureGeometry = new WeakMap<
    DrawFeature,
    { center: LongitudeLatitude; range: { minimumMeters: number; maximumMeters: number } | null; ground: GroundHeight | null }
  >()

  /** The last gizmo of each feature version, valid while the view (`viewVersion`), the space and its height stay. */
  readonly gizmoCache = new WeakMap<DrawFeature, { view: number; space: GizmoSpace; heightMeters: number; basis: GizmoBasis }>()
  /** The last gizmo of the picked elements of each feature version, valid while the view, the space and what is picked stay. */
  readonly elementGizmoCache = new WeakMap<
    DrawFeature,
    { view: number; space: GizmoSpace; picked: readonly PickedElement[]; heightMeters: number; basis: GizmoBasis }
  >()

  /** What `extrude()` would do with each pick, on the feature version it was computed for. */
  readonly extrusionCache = new WeakMap<readonly PickedElement[], { feature: DrawFeature; extrusion: Extrusion | null }>()
  /** Outlines of mesh versions: their vertices and sharp edges, computed once. */
  readonly outlines = new WeakMap<DrawFeature, { vertices: Position[]; edges: Array<[number, number]> }>()
  /** The pieces of each gizmo, for a tool. */
  readonly partsCache = new WeakMap<GizmoBasis, { tool: GizmoTool; parts: GizmoPart[] }>()
  /** Each feature version's vertices and edges' middles (features are replaced, never changed in place): read, never changed. */
  readonly vertexHandlesCache = new WeakMap<DrawFeature, { vertices: readonly FeatureVertex[]; midpoints: readonly FeatureMidpoint[] }>()
  /** The last pointer event's hit test input, for the view (`viewVersion`) it was made in: a hover tests it up to three times. */
  hitInputCache: { event: DrawPointerEvent; view: number; input: HitTestInput } | null = null

  constructor(
    {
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
    }: SelectModeOptions,
    mode: SelectModeCallbacks,
  ) {
    this.mode = mode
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

  /** Remembers where the pointer is, and the ground's height under it. */
  notePointer(event: DrawPointerEvent): void {
    this.lastPointer = { x: event.screen.xPixels, y: event.screen.yPixels }
    if (event.geographic !== null && Number.isFinite(event.geographic[2])) this.groundFallbackMeters = event.geographic[2]
  }

  /** Records what restores an edit, then makes it. */
  commit(restore: DrawFeature[], edit: () => void): void {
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
}
