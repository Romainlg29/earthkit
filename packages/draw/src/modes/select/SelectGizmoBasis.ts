import { offsetVertices } from '../../editing.js'
import { LocalFrame, type LocalPoint } from '../../localFrame.js'
import { moveMeshVertices } from '../../meshEditing.js'
import { WORLD_AXES } from '../../transform.js'
import type { DrawFeature } from '../../types.js'
import { SelectElementModel } from './SelectElementModel.js'
import { dot, pickedPlace } from './selectHelpers.js'
import { type FeatureElements, type GizmoBasis, type GizmoPlace, type GizmoTool, MINIMUM_AXIS_SHARE, type PickedElement, type Screen } from './selectShared.js'

/** A gizmo axis this near a picked face's normal (the cosine of the angle between them) leaves it to the push and pull arrow. */
const PARALLEL_AXIS_COSINE = 0.9

/**
 * Where the select mode's gizmo stands: its center, axes and size for the current camera.
 *
 * @internal
 */
export abstract class SelectGizmoBasis extends SelectElementModel {
  /** The length in metres that the gizmo's size in pixels spans at `frame`, whose origin is at screen point `from` (null when the frame is hidden or edge on). */
  protected gizmoSizeMeters(frame: LocalFrame, from: Screen): number | null {
    let squares = 0

    for (const axis of WORLD_AXES) {
      const offset = this.screenOffset(frame, axis, from)

      if (offset === null) return null

      squares += offset.x * offset.x + offset.y * offset.y
    }

    const pixelsPerMetre = Math.sqrt(squares / 2)

    if (!(pixelsPerMetre > 0) || !Number.isFinite(pixelsPerMetre)) return null

    return this.gizmoSizePixels / pixelsPerMetre
  }

  /** Screen pixels of a point of a frame, or null when hidden. */
  protected gizmoScreenOf(frame: LocalFrame, local: LocalPoint): Screen | null {
    const [longitude, latitude, height] = frame.toGeographic(local[0], local[1], local[2])

    return this.context!.projectAtHeight([longitude, latitude], height)
  }

  /**
   * The gizmo of a feature for the current camera, or null when its center is hidden. Its size in metres comes from the
   * screen: the pixels one metre spans at the center along east, north and up (their squares add up to twice the
   * squared scale, whatever the view), so the gizmo keeps its size on the screen at any zoom. A feature on the terrain
   * has it at the terrain's height under its center (`groundFallbackMeters` where not known yet). Kept per feature version
   * while the view (`viewVersion`) stays.
   */
  protected gizmoBasis(feature: DrawFeature): GizmoBasis | null {
    const context = this.context

    if (context === null) return null

    const { center, range } = this.geometryOf(feature)
    const groundMeters = range === null ? context.heights.heightAt(center[0], center[1], this.groundFallbackMeters) : 0
    const heightMeters = range === null ? groundMeters : (range.minimumMeters + range.maximumMeters) / 2
    const view = context.viewVersion?.()
    const cached = this.gizmoCache.get(feature)

    if (view !== undefined && cached?.view === view && cached.space === this.space && cached.heightMeters === heightMeters) return cached.basis

    const basis = this.basisAt(feature, { center, heightMeters, baseMeters: range?.minimumMeters ?? groundMeters, onTerrain: range === null })

    if (basis !== null && view !== undefined) this.gizmoCache.set(feature, { view, space: this.space, heightMeters, basis })

    return basis
  }

  /**
   * The gizmo of the picked elements of the selected feature in edit mode, for the current camera: move handles only,
   * at the middle of their vertices, moving only them. Null outside edit mode, with nothing picked, or with `move: false`.
   */
  protected elementGizmoBasis(feature: DrawFeature): GizmoBasis | null {
    const context = this.context
    const picked = this.picked
    const elements = this.pickedElementsOf(feature)

    if (context === null || picked === null || elements === null) return null

    const indices = this.pickedVertices(elements, picked.elements)

    if (indices.length === 0) return null

    const place = pickedPlace(feature, elements, indices)
    // On the terrain, the height under it as known now: the gizmo follows it as finer tiles load.
    const heightMeters = place.onTerrain ? context.heights.heightAt(place.center[0], place.center[1], this.groundFallbackMeters) : place.heightMeters
    const view = context.viewVersion?.()
    const cached = this.cachedElementBasis(feature, view, picked.elements, heightMeters)

    if (cached !== null) return cached

    const basis = this.basisAt(feature, { center: place.center, heightMeters, baseMeters: heightMeters, onTerrain: place.onTerrain })

    if (basis === null) return null

    basis.moveElements = this.moveElementsOf(feature, elements, indices, basis)
    // One picked face: its push and pull arrow stands for the axis along its normal.
    const arrow = this.arrowOf(feature)

    if (arrow !== null) basis.hiddenAxes = [0, 1, 2].filter(index => Math.abs(dot(basis.axes[index]!, arrow.normal)) > PARALLEL_AXIS_COSINE)

    if (view !== undefined) this.elementGizmoCache.set(feature, { view, space: this.space, picked: picked.elements, heightMeters, basis })

    return basis
  }

  /** The picked elements' gizmo as last built, while the view, the space, what is picked and its height stay. */
  protected cachedElementBasis(feature: DrawFeature, view: number | undefined, picked: readonly PickedElement[], heightMeters: number): GizmoBasis | null {
    const cached = this.elementGizmoCache.get(feature)

    if (view === undefined || cached?.view !== view || cached.space !== this.space) return null

    return cached.picked === picked && cached.heightMeters === heightMeters ? cached.basis : null
  }

  /** The elements of the feature in edit mode, when the picked ones can be moved by a gizmo (`move`) and are of this feature. */
  protected pickedElementsOf(feature: DrawFeature): FeatureElements | null {
    const picked = this.picked

    if (!this.move || picked === null || picked.feature.id !== feature.id || !this.editsElements(feature)) return null

    return this.elementsOf(feature)
  }

  /** How the picked vertices move by an offset in metres east, north and up of the gizmo's frame. */
  protected moveElementsOf(
    feature: DrawFeature,
    elements: FeatureElements,
    indices: readonly number[],
    basis: GizmoBasis,
  ): (offset: LocalPoint) => DrawFeature {
    const { frame } = basis
    const mesh = elements.mesh
    const paths = elements.paths

    if (mesh !== null) return offset => this.withMesh(feature, moveMeshVertices(mesh, indices, offset, frame))

    return offset =>
      offsetVertices(
        feature,
        indices.map(index => paths![index]!),
        offset,
        { frame, groundHeightMeters: basis.ground },
      )
  }

  /** The gizmo a selected feature shows: its own, or in edit mode its picked elements' (null for none). */
  protected gizmoFor(feature: DrawFeature): GizmoBasis | null {
    return this.showsGizmo(feature) ? this.gizmoBasis(feature) : this.elementGizmoBasis(feature)
  }

  /** A gizmo at a center and altitude, for the current camera, or null when its center is hidden. */
  protected basisAt(feature: DrawFeature, place: GizmoPlace): GizmoBasis | null {
    const { center, heightMeters, baseMeters, onTerrain } = place
    const context = this.context!
    const frame = new LocalFrame(center[0], center[1], heightMeters)
    const centerScreen = context.projectAtHeight(center, heightMeters)

    if (centerScreen === null) return null

    const sizeMeters = this.gizmoSizeMeters(frame, centerScreen)

    if (sizeMeters === null) return null

    const centerDepth = context.depthAtHeight?.(center, heightMeters) ?? null
    const axes: LocalPoint[] = []
    const axisScreen: Screen[] = []

    this.axesOf(feature).forEach((axis, index) => {
      const offset = this.screenOffset(frame, [axis[0] * sizeMeters, axis[1] * sizeMeters, axis[2] * sizeMeters], centerScreen)
      // An x or y axis pointing away from the camera is drawn the other way, towards it (as Blender's gizmo flips), so
      // no two arrows lie on each other (north and up, seen looking north). z never turns: it would point into the feature.
      let away = false

      if (index < 2 && centerDepth !== null) {
        const [longitude, latitude, height] = frame.toGeographic(axis[0] * sizeMeters, axis[1] * sizeMeters, axis[2] * sizeMeters)
        const depth = context.depthAtHeight!([longitude, latitude], height)

        away = depth !== null && depth > centerDepth
      }

      axes.push(away ? [-axis[0], -axis[1], -axis[2]] : axis)
      axisScreen.push(offset === null ? { x: 0, y: 0 } : away ? { x: -offset.x, y: -offset.y } : offset)
    })

    return {
      feature,
      center,
      heightMeters,
      baseMeters,
      onTerrain,
      frame,
      axes: axes as [LocalPoint, LocalPoint, LocalPoint],
      sizeMeters,
      ground: this.groundOf(feature, baseMeters),
      centerScreen,
      axisScreen: axisScreen as [Screen, Screen, Screen],
    }
  }

  /** Screen pixels from the gizmo center to a point of its frame, or null when it is hidden. */
  protected screenOffset(frame: LocalFrame, local: LocalPoint, centerScreen: Screen): Screen | null {
    const [longitude, latitude, height] = frame.toGeographic(local[0], local[1], local[2])
    const screen = this.context!.projectAtHeight([longitude, latitude], height)

    return screen === null ? null : { x: screen.x - centerScreen.x, y: screen.y - centerScreen.y }
  }

  /** Whether an axis is (nearly) straight up. */
  protected isVertical(axis: LocalPoint): boolean {
    return axis[2] > 0.999
  }

  /** Whether an axis's arrow shows: long enough on the screen not to point at the camera. */
  protected axisShows(basis: GizmoBasis, index: number): boolean {
    const screen = basis.axisScreen[index]!

    return Math.hypot(screen.x, screen.y) >= this.gizmoSizePixels * MINIMUM_AXIS_SHARE
  }

  /**
   * Screen pixels of `sizeMeters` along an axis, for dragging along it; null when it points at the camera. Up seen from
   * (nearly) straight above, as on the flat map, goes up the screen instead, a gizmo length per arrow length.
   */
  protected axisScreen(basis: GizmoBasis, index: number): Screen | null {
    if (this.axisShows(basis, index)) return basis.axisScreen[index]!

    return this.isVertical(basis.axes[index]!) ? { x: 0, y: -this.gizmoSizePixels } : null
  }

  /** The tool a gizmo shows: the gizmo tool, or move for picked elements. */
  protected toolOf(basis: GizmoBasis): GizmoTool {
    return basis.moveElements !== undefined ? 'move' : this.tool
  }

  /** Screen pixels of a point of the gizmo's frame, or null when hidden. */
  protected gizmoScreen(basis: GizmoBasis, local: LocalPoint): Screen | null {
    const offset = this.screenOffset(basis.frame, local, basis.centerScreen)

    return offset === null ? null : { x: basis.centerScreen.x + offset.x, y: basis.centerScreen.y + offset.y }
  }
}
