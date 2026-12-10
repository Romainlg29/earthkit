import { removeVertex, type VertexPath } from '../../editing.js'
import { extrudeMeshEdges, extrudeMeshFaces, meshElementFrame, meshFaceArea, meshFaceNormal, PARALLEL_NORMALS_SHARE } from '../../meshEditing.js'
import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { SelectGizmoDrag } from './SelectGizmoDrag.js'
import { edgeKey, elementFits, sameElement, samePlace } from './selectHelpers.js'
import type { Extrusion, PickedElement, SelectDrag } from './selectShared.js'

/** `extrude()` without a distance goes this share of the push and pull arrow's length. */
const EXTRUDE_ARROW_SHARE = 0.5

/**
 * Picking, deleting and extruding elements in the select mode's edit mode.
 *
 * @internal
 */
export abstract class SelectElementEditing extends SelectGizmoDrag {
  /** Stores an edit as one `update` and one undo step, unless it changes nothing. */
  protected commitEdit(original: DrawFeature, edited: DrawFeature): void {
    const context = this.context!

    // A drag that ends where it started (a handle dragged and brought back) changes nothing: no update, no undo step.
    if (
      edited === original ||
      (JSON.stringify(edited.geometry) === JSON.stringify(original.geometry) && JSON.stringify(edited.properties) === JSON.stringify(original.properties))
    ) {
      context.changed()

      return
    }

    this.commit([original], () => context.update([edited]))
  }

  /** Whether `extrude()` can act: in edit mode, with faces, edges or a line's elements picked on its stored version. */
  get canExtrude(): boolean {
    const picked = this.picked

    if (!this.vertexEditing || picked === null || this.context?.store.get(picked.feature.id) !== picked.feature) return false

    return this.extrusionOf(picked.feature, picked.elements) !== null
  }

  /** What `extrude()` would do with the picked elements of a feature version (kept per pick), or null for nothing. */
  protected extrusionOf(feature: DrawFeature, picked: readonly PickedElement[]): Extrusion | null {
    const cached = this.extrusionCache.get(picked)

    if (cached?.feature === feature) return cached.extrusion

    const extrusion = this.findExtrusion(feature, picked)

    this.extrusionCache.set(picked, { feature, extrusion })

    return extrusion
  }

  protected findExtrusion(feature: DrawFeature, picked: readonly PickedElement[]): Extrusion | null {
    const elements = this.elementsOf(feature)

    if (elements === null || picked.length === 0 || !picked.every(element => elementFits(elements, element))) return null

    // A line has no face to keep its other segments: the whole of it becomes a wall.
    if (feature.geometry.type === 'LineString') {
      return elements.edges.some(([a, b]) => !samePlace(elements.positions[a]!, elements.positions[b]!)) ? { kind: 'wall' } : null
    }

    // The picked edges, as indices into `edges`: picked ones, and those between two picked vertices.
    const pickedVertices = new Set(picked.flatMap(element => (element.kind === 'vertex' ? [element.index] : [])))
    const edgeKeys = new Set(picked.flatMap(element => (element.kind === 'edge' ? [edgeKey(element.from, element.to)] : [])))
    const edgeIndices = elements.edges.flatMap(([a, b], index) =>
      edgeKeys.has(edgeKey(a, b)) || (pickedVertices.has(a) && pickedVertices.has(b)) ? [index] : [],
    )
    const pickedEdges = new Set(edgeIndices)
    // As in Blender, a face whose every edge is picked is picked too.
    const faces = new Set(picked.flatMap(element => (element.kind === 'face' ? [element.index] : [])))

    elements.faceEdges.forEach((edges, faceIndex) => {
      if (edges.length > 0 && edges.every(edge => pickedEdges.has(edge))) faces.add(faceIndex)
    })
    // Faces win: picked edges outside them (a stray edge) stay as they are.
    if (faces.size > 0) {
      if (elements.mesh === null) return { kind: 'prism' }

      const region = [...faces]

      // Faces pointing every way (a whole box) have no direction to go together.
      if (region.length > 1) {
        const frame = meshElementFrame(
          elements.mesh,
          this.pickedVertices(
            elements,
            region.map(index => ({ kind: 'face', index })),
          ),
        )
        const sum = [0, 0, 0]

        for (const faceIndex of region) {
          const normal = meshFaceNormal(elements.mesh, faceIndex, frame)
          const area = meshFaceArea(elements.mesh, faceIndex)

          for (let axis = 0; axis < 3; axis++) sum[axis]! += normal[axis]! * area
        }

        const area = region.reduce((total, faceIndex) => total + meshFaceArea(elements.mesh!, faceIndex), 0)

        if (!(Math.hypot(sum[0]!, sum[1]!, sum[2]!) > area * PARALLEL_NORMALS_SHARE)) return null
      }

      return { kind: 'faces', faces: region }
    }

    // An edge of no length (a vertex placed twice) would make a face of no area.
    const edges = edgeIndices.map(index => elements.edges[index]!).filter(([a, b]) => !samePlace(elements.positions[a]!, elements.positions[b]!))

    return edges.length > 0 ? { kind: 'edges', edges } : null
  }

  /** How many elements are picked in edit mode (`selectAllElements` picks them all). */
  get pickedElementCount(): number {
    return this.vertexEditing ? (this.picked?.elements.length ?? 0) : 0
  }

  /**
   * Picks every element of the selected feature in edit mode, of the element mode (every vertex, edge or face, those
   * turned away from the camera too), as A does with the `keyboard` option. Returns false outside edit mode, or when
   * the feature has none of them (a line's faces).
   */
  selectAllElements(): boolean {
    const context = this.context
    const feature = this.elementEditedFeature()
    const elements = feature === null ? null : this.elementsOf(feature)

    if (context === null || feature === null || elements === null || this.drag !== null || this.keyboardTransform !== null) return false

    const all: PickedElement[] =
      this.element === 'vertex'
        ? elements.positions.map((_, index) => ({ kind: 'vertex', index }))
        : this.element === 'edge'
          ? elements.edges.map(([from, to]) => ({ kind: 'edge', from, to }))
          : elements.faces.map((_, index) => ({ kind: 'face', index }))

    if (all.length === 0) return false

    this.picked = { feature, elements: all }
    context.changed()

    return true
  }

  /** Drops what is picked in edit mode, as Alt+A does with the `keyboard` option. Returns false when nothing was picked. */
  clearElementSelection(): boolean {
    if (this.picked === null || this.drag !== null || this.keyboardTransform !== null) return false

    this.picked = null
    this.context?.changed()

    return true
  }

  /** Picks an element, or with `additive` (Shift) adds it to what is picked on that version, or takes it away when already picked. */
  protected pickElement(feature: DrawFeature, element: PickedElement, additive: boolean): void {
    const current = additive && this.picked?.feature === feature ? this.picked.elements : []
    const without = current.filter(each => !sameElement(each, element))
    const elements = without.length < current.length ? without : [...without, element]

    this.picked = elements.length === 0 ? null : { feature, elements }
  }

  /** After an edit of the feature the elements were picked on, they stay picked on its new version (same indices). */
  protected carryPicked(original: DrawFeature): void {
    const picked = this.picked
    const edited = this.context?.store.get(original.id)

    if (picked === null || picked.feature !== original || edited === undefined || edited === original) return

    this.picked = { feature: edited, elements: picked.elements }
    this.context?.changed()
  }

  /** The vertex handle under a press, as a picked vertex, or null. */
  protected vertexHandleAt(event: DrawPointerEvent, feature: DrawFeature): PickedElement | null {
    const handle = this.handleAt(event)

    if (handle?.kind !== 'vertex' || handle.featureId !== feature.id) return null

    const index = this.vertexIndex(feature, handle.path)

    return index < 0 ? null : { kind: 'vertex', index }
  }

  /** A press on a picked vertex handle while several elements are picked: a drag moving them all, level under the pointer. */
  protected pickedGroupDrag(feature: DrawFeature, path: VertexPath, press: DrawPointerEvent): SelectDrag | null {
    const picked = this.picked

    if (picked === null || picked.feature !== feature || picked.elements.length < 2) return null

    const index = this.vertexIndex(feature, path)
    const element: PickedElement = { kind: 'vertex', index }

    if (index < 0 || !picked.elements.some(each => sameElement(each, element))) return null

    const update = this.elementMoveUpdate(feature, picked.elements, press)

    return update === null ? null : { kind: 'element', base: feature, feature, element, update }
  }

  /** Removes the picked vertices of the selected line or polygon in edit mode (each ring keeps its fewest). */
  protected deletePickedVertices(): boolean {
    const context = this.context
    const picked = this.picked

    if (context === null || picked === null) return false

    const feature = context.store.get(picked.feature.id)
    // Picked on another version of the feature: the indices may name other vertices now.
    const paths = feature !== picked.feature ? null : this.elementsOf(feature)?.paths

    if (feature === undefined || paths == null) return false

    // From the last, so the indices of those still to remove hold.
    const targets = picked.elements
      .flatMap(each => (each.kind === 'vertex' && paths[each.index] !== undefined ? [paths[each.index]!] : []))
      .sort((a, b) => b.ring - a.ring || b.index - a.index)
    let edited = feature

    for (const path of targets) edited = removeVertex(edited, path) ?? edited

    if (edited === feature) return false

    this.picked = null
    this.commit([feature], () => context.update([edited]))

    return true
  }

  /**
   * Extrudes what is picked, as E does with the `keyboard` option, as Blender's extrude:
   *
   * - faces of a mesh go out along their mean outward normal as one region (`extrudeMeshFaces`), new walls joining
   *   their outline to where it was; a polygon's face becomes a prism (`prismMesh`) that tall;
   * - edges of a mesh or polygon (or those between two picked vertices) each grow a face straight up
   *   (`extrudeMeshEdges`); a line, whatever is picked of it, becomes a wall (one face per segment) that tall;
   * - as in Blender, every edge (or vertex) of a face picked picks the face.
   *
   * What it made stays picked (the moved faces, the new top edges or vertices), with the move gizmo over it to carry
   * it further. Without `distanceMeters`, half the arrow's length (about 40 px on the screen). One `update`, one undo
   * step. Returns false when nothing can be extruded (`canExtrude`), and for a negative distance on a line or a
   * polygon's face (walls and prisms only grow up; a mesh's faces extrude inwards, its edges down).
   */
  extrude(distanceMeters?: number): boolean {
    const context = this.context

    if (distanceMeters !== undefined && (!Number.isFinite(distanceMeters) || distanceMeters === 0)) {
      throw new Error(
        `SelectMode.extrude: distanceMeters is ${distanceMeters}; give a finite number of metres other than 0, or leave it out for half the arrow's length.`,
      )
    }

    if (context === null || !this.canExtrude || this.drag !== null) return false

    const { feature, elements: picked } = this.picked!
    const extrusion = this.extrusionOf(feature, picked)
    const elements = this.elementsOf(feature)

    if (extrusion === null || elements === null) return false

    const distance = distanceMeters ?? this.defaultExtrusionMeters(feature, picked)
    let edited: DrawFeature
    let made: { vertices: number[]; edges: Array<[number, number]>; faces: number[] }

    if (extrusion.kind === 'wall' || extrusion.kind === 'prism') {
      if (distance < 0) return false

      if (extrusion.kind === 'wall') {
        const wall = this.wallOf(feature, distance)

        if (wall === null) return false

        edited = this.withMesh(feature, wall.mesh)
        made = { vertices: [...new Set(wall.top.flat())], edges: wall.top, faces: [] }
      } else {
        edited = this.prismOf(feature, distance)
        // A prism has its top first.
        made = this.faceElementsOf(edited, [0])
      }
    } else if (extrusion.kind === 'faces') {
      edited = this.withMesh(feature, extrudeMeshFaces(elements.mesh!, extrusion.faces, distance))
      made = this.faceElementsOf(edited, extrusion.faces)
    } else {
      const mesh = elements.mesh ?? this.meshOfPolygon(feature, elements)
      const extruded = extrudeMeshEdges(mesh, extrusion.edges, [0, 0, distance])

      edited = this.withMesh(feature, extruded.mesh)
      made = { vertices: [...new Set(extruded.edges.flat())], edges: extruded.edges, faces: [] }
    }

    this.commit([feature], () => context.update([edited]))
    const kept =
      this.element === 'vertex'
        ? made.vertices.map(index => ({ kind: 'vertex', index }) as const)
        : this.element === 'edge'
          ? made.edges.map(([from, to]) => ({ kind: 'edge', from: Math.min(from, to), to: Math.max(from, to) }) as const)
          : made.faces.map(index => ({ kind: 'face', index }) as const)

    this.picked = kept.length === 0 ? null : { feature: edited, elements: kept }
    context.changed()

    return true
  }

  /** `extrude()`'s distance: a picked face's half arrow, else half the move gizmo's arrow over what is picked. */
  protected defaultExtrusionMeters(feature: DrawFeature, picked: readonly PickedElement[]): number {
    if (picked.length === 1 && picked[0]!.kind === 'face') return this.defaultExtrudeMeters(feature, picked[0]!.index)

    const basis = this.elementGizmoBasis(feature)

    if (basis !== null) return basis.sizeMeters * EXTRUDE_ARROW_SHARE

    const { center, range } = this.geometryOf(feature)
    const height = range?.minimumMeters ?? this.context!.heights.heightAt(center[0], center[1], this.groundFallbackMeters)

    return (this.basisAt(feature, { center, heightMeters: height, baseMeters: height, onTerrain: range === null })?.sizeMeters ?? 2) * EXTRUDE_ARROW_SHARE
  }

  /** Half the arrow's length at a face, or a quarter of the face's side when it cannot be measured on the screen. */
  protected defaultExtrudeMeters(feature: DrawFeature, face: number): number {
    const arrow = this.arrowOf(feature)

    if (arrow !== null) return arrow.lengthMeters * EXTRUDE_ARROW_SHARE

    const elements = this.elementsOf(feature)
    const mesh = elements === null ? null : (elements.mesh ?? { vertices: elements.positions, faces: elements.faces })
    const area = mesh?.faces[face] === undefined ? 0 : meshFaceArea(mesh, face)

    return area > 0 ? Math.sqrt(area) / 4 : 1
  }

  /**
   * Where a press grabs the picked face's push and pull arrow on the screen (for tests and tutorials), or null without
   * a picked face showing one.
   */
  pushPullHandle(): { x: number; y: number } | null {
    const feature = this.elementEditedFeature()
    const arrow = feature === null ? null : this.arrowOf(feature)

    if (arrow === null) return null

    const share = arrow.knob ? 0.85 : 0.6

    return { x: arrow.from.x + arrow.along.x * share, y: arrow.from.y + arrow.along.y * share }
  }
}
