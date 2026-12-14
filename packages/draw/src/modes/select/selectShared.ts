import type { Position } from 'geojson'

import type { VertexPath } from '../../editing.js'
import type { LocalFrame, LocalPoint } from '../../localFrame.js'
import type { IndexedMesh } from '../../mesh.js'
import type { DrawFeature, DrawPointerEvent, GroundHeight, LongitudeLatitude } from '../../types.js'

/** Which handles the gizmo shows: all of them, or one tool's. */
export type GizmoTool = 'all' | 'move' | 'rotate' | 'scale'

/** The gizmo's axes: east, north and up, or the feature's own (`featureAxes`). */
export type GizmoSpace = 'world' | 'local'

/**
 * Every gizmo tool `setGizmoTool` takes.
 *
 * @example
 * ```ts
 * import { GIZMO_TOOLS } from '@earthkit/draw'
 * const next = GIZMO_TOOLS[(GIZMO_TOOLS.indexOf('all') + 1) % GIZMO_TOOLS.length]
 * ```
 */
export const GIZMO_TOOLS: readonly GizmoTool[] = Object.freeze(['all', 'move', 'rotate', 'scale'])

/**
 * Every gizmo space `setGizmoSpace` takes.
 *
 * @example
 * ```ts
 * import { GIZMO_SPACES } from '@earthkit/draw'
 * const spaces = GIZMO_SPACES.map(space => `${space} axes`)
 * ```
 */
export const GIZMO_SPACES: readonly GizmoSpace[] = Object.freeze(['world', 'local'])

/**
 * A handle of the gizmo. x, y and z are east, north and up (in local space, the feature's own axes): `move-x` is the
 * east arrow, `move-xy` the square between east and north, `move-free` the center ring, `rotate-z` the arc around up
 * (the heading), `scale-x` the cube on the east axis, `scale-uniform` the outer ring (and the center ring with the scale
 * tool).
 */
export type GizmoHandle =
  | 'move-x'
  | 'move-y'
  | 'move-z'
  | 'move-xy'
  | 'move-yz'
  | 'move-xz'
  | 'move-free'
  | 'rotate-x'
  | 'rotate-y'
  | 'rotate-z'
  | 'scale-x'
  | 'scale-y'
  | 'scale-z'
  | 'scale-uniform'

/** The elements edit mode picks on the selected feature: its vertices, its edges or its faces. */
export type ElementMode = 'vertex' | 'edge' | 'face'

/**
 * Every element mode `setElementMode` takes.
 *
 * @example
 * ```ts
 * import { ELEMENT_MODES } from '@earthkit/draw'
 * const buttons = ELEMENT_MODES.map(mode => `Pick ${mode}s`)
 * ```
 */
export const ELEMENT_MODES: readonly ElementMode[] = Object.freeze(['vertex', 'edge', 'face'])

/**
 * An element of the selected feature in edit mode, by vertex and face indices into its `FeatureElements`: those of
 * `indexMesh(geometry)` for a mesh (kept through the edits made in the mode), those of `featureVertices(feature)` (every
 * ring, in order) for a line or polygon, whose one face is 0.
 */
export type PickedElement = { kind: 'vertex'; index: number } | { kind: 'edge'; from: number; to: number } | { kind: 'face'; index: number }

/** The elements of a feature version, as edit mode picks them. */
export interface FeatureElements {
  /** Each vertex once. */
  positions: Position[]
  /** Each vertex's altitude, or null where it lies on the terrain. */
  heights: Array<number | null>
  /** Each edge once, as two vertex indices. */
  edges: Array<[number, number]>
  /** Faces as rings of vertex indices: a mesh's, a polygon's one face, none for a line. */
  faces: number[][][]
  /** A closed mesh: faces turned away from the camera, and what only they hold, cannot be picked. */
  closed: boolean
  /** The indexed mesh, for a mesh. */
  mesh: IndexedMesh | null
  /** Where each vertex of a line or polygon is in its coordinates. */
  paths: VertexPath[] | null
  /** The edges of each face, as indices into `edges`: a closed mesh shows only those of faces turned to the camera. */
  faceEdges: number[][]
  /** The stored version a drag moved these elements from, with the same faces: its screen pixels are reused. */
  origin?: { feature: DrawFeature; elements: FeatureElements }
}

/**
 * What `extrude()` does with what is picked: a line becomes a wall; a polygon's face (picked, or every edge or vertex of
 * it) a prism; a mesh's faces extrude as one region; edges (picked, or between two picked vertices) grow a face each, up.
 */
export type Extrusion = { kind: 'wall' } | { kind: 'prism' } | { kind: 'faces'; faces: number[] } | { kind: 'edges'; edges: Array<[number, number]> }

/** A transform the keyboard starts (G, R, S) or `startTransform`. */
export type TransformKind = 'move' | 'rotate' | 'scale'

/** Where a gizmo handle is drawn: screen pixels of the point a press grabs it at. */
export interface GizmoHandleOnScreen {
  handle: GizmoHandle
  x: number
  y: number
}

/** Options of the select mode. */
export interface SelectModeOptions {
  /** A press on a selected feature, away from the gizmo's handles, drags it whole on the ground. Default: true. */
  moveFeatures?: boolean
  /**
   * Edit mode: a second tap (or a double tap) on the selected line, polygon or mesh swaps its gizmo for its elements,
   * vertices, edges or faces (`elementMode`), to pick and drag; a tap on the empty map swaps back. Default: true.
   */
  editVertices?: boolean
  /** The elements edit mode starts with (`Draw.setElementMode` changes them). Default: 'vertex'. */
  elementMode?: ElementMode
  /** The gizmo's move handles: the axis arrows, the plane squares and the center ring. Default: true. */
  move?: boolean
  /** The gizmo's rotation arcs, one around each axis. Default: true. */
  rotate?: boolean
  /** The gizmo's scale handles: a cube on each axis and the outer ring. Default: true. */
  scale?: boolean
  /** Shift snaps turns to multiples of `snapDegrees`. Off unless enabled (opt-in). Default: false. */
  snapping?: boolean
  /** The snapping step of turns, in degrees. Default: 15. */
  snapDegrees?: number
  /** The length of the gizmo's arrows on the screen, in CSS pixels, at any zoom. Default: 80. */
  gizmoSizePixels?: number
  /** The handles to start with (`Draw.setGizmoTool` changes them). Default: 'all'. */
  gizmoTool?: GizmoTool
  /** The axes to start with (`Draw.setGizmoSpace` changes them). Default: 'world'. */
  gizmoSpace?: GizmoSpace
  /** Edits `undo()` can take back. Default: 50. */
  undoLimit?: number
}

/**
 * What a press on the selection is doing. `base` is the stored version the drag started from: if the store changes it
 * meanwhile, the drag is dropped. A `transform` drag (a gizmo handle) computes the feature from each move.
 */
export type SelectDrag =
  | {
      kind: 'vertex'
      base: DrawFeature
      feature: DrawFeature
      path: VertexPath
      inserted: boolean
      /** The vertex's altitude, where it moves level under the pointer; null on the terrain. */
      heightMeters: number | null
      /** Where the vertex is now. */
      position: LongitudeLatitude
    }
  | { kind: 'feature'; base: DrawFeature; feature: DrawFeature; origin: LongitudeLatitude }
  | { kind: 'transform'; base: DrawFeature; feature: DrawFeature; handle: GizmoHandle; update: (event: DrawPointerEvent) => DrawFeature | null }
  /** In edit mode: an element moved level under the pointer, or (`element` null) a face pushed along its normal by its arrow. */
  | { kind: 'element'; base: DrawFeature; feature: DrawFeature; element: PickedElement | null; update: (event: DrawPointerEvent) => DrawFeature | null }

/** Where a gizmo stands: its center, the altitude of the center and of the feature's base, and whether the feature lies on the terrain. */
export interface GizmoPlace {
  center: LongitudeLatitude
  heightMeters: number
  baseMeters: number
  onTerrain: boolean
}

/** A pointer position, in CSS pixels. */
export type PointerPixels = DrawPointerEvent['screen']

/** A screen point, in CSS pixels. */
export type Screen = { x: number; y: number }

/**
 * The gizmo of a feature version for the current camera: its center (the feature's center, at the middle of its
 * altitudes or on the terrain), its axes and how long `gizmoSizePixels` is there in metres.
 */
export interface GizmoBasis {
  feature: DrawFeature
  center: LongitudeLatitude
  /** The gizmo center's altitude. */
  heightMeters: number
  /** The feature's lowest altitude, or the terrain under its center when it has none. */
  baseMeters: number
  /** The feature has no altitude: it lies on the terrain. */
  onTerrain: boolean
  /** The east-north-up frame at the gizmo center. */
  frame: LocalFrame
  /**
   * Unit x, y and z axes in that frame: east, north and up or the feature's own, those pointing away from the camera
   * turned around (so the gizmo may be left-handed).
   */
  axes: readonly [LocalPoint, LocalPoint, LocalPoint]
  /** Metres that `gizmoSizePixels` covers at the center. */
  sizeMeters: number
  /** The terrain under the feature's positions, sampled once per feature version (for those getting altitudes). */
  ground: GroundHeight
  centerScreen: Screen
  /** Screen pixels of `sizeMeters` along each axis, from the center. */
  axisScreen: readonly [Screen, Screen, Screen]
  /**
   * In edit mode, the gizmo of the picked elements: moves only them by an offset in metres along east, north and up of
   * `frame`. Absent for the feature's own gizmo, which moves it whole.
   */
  moveElements?: (offset: LocalPoint) => DrawFeature
  /** Axes whose arrow hides: along a picked face's normal, where its push and pull arrow stands. */
  hiddenAxes?: readonly number[]
}

/** A drawn piece of the gizmo, in metres from its center along east, north and up. */
export interface GizmoPart {
  handle: GizmoHandle
  /** `line`: a polyline; `dot`: a square; `knob`: a dot on a stem up the screen; `plane`: a filled quad; `ring`: a circle on the screen around the center. */
  kind: 'line' | 'dot' | 'knob' | 'plane' | 'ring'
  local: LocalPoint[]
  color: string
  /** Line width, dot half size or ring radius, in pixels. */
  sizePixels: number
  arrowhead?: boolean
  /** Where `gizmoHandles` says the handle is, in metres from the center (rings: on their right). */
  grab: LocalPoint
  /** The center ring with the scale tool: scales by the travel, not the distance from the center. */
  fromCenter?: boolean
  /** Screen pixels of `local`, projected once per view (null where hidden). */
  screens?: Array<Screen | null>
}

/** Screen pixels of a feature version's elements for one view (NaN where hidden), and which can be picked. */
export interface ElementScreens {
  view: number | undefined
  x: Float64Array
  y: Float64Array
  /** 1 for a vertex of a face turned to the camera (every vertex of an open mesh, a line or a polygon). */
  visible: Uint8Array
  /** 1 for a face turned to the camera (every face of an open mesh or a polygon). */
  frontFaces: Uint8Array
  /** 1 for an edge of a face turned to the camera (every edge of an open mesh, a line or a polygon). */
  visibleEdges: Uint8Array
}

/** The push and pull arrow of a picked face, for one view. */
export interface PushArrow {
  feature: DrawFeature
  face: number
  /** The frame at the face's middle, where the arrow starts. */
  frame: LocalFrame
  /** The face's outward unit normal in that frame. */
  normal: LocalPoint
  /** The arrow's length in metres (`gizmoSizePixels` on the screen). */
  lengthMeters: number
  from: Screen
  /** Screen pixels of `lengthMeters` along the normal (up the screen for a knob). */
  along: Screen
  /** The normal points at the camera (a top seen from above): a knob up the screen instead. */
  knob: boolean
}

/** A move, turn or scale started from the keyboard (G, R, S): it follows the pointer, no press needed. */
export interface KeyboardTransform {
  kind: TransformKind
  /** The axis it is locked to (X, Y, Z), or none. */
  axis: 0 | 1 | 2 | null
  base: DrawFeature
  feature: DrawFeature
  basis: GizmoBasis
  /** The pointer when it started. */
  start: Screen
  /** Pixels from the pointer to the gizmo center when it started: a free move keeps them. */
  grabOffset: Screen
  /** The view its feature was computed for (`viewVersion`), to follow the camera. */
  view: number | undefined
  /** The pointer now, and Shift. */
  pointer: Screen
  shiftKey: boolean
}

/** Smallest scale factor a drag reaches, so a feature never collapses. */
export const MINIMUM_SCALE_FACTOR = 0.01

/** Colours of the x (east), y (north) and z (up) axes, of the rings and of the handle under the pointer. */
export const AXIS_COLORS = ['#ef4444', '#22c55e', '#3b82f6'] as const

/** The colour of the handle under the pointer. */
export const ACTIVE_COLOR = '#facc15'

/** Proportions of the gizmo, in arrow lengths: arrows start out of the center ring and end at 1. */
export const ARROW_START = 0.15

/** How far from the center, in arrow lengths, the scale cubes stand. */
export const CUBE_DISTANCE = 1.16

/** The width of the gizmo's arrows, in pixels. */
export const ARROW_WIDTH_PIXELS = 3

/** The length of an arrowhead, in pixels. */
export const ARROWHEAD_PIXELS = 14

/** An axis shorter than this share of the arrow length on the screen points at the camera: its arrow and cube hide. */
export const MINIMUM_AXIS_SHARE = 0.2

/** How far a tap reaches on the ground, in degrees, and whether the view around it is tilted. */
export interface GroundReach {
  longitudeDegrees: number
  latitudeDegrees: number
  tilted: boolean
}
