import type { DrapedLayerHandle, PluginFrame } from '@earthkit/globe/plugin'
import type { GeographicBounds } from '@earthkit/globe'
import { Matrix4 } from 'three'

import type { DrawSourceEditing } from './drawSource.js'
import type { FeatureStore } from './FeatureStore.js'
import { geometryBounds, padBounds, unionBounds } from './geometry/positions.js'
import type { DrawMode } from './modes/DrawMode.js'
import { DrapedFeatures } from './render/DrapedFeatures.js'
import type { LiveOverlay, OverlayContent } from './render/LiveOverlay.js'
import { isSolidFeature, type SolidFeatures } from './render/SolidFeatures.js'
import type { DrawFeature, DrawStyle, DrawStyleState } from './types.js'

/** Bounds padding around changed features, so points and line widths near region edges redraw too. */
export const INVALIDATE_PADDING_FRACTION = 0.1
/** The same, in degrees. */
export const INVALIDATE_PADDING_DEGREES = 0.5

/** A feature with the style it is drawn in. */
interface StyledFeature {
  feature: DrawFeature
  style: DrawStyle
}

/**
 * What `Draw` draws with: the draped layer for flat features, solids for 3D ones, and the live overlay for what is being
 * drawn or dragged.
 *
 * @internal
 */
export class DrawRendering {
  overlay: LiveOverlay | null = null
  readonly draped = new DrapedFeatures()
  drapedLayer: DrapedLayerHandle | null = null
  /** 3D features (meshes, polygons and lines at an altitude), drawn as solids in the scene rather than draped. */
  solids: SolidFeatures | null = null
  /** Bounds of each draped feature, to redraw where a changed feature was. */
  drapedBounds = new Map<string, GeographicBounds>()
  /** Live ids the draped layer leaves out, from the last refresh. */
  liveIds = new Set<string>()
  overlayDirty = true
  readonly lastCameraMatrix = new Matrix4()
  readonly lastProjectionMatrix = new Matrix4()
  lastMorph = -1
  /** Changes whenever the overlay's camera does (`DrawModeContext.viewVersion`). */
  viewVersionNumber = 0

  constructor(
    protected readonly store: FeatureStore,
    protected readonly sourceEditing: DrawSourceEditing,
    /** The `Draw`'s active mode, and its style of a feature. */
    protected readonly modeOf: () => DrawMode,
    protected readonly styleOf: (feature: DrawFeature, state: DrawStyleState) => DrawStyle,
  ) {}

  /** The ids that entered or left the live overlay, plus `changed`: the features to redraw where they are. */
  touchedByLive(live: ReadonlySet<string>, changed: Set<string> | null): Set<string> {
    const touched = new Set(changed ?? [])

    // Features entering or leaving the live overlay redraw where they are.
    for (const id of live) if (!this.liveIds.has(id)) touched.add(id)

    for (const id of this.liveIds) if (!live.has(id)) touched.add(id)

    return touched
  }

  /** With a source edited in place, its layers draw the features; the ones edited live are hidden from its tiles. */
  refreshSourceLayers(live: ReadonlySet<string>, all: boolean): void {
    this.sourceEditing.source?.setHiddenFeatureIds([...live].filter(id => this.store.has(id)).map(id => this.sourceEditing.sourceKey(id)))
    if (this.drapedBounds.size > 0 || all) {
      this.solids?.setFeatures([])
      this.draped.setFeatures([])
      this.drapedBounds = new Map()
      this.drapedLayer?.invalidate()
    }
  }

  /** The stored features not drawn live, split into those that drape on the terrain and the 3D ones (with their bounds). */
  partitionFeatures(live: ReadonlySet<string>): { entries: StyledFeature[]; solidEntries: StyledFeature[]; bounds: Map<string, GeographicBounds> } {
    const entries: StyledFeature[] = []
    const solidEntries: StyledFeature[] = []
    const bounds = new Map<string, GeographicBounds>()

    for (const feature of this.store.values()) {
      if (live.has(feature.id)) continue

      const style = this.styleOf(feature, { selected: false, drawing: false })

      // 3D features stand in the scene; the rest drape on the terrain.
      if (isSolidFeature(feature)) {
        solidEntries.push({ feature, style })
        continue
      }

      entries.push({ feature, style })
      bounds.set(feature.id, geometryBounds(feature.geometry))
    }

    return { entries, solidEntries, bounds }
  }

  /**
   * Hands the draped layer the features not drawn live, and redraws the regions where `changed` features were and are
   * (every region with `all`).
   */
  refreshDraped(changed: Set<string> | null, all: boolean): void {
    const live = new Set(this.modeOf().liveFeatureIds())
    const touched = this.touchedByLive(live, changed)

    this.liveIds = live

    if (this.sourceEditing.source !== null) {
      this.refreshSourceLayers(live, all)

      return
    }

    const { entries, solidEntries, bounds } = this.partitionFeatures(live)

    this.solids?.setFeatures(solidEntries)
    let dirty: GeographicBounds | null = null

    for (const id of touched) dirty = unionBounds(unionBounds(dirty, this.drapedBounds.get(id) ?? null), bounds.get(id) ?? null)

    this.drapedBounds = bounds
    this.draped.setFeatures(entries)
    if (all) this.drapedLayer?.invalidate()
    else if (dirty !== null) this.drapedLayer?.invalidate(padBounds(dirty, INVALIDATE_PADDING_FRACTION, INVALIDATE_PADDING_DEGREES))
  }

  /** Redraws the overlay when the camera, the morph or the content changed. */
  updateOverlay({ camera, morph }: PluginFrame): boolean {
    this.draped.startFrame()
    const overlay = this.overlay

    if (overlay === null) return false

    camera.updateMatrixWorld()
    const moved = !this.lastCameraMatrix.equals(camera.matrixWorld) || !this.lastProjectionMatrix.equals(camera.projectionMatrix) || morph !== this.lastMorph

    if (!moved && !this.overlayDirty) return false

    this.lastCameraMatrix.copy(camera.matrixWorld)
    this.lastProjectionMatrix.copy(camera.projectionMatrix)
    this.lastMorph = morph
    this.viewVersionNumber++
    this.overlayDirty = false
    const content: OverlayContent = { features: [], lines: [], handles: [], polygons: [] }

    // The mode measures the screen with this frame's camera (the gizmo's size in metres).
    overlay.prepare(camera)
    // The mode samples terrain too (a shape's base on the ground): with this frame's budget, and drawn again until
    // every height it asked for is known.
    overlay.heights.startFrame()
    this.modeOf().overlay(content)
    const modePending = overlay.heights.pending
    // Solids the mode draws live (dragged, transformed) stay 3D: previews in the scene rather than flat in the overlay.
    const previews = content.features.filter(entry => isSolidFeature(entry.feature))

    if (previews.length > 0) content.features = content.features.filter(entry => !isSolidFeature(entry.feature))

    this.solids?.setPreviews(previews)
    const pending = overlay.draw(camera, content) || modePending

    if (pending) this.overlayDirty = true

    return pending
  }
}
