import type { FeatureCollection } from 'geojson'
import type { GeoJsonSource } from '@earthkit/globe/vector'

import type { DrawMode, DrawModeStatus } from './modes/DrawMode.js'
import type { ElementMode, GizmoSpace, GizmoTool } from './modes/SelectMode.js'
import type { DrawFeature, DrawGeometry, DrawStyleInput } from './types.js'

/** Features to load: a collection or an array, with ids that may be numbers or missing (a new one is made). */
export type DrawFeatureInput = FeatureCollection<DrawGeometry> | ReadonlyArray<Omit<DrawFeature, 'id'> & { id?: string | number | null }>

/**
 * The options of a `Draw`, all optional.
 *
 * @example
 * ```ts
 * import { Draw } from '@earthkit/draw'
 * const draw = new Draw({ mode: 'static', keyboard: true, style: { lineColor: '#38bdf8' } })
 * ```
 */
export interface DrawOptions {
  /**
   * The plugin's name, unique on an earth; also the prefix of its draped layer id. Change it to install two `Draw`s.
   * Default: 'draw'.
   */
  name?: string
  /** The modes `setMode` can switch to. Default: static, select, point, linestring, polygon, circle, rectangle and sphere. */
  modes?: DrawMode[]
  /** The mode to start in. Default: 'static'. */
  mode?: string
  /** How features look. Default: blue fills, lines and points, white vertex handles. */
  style?: DrawStyleInput
  /** Features to start with. */
  features?: DrawFeatureInput
  /**
   * Keys act on the mode while the map has focus: Escape, Enter, Backspace and Delete, and in the select mode G, R and
   * S (move, rotate, scale under the pointer), then X, Y and Z (lock to an axis); a right click cancels such a move.
   * Tab enters and leaves edit mode, where 1, 2 and 3 pick vertices, edges or faces, A picks them all (Alt+A none), G
   * moves what is picked (then X, Y or Z for one axis) and E extrudes the picked face. Shift+tap adds to what is picked.
   * Default: false (opt-in).
   */
  keyboard?: boolean
  /** Makes the id of each new feature. Default: a random UUID. */
  createId?: () => string
  /**
   * A GeoJSON source to edit in place instead of holding features of its own: see `setSource`. Default: none.
   */
  source?: GeoJsonSource
}

/** What `getState()` returns: a new object on each change, so it can be compared by identity. */
export interface DrawState extends DrawModeStatus {
  /** The active mode's name. */
  mode: string
  /** Every mode `setMode` takes. */
  modes: readonly string[]
  /** Every finished feature, as GeoJSON. */
  features: FeatureCollection<DrawGeometry>
  /** Ids of the selected features (in the select mode). The same array until the selection changes. */
  selectedIds: readonly string[]
  /**
   * The select mode is in edit mode: the selected feature shows its vertices, edges or faces (`elementMode`) to pick and
   * drag; false while it shows the gizmo (or in other modes).
   */
  editingVertices: boolean
  /** The elements edit mode picks: `'vertex'` (the default), `'edge'` or `'face'`. See `setElementMode`. */
  elementMode: ElementMode
  /** `extrude()` would act: in edit mode, faces, edges or a line's elements are picked. */
  canExtrude: boolean
  /** Elements picked in edit mode (Shift+tap adds one, `selectAllElements` picks them all); 0 outside it. */
  pickedElementCount: number
  /** The gizmo's handles: `'all'` (the default), or only those of `'move'`, `'rotate'` or `'scale'`. See `setGizmoTool`. */
  gizmoTool: GizmoTool
  /** The gizmo's axes: east, north and up (`'world'`, the default), or the feature's own (`'local'`). See `setGizmoSpace`. */
  gizmoSpace: GizmoSpace
}

/** Events a `Draw` fires (`draw.addEventListener('create', listener)`). */
export interface DrawEventMap {
  /** Features were finished by a mode or added with `addFeatures`. */
  create: { features: DrawFeature[] }
  /** Features changed (edited, moved, replaced with `addFeatures`). */
  update: { features: DrawFeature[] }
  /** Features were removed. */
  delete: { features: DrawFeature[] }
  /** The mode changed. */
  modechange: { mode: string; previousMode: string }
  /** Anything in the features changed: the new collection. Fires after `create`, `update` and `delete`. */
  change: { features: FeatureCollection<DrawGeometry> }
}

/** Called with the new state on each change. */
export type DrawStateListener = (state: DrawState) => void
