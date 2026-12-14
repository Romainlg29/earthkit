import type { FeatureMidpoint } from '../../editing.js'
import { hasAltitude, lowestAltitude, storedLines } from '../../geometry/positions.js'
import { isMeshGeometry } from '../../mesh.js'
import type { OverlayContent } from '../../render/LiveOverlay.js'
import { isSolidFeature } from '../../render/SolidFeatures.js'
import type { DrawFeature, DrawStyle, DrawStyleState } from '../../types.js'
import { NO_FEATURE_IDS } from '../DrawMode.js'
import { elementFits, sameElement } from './selectHelpers.js'
import {
  ACTIVE_COLOR,
  ARROW_START,
  ARROW_WIDTH_PIXELS,
  ARROWHEAD_PIXELS,
  AXIS_COLORS,
  type FeatureElements,
  type KeyboardTransform,
  type PickedElement,
  type SelectDrag,
} from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** The style state of selected features. */
const SELECTED_STATE: DrawStyleState = Object.freeze({ selected: true, drawing: false })

/** The picked and hovered elements an edit mode overlay shows. */
interface ElementsState {
  picked: readonly PickedElement[]
  hovered: PickedElement | null
}

/** An element of the feature as it is now, or null when it names a vertex or face the feature no longer has. */
const fittingElement = (elements: FeatureElements, element: PickedElement | null): PickedElement | null =>
  element !== null && elementFits(elements, element) ? element : null

/** Adds lines and polygons through the vertices of a feature's elements to an overlay. */
class ElementsDrawing {
  constructor(
    readonly content: OverlayContent,
    readonly elements: FeatureElements,
    readonly heightOf: (index: number) => number,
  ) {}

  /** A line through the vertices at `indices`. */
  line(indices: readonly number[], color: string, widthPixels: number, opacity: number): void {
    const { positions } = this.elements

    this.content.lines.push({
      positions: indices.map(index => [positions[index]![0]!, positions[index]![1]!]),
      heightsMeters: indices.map(index => this.heightOf(index)),
      color,
      widthPixels,
      opacity,
    })
  }

  /** A filled polygon through the vertices at `indices`. */
  polygon(indices: readonly number[], color: string, opacity: number): void {
    const { positions } = this.elements

    ;(this.content.polygons ??= []).push({
      positions: indices.map(index => [positions[index]![0]!, positions[index]![1]!]),
      heightsMeters: indices.map(index => this.heightOf(index)),
      color,
      opacity,
    })
  }
}

/**
 * What the select mode draws in the live overlay: the gizmo, the elements and the vertex handles.
 *
 * @internal
 */
export class SelectOverlay {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  liveFeatureIds(): readonly string[] {
    const context = this.state.context

    if (context === null) return NO_FEATURE_IDS

    // Draped features show live while selected; a solid only while it changes (then as a preview solid).
    const live = this.state.mode.selectedFeatureIds().filter(id => {
      const feature = context.store.get(id)

      return feature !== undefined && (!isSolidFeature(feature) || this.state.elements.editedFeature(id) !== null)
    })

    return live.length === 0 ? NO_FEATURE_IDS : live
  }

  overlay(content: OverlayContent): void {
    const context = this.state.context

    if (context === null) return

    this.refreshKeyboardView(context.viewVersion?.())

    const live = new Set(this.state.mode.liveFeatureIds())

    for (const id of this.state.mode.selectedFeatureIds()) {
      const stored = context.store.get(id)

      if (stored !== undefined) this.selectedOverlay(id, stored, live.has(id), content)
    }
  }

  /** The camera moved (a wheel zoom) during a keyboard transform: the feature follows the pointer on the new view. */
  refreshKeyboardView(view: number | undefined): void {
    const transform = this.state.keyboardTransform

    if (transform !== null && view !== undefined && view !== transform.view) {
      this.state.keyboardTransform = { ...transform, view, feature: this.state.keyboard.keyboardFeature(transform) ?? transform.feature }
    }
  }

  /** One selected feature's overlay: the feature or its outline, then the transform, gizmo or handles over it. */
  selectedOverlay(id: string, stored: DrawFeature, isLive: boolean, content: OverlayContent): void {
    const drag = this.shownDrag(id)
    const feature = this.state.elements.editedFeature(id) ?? stored
    const style = this.state.context!.style(feature, SELECTED_STATE)

    if (isLive) content.features.push({ feature, style })
    else this.outlineOverlay(feature, content, style.vertexOutlineColor)

    // Moving whole: the handles wait for the release.
    if (drag?.kind === 'feature') return

    if (this.state.keyboardTransform?.base.id === id) {
      this.keyboardOverlay(this.state.keyboardTransform, content)

      return
    }

    const active = drag?.kind === 'transform' ? drag.handle : this.state.hoveredHandle

    if (this.state.mode.showsGizmo(feature)) {
      this.state.gizmoParts.gizmoOverlay(this.state.gizmo.gizmoBasis(feature), content, active)

      return
    }

    if (this.state.mode.editsElements(feature) && !this.state.mode.showsVertexHandles(feature)) {
      this.elementsOverlay(feature, content, style, drag?.kind === 'element' ? drag : null)
    } else if (this.state.mode.showsVertexHandles(feature)) this.vertexHandlesOverlay(feature, content, style, drag)

    // The picked elements' move gizmo, over them.
    this.state.gizmoParts.gizmoOverlay(this.state.gizmo.elementGizmoBasis(feature), content, active)
  }

  /** The drag of a feature that shows in the overlay: one that has begun, or a vertex drag. */
  shownDrag(id: string): SelectDrag | null {
    return this.state.drag?.feature.id === id && (this.state.dragging || this.state.drag.kind === 'vertex') ? this.state.drag : null
  }

  /** What shows of a feature that is not drawn live: its rings or a mesh's sharp edges, over the map. */
  outlineOverlay(feature: DrawFeature, content: OverlayContent, color: string): void {
    if (this.state.mode.editsElements(feature)) {
      // In edit mode, `elementsOverlay` draws a mesh's edges.
      if (feature.geometry.type !== 'MultiPolygon') this.ringsOverlay(feature, content, color)
    } else if (isMeshGeometry(feature.geometry)) {
      const { vertices, edges } = this.state.elements.outlineOf(feature)

      for (const [first, second] of edges) {
        const from = vertices[first]!
        const to = vertices[second]!

        content.lines.push({
          positions: [
            [from[0]!, from[1]!],
            [to[0]!, to[1]!],
          ],
          heightsMeters: [from[2]!, to[2]!],
          color,
          widthPixels: 2,
          opacity: 1,
        })
      }
    } else if (feature.geometry.type !== 'Point') this.ringsOverlay(feature, content, color)
  }

  /** The faint handles at the midpoints of a line's or polygon's edges. */
  midpointHandles(midpoints: readonly FeatureMidpoint[], content: OverlayContent, style: DrawStyle): void {
    for (const midpoint of midpoints) {
      content.handles.push({
        position: [midpoint.position[0], midpoint.position[1]],
        heightMeters: midpoint.heightMeters,
        radiusPixels: style.vertexRadiusPixels - 1,
        color: style.vertexColor,
        outlineColor: style.vertexOutlineColor,
        outlineWidthPixels: style.vertexOutlineWidthPixels,
        faded: true,
      })
    }
  }

  /** A line's or polygon's vertex and midpoint handles in edit mode, the picked vertices (or the dragged one) highlighted. */
  vertexHandlesOverlay(feature: DrawFeature, content: OverlayContent, style: DrawStyle, drag: SelectDrag | null): void {
    const { vertices, midpoints } = this.state.hitTesting.vertexHandlesOf(feature)

    this.midpointHandles(midpoints, content, style)

    const dragged = drag?.kind === 'vertex' ? drag.path : null
    const picked = new Set(dragged !== null ? [] : this.pickedVertexIndices(feature))

    for (let index = 0; index < vertices.length; index++) {
      const vertex = vertices[index]!
      const isPicked = dragged !== null ? dragged.ring === vertex.path.ring && dragged.index === vertex.path.index : picked.has(index)

      content.handles.push({
        position: [vertex.position[0]!, vertex.position[1]!],
        // At its altitude; without one, on the terrain.
        heightMeters: vertex.position.length > 2 && Number.isFinite(vertex.position[2]) ? vertex.position[2] : undefined,
        radiusPixels: isPicked ? style.vertexRadiusPixels + 2 : style.vertexRadiusPixels,
        color: isPicked ? style.vertexOutlineColor : style.vertexColor,
        outlineColor: isPicked ? style.vertexColor : style.vertexOutlineColor,
        outlineWidthPixels: style.vertexOutlineWidthPixels,
      })
    }
  }

  /** The indices of the picked vertices of a feature version. */
  pickedVertexIndices(feature: DrawFeature): number[] {
    if (this.state.picked?.feature.id !== feature.id) return []

    return this.state.picked.elements.flatMap(each => (each.kind === 'vertex' ? [each.index] : []))
  }

  /** While a keyboard transform runs: the axis it is locked to, as a long line through the center. */
  keyboardOverlay(transform: KeyboardTransform, content: OverlayContent): void {
    if (transform.axis === null) return

    const { basis } = transform
    const reach = basis.sizeMeters * 12
    const axis = basis.axes[transform.axis]
    const from = basis.frame.toGeographic(-axis[0] * reach, -axis[1] * reach, -axis[2] * reach)
    const to = basis.frame.toGeographic(axis[0] * reach, axis[1] * reach, axis[2] * reach)

    content.lines.push({
      positions: [
        [from[0], from[1]],
        [basis.center[0], basis.center[1]],
        [to[0], to[1]],
      ],
      heightsMeters: [from[2], basis.heightMeters, to[2]],
      color: AXIS_COLORS[transform.axis],
      widthPixels: 1.5,
      opacity: 0.9,
    })
  }

  /** A line's or flat polygon's rings over the map, where they are drawn (positions without an altitude at the lowest, as `isSolidFeature` says). */
  ringsOverlay(feature: DrawFeature, content: OverlayContent, color: string): void {
    const lowest = lowestAltitude(feature.geometry)

    for (const ring of storedLines(feature.geometry)) {
      const heightsMeters = lowest === null ? undefined : ring.map(position => (hasAltitude(position) ? position[2]! : lowest))

      content.lines.push({ positions: ring.map(position => [position[0]!, position[1]!]), heightsMeters, color, widthPixels: 2, opacity: 1 })
    }
  }

  /** Edit mode over the map: a mesh's edges, the elements to pick, what is hovered and picked, and the picked face's arrow. */
  elementsOverlay(feature: DrawFeature, content: OverlayContent, style: DrawStyle, drag: Extract<SelectDrag, { kind: 'element' }> | null): void {
    const elements = this.state.mode.elementsOf(feature)

    if (elements === null) return

    const { visible, visibleEdges } = this.state.mode.screensOf(feature, elements)
    const drawing = new ElementsDrawing(content, elements, index => this.elementHeight(elements, index))

    if (elements.mesh !== null) {
      elements.edges.forEach(([from, to], edgeIndex) => {
        if (visibleEdges[edgeIndex] === 1) drawing.line([from, to], style.vertexOutlineColor, 1.5, 0.9)
      })
    }

    // Dragging an element not picked shows it picked alone; a picked one moves them all.
    const picked = this.shownPicked(feature, elements, drag?.element ?? null)
    const hovered = drag === null ? fittingElement(elements, this.state.hoveredElement) : null

    if (this.state.element === 'vertex') this.vertexElementHandles(drawing, style, visible, { picked, hovered })

    this.highlightElements(feature, drawing, hovered, picked)
    this.arrowOverlay(feature, content, drag?.element === null)
  }

  /** The height of an element's vertex: its altitude, else the ground. */
  elementHeight(elements: FeatureElements, index: number): number {
    const position = elements.positions[index]!

    return elements.heights[index] ?? this.state.context!.heights.heightAt(position[0]!, position[1]!, this.state.groundFallbackMeters)
  }

  /** The picked elements of the feature to show: those that still fit it (it may have changed since), the dragged one alone if not picked. */
  shownPicked(feature: DrawFeature, elements: FeatureElements, dragged: PickedElement | null): PickedElement[] {
    const stored = this.state.picked?.feature.id === feature.id ? this.state.picked.elements : []
    const shown = dragged !== null && !stored.some(each => sameElement(each, dragged)) ? [dragged] : stored

    return shown.filter(each => elementFits(elements, each))
  }

  /** The vertex handles of the elements seen, the picked and hovered ones highlighted. */
  vertexElementHandles(drawing: ElementsDrawing, style: DrawStyle, visible: Uint8Array, state: ElementsState): void {
    const { picked, hovered } = state
    const pickedVertices = new Set(picked.flatMap(each => (each.kind === 'vertex' ? [each.index] : [])))

    drawing.elements.positions.forEach((position, index) => {
      if (visible[index] !== 1) return

      const isPicked = pickedVertices.has(index)
      const isHovered = hovered?.kind === 'vertex' && hovered.index === index

      drawing.content.handles.push({
        position: [position[0]!, position[1]!],
        heightMeters: drawing.heightOf(index),
        radiusPixels: isPicked ? style.vertexRadiusPixels + 2 : style.vertexRadiusPixels - 1,
        color: isPicked || isHovered ? ACTIVE_COLOR : style.vertexColor,
        outlineColor: style.vertexOutlineColor,
        outlineWidthPixels: style.vertexOutlineWidthPixels,
      })
    })
  }

  /** The hovered element (faint) and the picked ones (full) in the active color; a picked face filled. */
  highlightElements(feature: DrawFeature, drawing: ElementsDrawing, hovered: PickedElement | null, picked: readonly PickedElement[]): void {
    this.highlightElement(feature, drawing, hovered, 0.6)

    for (const element of picked) this.highlightElement(feature, drawing, element, 1)
  }

  /** One edge or face in the active color at `opacity` (a vertex has its handle instead). */
  highlightElement(feature: DrawFeature, drawing: ElementsDrawing, element: PickedElement | null, opacity: number): void {
    if (element === null || element.kind === 'vertex') return

    if (element.kind === 'edge') {
      drawing.line([element.from, element.to], ACTIVE_COLOR, 4, opacity)

      return
    }

    const face = drawing.elements.faces[element.index]

    if (face === undefined) return

    for (const ring of face) drawing.line([...ring, ring[0]!], ACTIVE_COLOR, opacity === 1 ? 3 : 2, opacity)

    // The picked face filled, a triangle at a time (it may be concave).
    if (opacity === 1) {
      for (const triangle of this.state.elements.trianglesOf(feature, drawing.elements, element.index)) drawing.polygon(triangle, ACTIVE_COLOR, 0.3)
    }
  }

  /** The picked face's push and pull arrow: a knob up the screen, or a line with an arrowhead. */
  arrowOverlay(feature: DrawFeature, content: OverlayContent, grabbing: boolean): void {
    const arrow = this.state.arrows.arrowOf(feature)

    if (arrow === null) return

    const color = this.state.hoveredArrow || grabbing ? ACTIVE_COLOR : AXIS_COLORS[2]
    const center = arrow.frame.toGeographic(0, 0, 0)

    if (arrow.knob) {
      content.handles.push({
        position: [center[0], center[1]],
        heightMeters: center[2],
        radiusPixels: 6,
        color,
        outlineColor: color,
        outlineWidthPixels: 0,
        offsetYPixels: -this.state.gizmoSizePixels * 0.85,
        stemWidthPixels: ARROW_WIDTH_PIXELS,
      })

      return
    }

    const { normal, lengthMeters } = arrow
    const points = [ARROW_START, 1].map(share =>
      arrow.frame.toGeographic(normal[0] * lengthMeters * share, normal[1] * lengthMeters * share, normal[2] * lengthMeters * share),
    )

    content.lines.push({
      positions: points.map(point => [point[0], point[1]]),
      heightsMeters: points.map(point => point[2]),
      color,
      widthPixels: ARROW_WIDTH_PIXELS,
      opacity: 1,
      arrowheadPixels: ARROWHEAD_PIXELS,
    })
  }
}
