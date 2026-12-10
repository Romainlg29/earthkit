import { hasAltitude, lowestAltitude, storedLines } from '../../geometry/positions.js'
import { isMeshGeometry } from '../../mesh.js'
import type { OverlayContent } from '../../render/LiveOverlay.js'
import { isSolidFeature } from '../../render/SolidFeatures.js'
import type { DrawFeature, DrawStyle, DrawStyleState } from '../../types.js'
import { NO_FEATURE_IDS } from '../DrawMode.js'
import { SelectKeyboardTransform } from './SelectKeyboardTransform.js'
import { elementFits, sameElement } from './selectHelpers.js'
import {
  ACTIVE_COLOR,
  ARROW_START,
  ARROW_WIDTH_PIXELS,
  ARROWHEAD_PIXELS,
  AXIS_COLORS,
  type KeyboardTransform,
  type PickedElement,
  type SelectDrag,
} from './selectShared.js'

/** The style state of selected features. */
const SELECTED_STATE: DrawStyleState = Object.freeze({ selected: true, drawing: false })

/**
 * What the select mode draws in the live overlay: the gizmo, the elements and the vertex handles.
 *
 * @internal
 */
export abstract class SelectOverlay extends SelectKeyboardTransform {
  override liveFeatureIds(): readonly string[] {
    const context = this.context

    if (context === null) return NO_FEATURE_IDS

    // Draped features show live while selected; a solid only while it changes (then as a preview solid).
    const live = this.selectedFeatureIds().filter(id => {
      const feature = context.store.get(id)

      return feature !== undefined && (!isSolidFeature(feature) || this.editedFeature(id) !== null)
    })

    return live.length === 0 ? NO_FEATURE_IDS : live
  }

  override overlay(content: OverlayContent): void {
    const context = this.context

    if (context === null) return

    // The camera moved (a wheel zoom) during a keyboard transform: the feature follows the pointer on the new view.
    const transform = this.keyboardTransform
    const view = context.viewVersion?.()

    if (transform !== null && view !== undefined && view !== transform.view) {
      this.keyboardTransform = { ...transform, view, feature: this.keyboardFeature(transform) ?? transform.feature }
    }

    const live = new Set(this.liveFeatureIds())

    for (const id of this.selectedFeatureIds()) {
      const stored = context.store.get(id)

      if (stored === undefined) continue

      const drag = this.drag?.feature.id === id && (this.dragging || this.drag.kind === 'vertex') ? this.drag : null
      const feature = this.editedFeature(id) ?? stored
      const style = context.style(feature, SELECTED_STATE)

      if (live.has(id)) content.features.push({ feature, style })
      else if (this.editsElements(feature)) {
        // In edit mode, `elementsOverlay` draws a mesh's edges.
        if (feature.geometry.type !== 'MultiPolygon') this.ringsOverlay(feature, content, style.vertexOutlineColor)
      } else if (isMeshGeometry(feature.geometry)) {
        // A mesh: its sharp edges, over the map.
        const { vertices, edges } = this.outlineOf(feature)

        for (const [a, b] of edges) {
          const from = vertices[a]!
          const to = vertices[b]!

          content.lines.push({
            positions: [
              [from[0]!, from[1]!],
              [to[0]!, to[1]!],
            ],
            heightsMeters: [from[2]!, to[2]!],
            color: style.vertexOutlineColor,
            widthPixels: 2,
            opacity: 1,
          })
        }
      } else if (feature.geometry.type !== 'Point') this.ringsOverlay(feature, content, style.vertexOutlineColor)

      // Moving whole: the handles wait for the release.
      if (drag?.kind === 'feature') continue

      if (this.keyboardTransform?.base.id === id) {
        this.keyboardOverlay(this.keyboardTransform, content)
        continue
      }

      const active = drag?.kind === 'transform' ? drag.handle : this.hoveredHandle

      if (this.showsGizmo(feature)) {
        this.gizmoOverlay(this.gizmoBasis(feature), content, active)
        continue
      }

      if (this.editsElements(feature) && !this.showsVertexHandles(feature)) {
        this.elementsOverlay(feature, content, style, drag?.kind === 'element' ? drag : null)
      } else if (this.showsVertexHandles(feature)) this.vertexHandlesOverlay(feature, content, style, drag)

      // The picked elements' move gizmo, over them.
      this.gizmoOverlay(this.elementGizmoBasis(feature), content, active)
    }
  }

  /** A line's or polygon's vertex and midpoint handles in edit mode, the picked vertices (or the dragged one) highlighted. */
  protected vertexHandlesOverlay(feature: DrawFeature, content: OverlayContent, style: DrawStyle, drag: SelectDrag | null): void {
    const { vertices, midpoints } = this.vertexHandlesOf(feature)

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

    const dragged = drag?.kind === 'vertex' ? drag.path : null
    const picked = new Set(
      dragged !== null || this.picked?.feature.id !== feature.id ? [] : this.picked.elements.flatMap(each => (each.kind === 'vertex' ? [each.index] : [])),
    )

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

  /** While a keyboard transform runs: the axis it is locked to, as a long line through the center. */
  protected keyboardOverlay(transform: KeyboardTransform, content: OverlayContent): void {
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
  protected ringsOverlay(feature: DrawFeature, content: OverlayContent, color: string): void {
    const lowest = lowestAltitude(feature.geometry)

    for (const ring of storedLines(feature.geometry)) {
      const heightsMeters = lowest === null ? undefined : ring.map(position => (hasAltitude(position) ? position[2]! : lowest))

      content.lines.push({ positions: ring.map(position => [position[0]!, position[1]!]), heightsMeters, color, widthPixels: 2, opacity: 1 })
    }
  }

  /** Edit mode over the map: a mesh's edges, the elements to pick, what is hovered and picked, and the picked face's arrow. */
  protected elementsOverlay(feature: DrawFeature, content: OverlayContent, style: DrawStyle, drag: Extract<SelectDrag, { kind: 'element' }> | null): void {
    const elements = this.elementsOf(feature)

    if (elements === null) return

    const { visible, visibleEdges } = this.screensOf(feature, elements)
    const { positions } = elements
    const heightOf = (index: number) =>
      elements.heights[index] ?? this.context!.heights.heightAt(positions[index]![0]!, positions[index]![1]!, this.groundFallbackMeters)
    const line = (indices: readonly number[], color: string, widthPixels: number, opacity: number) =>
      content.lines.push({
        positions: indices.map(index => [positions[index]![0]!, positions[index]![1]!]),
        heightsMeters: indices.map(heightOf),
        color,
        widthPixels,
        opacity,
      })

    if (elements.mesh !== null) elements.edges.forEach(([a, b], edgeIndex) => visibleEdges[edgeIndex] === 1 && line([a, b], style.vertexOutlineColor, 1.5, 0.9))

    // Elements of another version (the feature changed since) may name vertices or faces it no longer has: skipped.
    const fits = (element: PickedElement | null): PickedElement | null => (element !== null && elementFits(elements, element) ? element : null)
    // Dragging an element not picked shows it picked alone; a picked one moves them all.
    const stored = this.picked?.feature.id === feature.id ? this.picked.elements : []
    const dragged = drag?.element ?? null
    const picked = (dragged !== null && !stored.some(each => sameElement(each, dragged)) ? [dragged] : stored).filter(each => fits(each) !== null)
    const pickedVertices = new Set(picked.flatMap(each => (each.kind === 'vertex' ? [each.index] : [])))
    const hovered = drag === null ? fits(this.hoveredElement) : null

    if (this.element === 'vertex') {
      positions.forEach((position, index) => {
        if (visible[index] !== 1) return

        const isPicked = pickedVertices.has(index)
        const isHovered = hovered?.kind === 'vertex' && hovered.index === index

        content.handles.push({
          position: [position[0]!, position[1]!],
          heightMeters: heightOf(index),
          radiusPixels: isPicked ? style.vertexRadiusPixels + 2 : style.vertexRadiusPixels - 1,
          color: isPicked || isHovered ? ACTIVE_COLOR : style.vertexColor,
          outlineColor: style.vertexOutlineColor,
          outlineWidthPixels: style.vertexOutlineWidthPixels,
        })
      })
    }

    for (const [element, opacity] of [[hovered, 0.6] as const, ...picked.map(each => [each, 1] as const)]) {
      if (element === null || element.kind === 'vertex') continue

      if (element.kind === 'edge') {
        line([element.from, element.to], ACTIVE_COLOR, 4, opacity)
        continue
      }

      const face = elements.faces[element.index]

      if (face === undefined) continue

      for (const ring of face) line([...ring, ring[0]!], ACTIVE_COLOR, opacity === 1 ? 3 : 2, opacity)

      if (opacity !== 1) continue

      // The picked face filled, a triangle at a time (it may be concave).
      for (const triangle of this.trianglesOf(feature, elements, element.index)) {
        ;(content.polygons ??= []).push({
          positions: triangle.map(index => [positions[index]![0]!, positions[index]![1]!]),
          heightsMeters: triangle.map(heightOf),
          color: ACTIVE_COLOR,
          opacity: 0.3,
        })
      }
    }

    const arrow = this.arrowOf(feature)

    if (arrow === null) return

    const color = this.hoveredArrow || drag?.element === null ? ACTIVE_COLOR : AXIS_COLORS[2]
    const center = arrow.frame.toGeographic(0, 0, 0)

    if (arrow.knob) {
      content.handles.push({
        position: [center[0], center[1]],
        heightMeters: center[2],
        radiusPixels: 6,
        color,
        outlineColor: color,
        outlineWidthPixels: 0,
        offsetYPixels: -this.gizmoSizePixels * 0.85,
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
