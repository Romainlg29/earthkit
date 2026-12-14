import { moveVertices } from '../../editing.js'
import { distanceToSegment } from '../../geometry/positions.js'
import { LocalFrame, type LocalPoint } from '../../localFrame.js'
import { meshElementFrame, meshFaceNormal, meshFaceVertices, moveMeshVertices, pushMeshFace } from '../../meshEditing.js'
import type { DrawFeature, DrawPointerEvent, LongitudeLatitude } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { sameElement } from './selectHelpers.js'
import { ARROW_START, ARROWHEAD_PIXELS, MINIMUM_AXIS_SHARE, type PickedElement, type PushArrow, type SelectDrag } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** The shortest prism a polygon's face arrow pulls up, in metres: less leaves the polygon flat. */
const MINIMUM_PRISM_METERS = 0.5

const pressPoint = { x: 0, y: 0 }
const shaftStart = { x: 0, y: 0 }
const shaftEnd = { x: 0, y: 0 }

/**
 * The push and pull arrow of a picked face, and dragging elements level under the pointer.
 *
 * @internal
 */
export class SelectArrows {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /**
   * Whether, in edit mode, something under a press wins over the gizmo's handles there: a picked face's push and pull
   * arrow, or a vertex, edge or handle (a midpoint too) that is not picked, so the gizmo of one vertex never hides its
   * neighbours. What is picked never does: pressing it moves it, as the gizmo's ring.
   */
  gizmoCovered(event: DrawPointerEvent): boolean {
    const feature = this.state.elements.elementEditedFeature()

    if (feature === null || this.state.picked?.feature !== feature) return false

    if (this.arrowAt(event) !== null) return true

    const picked = this.state.picked.elements

    if (this.state.mode.showsVertexHandles(feature)) {
      const handle = this.state.hitTesting.handleAt(event)

      if (handle === null) return false

      if (handle.kind === 'midpoint') return true

      const index = this.state.elements.vertexIndex(feature, handle.path)

      return !picked.some(element => element.kind === 'vertex' && element.index === index)
    }

    if (this.state.element === 'face') return false

    const element = this.state.elements.elementAt(event, feature)

    return element !== null && !picked.some(each => sameElement(each, element))
  }

  /** In edit mode, the drag a press starts: the picked face's arrow, else an element (not a line's or polygon's vertex handles). */
  elementDragAt(event: DrawPointerEvent): SelectDrag | null {
    const feature = this.state.elements.elementEditedFeature()

    if (feature === null) return null

    const arrow = this.arrowAt(event)

    if (arrow !== null) {
      const update = this.arrowUpdate(arrow, event)

      return update === null ? null : { kind: 'element', base: feature, feature, element: null, update }
    }

    if (this.state.mode.showsVertexHandles(feature)) return null

    const element = this.state.elements.elementAt(event, feature)

    if (element === null) return null

    // A picked element moves with every other picked one.
    const picked = this.state.picked?.feature === feature ? this.state.picked.elements : []
    const moved = picked.some(each => sameElement(each, element)) ? picked : [element]

    return { kind: 'element', base: feature, feature, element, update: this.elementMoveUpdate(feature, moved, event) ?? (() => null) }
  }

  /**
   * How a drag moves an element level under the pointer, at its altitude (a mesh's vertices in every face sharing them),
   * or on the terrain for a draped line or polygon. Null when the press is not over the map.
   */
  elementMoveUpdate(feature: DrawFeature, moved: readonly PickedElement[], press: DrawPointerEvent): ((event: DrawPointerEvent) => DrawFeature | null) | null {
    const elements = this.state.elements.elementsOf(feature)

    if (elements === null) return null

    const indices = this.state.elements.pickedVertices(elements, moved)

    if (indices.length === 0) return null

    let level: number | null = 0

    for (const index of indices) {
      const height = elements.heights[index]!

      level = level === null || height === null ? null : level + height / indices.length
    }

    const first = elements.positions[indices[0]!]!
    const start =
      level === null
        ? press.geographic === null
          ? null
          : ([press.geographic[0], press.geographic[1]] as LongitudeLatitude)
        : this.state.hitTesting.positionUnderPointer(press.screen.xPixels, press.screen.yPixels, level, [first[0]!, first[1]!])

    if (start === null) return null

    const target = (event: DrawPointerEvent): LongitudeLatitude | null => {
      if (level !== null) return this.state.hitTesting.positionUnderPointer(event.screen.xPixels, event.screen.yPixels, level, start)

      return this.state.mode.rememberGround(event.geographic)
    }
    const mesh = elements.mesh

    if (mesh !== null) {
      const frame = new LocalFrame(start[0], start[1], level ?? 0)

      return event => {
        const to = target(event)

        if (to === null) return null

        // A rigid step from where it was grabbed to where it is under the pointer, at the same altitude.
        return this.state.elements.withMesh(feature, moveMeshVertices(mesh, indices, frame.toLocal(to[0], to[1], level ?? 0), frame))
      }
    }

    const paths = indices.map(index => elements.paths![index]!)

    return event => {
      const to = target(event)

      return to === null ? null : moveVertices(feature, paths, start, to)
    }
  }

  /**
   * The push and pull arrow of a feature version's picked face for the current view: from the face's middle along its
   * outward normal (up, for a polygon), `gizmoSizePixels` long, or a knob up the screen when the normal points at the
   * camera. Null without a picked face, or with the face turned away from the camera along the line of sight.
   */
  arrowOf(feature: DrawFeature): PushArrow | null {
    const context = this.state.context
    const picked = this.state.picked
    const element = picked?.elements.length === 1 ? picked.elements[0]! : null

    if (context === null || !this.state.vertexEditing || picked === null || element?.kind !== 'face' || picked.feature.id !== feature.id) return null

    const face = element.index
    const view = context.viewVersion?.()
    const cached = this.state.arrowCache.get(feature)

    if (cached !== undefined && view !== undefined && cached.view === view && cached.face === face) return cached.arrow

    const arrow = this.buildArrow(feature, face)

    if (view !== undefined) this.state.arrowCache.set(feature, { view, face, arrow })

    return arrow
  }

  buildArrow(feature: DrawFeature, face: number): PushArrow | null {
    const placed = this.arrowPlace(feature, face)

    if (placed === null) return null

    const { frame, normal } = placed
    const from = this.state.gizmo.gizmoScreenOf(frame, [0, 0, 0])

    if (from === null) return null

    const lengthMeters = this.state.gizmo.gizmoSizeMeters(frame, from)

    if (lengthMeters === null) return null

    const along = this.state.gizmo.screenOffset(frame, [normal[0] * lengthMeters, normal[1] * lengthMeters, normal[2] * lengthMeters], from)

    if (along === null) return null

    if (Math.hypot(along.x, along.y) >= this.state.gizmoSizePixels * MINIMUM_AXIS_SHARE) {
      return { feature, face, frame, normal, lengthMeters, from, along, knob: false }
    }

    // Along the line of sight: a face seen squarely (a top from above, a wall from in front) pulls up the screen, as the
    // gizmo's up knob, when it faces the camera; a face turned away shows none.
    if (!this.facesCamera(frame, normal, lengthMeters)) return null

    return { feature, face, frame, normal, lengthMeters, from, along: { x: 0, y: -this.state.gizmoSizePixels }, knob: true }
  }

  /** The frame and the outward normal of a face (up, for a polygon), null for a face without one. */
  arrowPlace(feature: DrawFeature, face: number): { frame: LocalFrame; normal: LocalPoint } | null {
    const elements = this.state.elements.elementsOf(feature)

    if (elements?.faces[face] === undefined) return null

    if (elements.mesh !== null) {
      const frame = meshElementFrame(elements.mesh, meshFaceVertices(elements.mesh, face))
      const normal = meshFaceNormal(elements.mesh, face, frame)

      return normal[0] === 0 && normal[1] === 0 && normal[2] === 0 ? null : { frame, normal }
    }

    const { center, range } = this.state.elements.geometryOf(feature)
    const height = range?.minimumMeters ?? this.state.context!.heights.heightAt(center[0], center[1], this.state.groundFallbackMeters)

    return { frame: new LocalFrame(center[0], center[1], height), normal: [0, 0, 1] }
  }

  /** Whether a face whose normal points along the line of sight faces the camera. */
  facesCamera(frame: LocalFrame, normal: LocalPoint, lengthMeters: number): boolean {
    const depthAtHeight = this.state.context!.depthAtHeight

    if (depthAtHeight === undefined) return normal[2] > 0

    const center = frame.toGeographic(0, 0, 0)
    const tip = frame.toGeographic(normal[0] * lengthMeters, normal[1] * lengthMeters, normal[2] * lengthMeters)
    const centerDepth = depthAtHeight([center[0], center[1]], center[2])
    const tipDepth = depthAtHeight([tip[0], tip[1]], tip[2])

    return centerDepth !== null && tipDepth !== null ? tipDepth < centerDepth : normal[2] > 0
  }

  /** The selected feature's push and pull arrow under a press (within reach of its shaft or knob), or null. */
  arrowAt(event: DrawPointerEvent): PushArrow | null {
    const feature = this.state.elements.elementEditedFeature()
    const arrow = feature === null ? null : this.arrowOf(feature)

    if (arrow === null) return null

    const x = event.screen.xPixels
    const y = event.screen.yPixels
    const reach = Math.max(hitTolerancePixels(event.pointerType), ARROWHEAD_PIXELS / 2)

    pressPoint.x = x
    pressPoint.y = y
    shaftStart.x = arrow.from.x + arrow.along.x * ARROW_START
    shaftStart.y = arrow.from.y + arrow.along.y * ARROW_START
    shaftEnd.x = arrow.from.x + arrow.along.x
    shaftEnd.y = arrow.from.y + arrow.along.y

    const distance = arrow.knob ? Math.hypot(x - arrow.from.x, y - (arrow.from.y + arrow.along.y * 0.85)) : distanceToSegment(pressPoint, shaftStart, shaftEnd)

    return distance <= reach ? arrow : null
  }

  /** How a drag on the arrow pushes or pulls its face: by the pointer's travel along the arrow on the screen. */
  arrowUpdate(arrow: PushArrow, press: DrawPointerEvent): ((event: DrawPointerEvent) => DrawFeature | null) | null {
    const { along } = arrow
    const lengthSquared = along.x * along.x + along.y * along.y

    if (lengthSquared < 1) return null

    const elements = this.state.elements.elementsOf(arrow.feature)

    if (elements === null) return null

    const pressX = press.screen.xPixels
    const pressY = press.screen.yPixels

    return event => {
      const meters = (((event.screen.xPixels - pressX) * along.x + (event.screen.yPixels - pressY) * along.y) / lengthSquared) * arrow.lengthMeters

      if (elements.mesh !== null) {
        return meters === 0 ? arrow.feature : this.state.elements.withMesh(arrow.feature, pushMeshFace(elements.mesh, arrow.face, meters))
      }

      // A polygon pulled up becomes a prism; pushed down, it stays flat.
      return meters < MINIMUM_PRISM_METERS ? arrow.feature : this.state.elements.prismOf(arrow.feature, meters)
    }
  }
}
