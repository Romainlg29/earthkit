import { removeVertex, type VertexPath } from '../../editing.js'
import { extrudeMeshEdges, extrudeMeshFaces, meshElementFrame, meshFaceArea, meshFaceNormal, PARALLEL_NORMALS_SHARE } from '../../meshEditing.js'
import type { DrawFeature, DrawPointerEvent } from '../../types.js'
import { edgeKey, elementFits, sameElement, samePlace } from './selectHelpers.js'
import type { Extrusion, FeatureElements, PickedElement, SelectDrag } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** `extrude()` without a distance goes this share of the push and pull arrow's length. */
const EXTRUDE_ARROW_SHARE = 0.5

/** The elements an extrusion made. */
interface MadeElements {
  vertices: number[]
  edges: Array<[number, number]>
  faces: number[]
}

/** An extruded feature and what it made. */
interface ExtrudeResult {
  edited: DrawFeature
  made: MadeElements
}

/** The picked edges as indices into `edges`: picked ones, and those between two picked vertices. */
const pickedEdgeIndices = (elements: FeatureElements, picked: readonly PickedElement[]): number[] => {
  const pickedVertices = new Set(picked.flatMap(element => (element.kind === 'vertex' ? [element.index] : [])))
  const edgeKeys = new Set(picked.flatMap(element => (element.kind === 'edge' ? [edgeKey(element.from, element.to)] : [])))

  return elements.edges.flatMap(([from, to], index) => (edgeKeys.has(edgeKey(from, to)) || (pickedVertices.has(from) && pickedVertices.has(to)) ? [index] : []))
}

/** The picked faces, and as in Blender every face whose edges are all picked. */
const pickedFaces = (elements: FeatureElements, picked: readonly PickedElement[], pickedEdges: ReadonlySet<number>): Set<number> => {
  const faces = new Set(picked.flatMap(element => (element.kind === 'face' ? [element.index] : [])))

  elements.faceEdges.forEach((edges, faceIndex) => {
    if (edges.length > 0 && edges.every(edge => pickedEdges.has(edge))) faces.add(faceIndex)
  })

  return faces
}

/**
 * Picking, deleting and extruding elements in the select mode's edit mode.
 *
 * @internal
 */
export class SelectElementEditing {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /** Stores an edit as one `update` and one undo step, unless it changes nothing. */
  commitEdit(original: DrawFeature, edited: DrawFeature): void {
    const context = this.state.context!

    // A drag that ends where it started (a handle dragged and brought back) changes nothing: no update, no undo step.
    if (
      edited === original ||
      (JSON.stringify(edited.geometry) === JSON.stringify(original.geometry) && JSON.stringify(edited.properties) === JSON.stringify(original.properties))
    ) {
      context.changed()

      return
    }

    this.state.commit([original], () => context.update([edited]))
  }

  /** Whether `extrude()` can act: in edit mode, with faces, edges or a line's elements picked on its stored version. */
  get canExtrude(): boolean {
    const picked = this.state.picked

    if (!this.state.vertexEditing || picked === null || this.state.context?.store.get(picked.feature.id) !== picked.feature) return false

    return this.extrusionOf(picked.feature, picked.elements) !== null
  }

  /** What `extrude()` would do with the picked elements of a feature version (kept per pick), or null for nothing. */
  extrusionOf(feature: DrawFeature, picked: readonly PickedElement[]): Extrusion | null {
    const cached = this.state.extrusionCache.get(picked)

    if (cached?.feature === feature) return cached.extrusion

    const extrusion = this.findExtrusion(feature, picked)

    this.state.extrusionCache.set(picked, { feature, extrusion })

    return extrusion
  }

  findExtrusion(feature: DrawFeature, picked: readonly PickedElement[]): Extrusion | null {
    const elements = this.state.elements.elementsOf(feature)

    if (elements === null || picked.length === 0 || !picked.every(element => elementFits(elements, element))) return null

    // A line has no face to keep its other segments: the whole of it becomes a wall.
    if (feature.geometry.type === 'LineString') {
      return elements.edges.some(([from, to]) => !samePlace(elements.positions[from]!, elements.positions[to]!)) ? { kind: 'wall' } : null
    }

    const edgeIndices = pickedEdgeIndices(elements, picked)
    const faces = pickedFaces(elements, picked, new Set(edgeIndices))

    // Faces win: picked edges outside them (a stray edge) stay as they are.
    if (faces.size > 0) return this.faceExtrusion(elements, [...faces])

    // An edge of no length (a vertex placed twice) would make a face of no area.
    const edges = edgeIndices.map(index => elements.edges[index]!).filter(([from, to]) => !samePlace(elements.positions[from]!, elements.positions[to]!))

    return edges.length > 0 ? { kind: 'edges', edges } : null
  }

  /** The extrusion of picked faces: a prism of a polygon's face, one region of a mesh's (null when they have no common direction). */
  faceExtrusion(elements: FeatureElements, region: number[]): Extrusion | null {
    const mesh = elements.mesh

    if (mesh === null) return { kind: 'prism' }

    // Faces pointing every way (a whole box) have no direction to go together.
    if (region.length > 1) {
      const frame = meshElementFrame(
        mesh,
        this.state.elements.pickedVertices(
          elements,
          region.map(index => ({ kind: 'face', index })),
        ),
      )
      const sum = [0, 0, 0]

      for (const faceIndex of region) {
        const normal = meshFaceNormal(mesh, faceIndex, frame)
        const area = meshFaceArea(mesh, faceIndex)

        for (let axis = 0; axis < 3; axis++) sum[axis]! += normal[axis]! * area
      }

      const area = region.reduce((total, faceIndex) => total + meshFaceArea(mesh, faceIndex), 0)

      if (!(Math.hypot(sum[0]!, sum[1]!, sum[2]!) > area * PARALLEL_NORMALS_SHARE)) return null
    }

    return { kind: 'faces', faces: region }
  }

  /** How many elements are picked in edit mode (`selectAllElements` picks them all). */
  get pickedElementCount(): number {
    return this.state.vertexEditing ? (this.state.picked?.elements.length ?? 0) : 0
  }

  /**
   * Picks every element of the selected feature in edit mode, of the element mode (every vertex, edge or face, those
   * turned away from the camera too), as A does with the `keyboard` option. Returns false outside edit mode, or when
   * the feature has none of them (a line's faces).
   */
  selectAllElements(): boolean {
    const context = this.state.context
    const feature = this.state.elements.elementEditedFeature()
    const elements = feature === null ? null : this.state.elements.elementsOf(feature)

    if (context === null || feature === null || elements === null || this.state.drag !== null || this.state.keyboardTransform !== null) return false

    const all: PickedElement[] =
      this.state.element === 'vertex'
        ? elements.positions.map((_position, index) => ({ kind: 'vertex', index }))
        : this.state.element === 'edge'
          ? elements.edges.map(([from, to]) => ({ kind: 'edge', from, to }))
          : elements.faces.map((_face, index) => ({ kind: 'face', index }))

    if (all.length === 0) return false

    this.state.picked = { feature, elements: all }
    context.changed()

    return true
  }

  /** Drops what is picked in edit mode, as Alt+A does with the `keyboard` option. Returns false when nothing was picked. */
  clearElementSelection(): boolean {
    if (this.state.picked === null || this.state.drag !== null || this.state.keyboardTransform !== null) return false

    this.state.picked = null
    this.state.context?.changed()

    return true
  }

  /** Picks an element, or with `additive` (Shift) adds it to what is picked on that version, or takes it away when already picked. */
  pickElement(feature: DrawFeature, element: PickedElement, additive: boolean): void {
    const current = additive && this.state.picked?.feature === feature ? this.state.picked.elements : []
    const without = current.filter(each => !sameElement(each, element))
    const elements = without.length < current.length ? without : [...without, element]

    this.state.picked = elements.length === 0 ? null : { feature, elements }
  }

  /** After an edit of the feature the elements were picked on, they stay picked on its new version (same indices). */
  carryPicked(original: DrawFeature): void {
    const picked = this.state.picked
    const edited = this.state.context?.store.get(original.id)

    if (picked === null || picked.feature !== original || edited === undefined || edited === original) return

    this.state.picked = { feature: edited, elements: picked.elements }
    this.state.context?.changed()
  }

  /** The vertex handle under a press, as a picked vertex, or null. */
  vertexHandleAt(event: DrawPointerEvent, feature: DrawFeature): PickedElement | null {
    const handle = this.state.hitTesting.handleAt(event)

    if (handle?.kind !== 'vertex' || handle.featureId !== feature.id) return null

    const index = this.state.elements.vertexIndex(feature, handle.path)

    return index < 0 ? null : { kind: 'vertex', index }
  }

  /** A press on a picked vertex handle while several elements are picked: a drag moving them all, level under the pointer. */
  pickedGroupDrag(feature: DrawFeature, path: VertexPath, press: DrawPointerEvent): SelectDrag | null {
    const picked = this.state.picked

    if (picked === null || picked.feature !== feature || picked.elements.length < 2) return null

    const index = this.state.elements.vertexIndex(feature, path)
    const element: PickedElement = { kind: 'vertex', index }

    if (index < 0 || !picked.elements.some(each => sameElement(each, element))) return null

    const update = this.state.arrows.elementMoveUpdate(feature, picked.elements, press)

    return update === null ? null : { kind: 'element', base: feature, feature, element, update }
  }

  /** Removes the picked vertices of the selected line or polygon in edit mode (each ring keeps its fewest). */
  deletePickedVertices(): boolean {
    const context = this.state.context
    const picked = this.state.picked

    if (context === null || picked === null) return false

    const feature = context.store.get(picked.feature.id)
    // Picked on another version of the feature: the indices may name other vertices now.
    const paths = feature !== picked.feature ? null : this.state.elements.elementsOf(feature)?.paths

    if (feature === undefined || paths == null) return false

    // From the last, so the indices of those still to remove hold.
    const targets = picked.elements
      .flatMap(each => (each.kind === 'vertex' && paths[each.index] !== undefined ? [paths[each.index]!] : []))
      .sort((first, second) => second.ring - first.ring || second.index - first.index)
    let edited = feature

    for (const path of targets) edited = removeVertex(edited, path) ?? edited

    if (edited === feature) return false

    this.state.picked = null
    this.state.commit([feature], () => context.update([edited]))

    return true
  }

  /**
   * Extrudes what is picked, as E does with the `keyboard` option, as Blender's extrude: faces of a mesh out as one
   * region, edges up, a line to a wall, a polygon's face to a prism. What it made stays picked, with the move gizmo
   * over it. Without `distanceMeters`, half the arrow's length. One `update`, one undo step. Returns false when nothing
   * can be extruded (`canExtrude`), and for a negative distance on a line or a polygon's face.
   */
  extrude(distanceMeters?: number): boolean {
    const context = this.state.context

    if (distanceMeters !== undefined && (!Number.isFinite(distanceMeters) || distanceMeters === 0)) {
      throw new Error(
        `SelectMode.extrude: distanceMeters is ${distanceMeters}; give a finite number of metres other than 0, or leave it out for half the arrow's length.`,
      )
    }

    if (context === null || !this.canExtrude || this.state.drag !== null) return false

    const { feature, elements: picked } = this.state.picked!
    const extrusion = this.extrusionOf(feature, picked)
    const elements = this.state.elements.elementsOf(feature)

    if (extrusion === null || elements === null) return false

    const result = this.extrudedFeature(feature, elements, extrusion, distanceMeters ?? this.defaultExtrusionMeters(feature, picked))

    if (result === null) return false

    const { edited, made } = result

    this.state.commit([feature], () => context.update([edited]))

    const kept = this.keptElements(made)

    this.state.picked = kept.length === 0 ? null : { feature: edited, elements: kept }
    context.changed()

    return true
  }

  /** The feature extruded by `distance`, and the elements it made; null for a negative distance on a wall or a prism. */
  extrudedFeature(feature: DrawFeature, elements: FeatureElements, extrusion: Extrusion, distance: number): ExtrudeResult | null {
    if (extrusion.kind === 'wall') {
      const wall = distance < 0 ? null : this.state.elements.wallOf(feature, distance)

      return wall === null
        ? null
        : { edited: this.state.elements.withMesh(feature, wall.mesh), made: { vertices: [...new Set(wall.top.flat())], edges: wall.top, faces: [] } }
    }

    if (extrusion.kind === 'prism') {
      if (distance < 0) return null

      const edited = this.state.elements.prismOf(feature, distance)

      // A prism has its top first.
      return { edited, made: this.state.elements.faceElementsOf(edited, [0]) }
    }

    if (extrusion.kind === 'faces') {
      const edited = this.state.elements.withMesh(feature, extrudeMeshFaces(elements.mesh!, extrusion.faces, distance))

      return { edited, made: this.state.elements.faceElementsOf(edited, extrusion.faces) }
    }

    const mesh = elements.mesh ?? this.state.elements.meshOfPolygon(feature, elements)
    const extruded = extrudeMeshEdges(mesh, extrusion.edges, [0, 0, distance])

    return {
      edited: this.state.elements.withMesh(feature, extruded.mesh),
      made: { vertices: [...new Set(extruded.edges.flat())], edges: extruded.edges, faces: [] },
    }
  }

  /** What stays picked after an extrusion: the made elements of the element mode's kind. */
  keptElements(made: MadeElements): PickedElement[] {
    if (this.state.element === 'vertex') return made.vertices.map(index => ({ kind: 'vertex', index }))

    if (this.state.element === 'edge') return made.edges.map(([from, to]) => ({ kind: 'edge', from: Math.min(from, to), to: Math.max(from, to) }))

    return made.faces.map(index => ({ kind: 'face', index }))
  }

  /** `extrude()`'s distance: a picked face's half arrow, else half the move gizmo's arrow over what is picked. */
  defaultExtrusionMeters(feature: DrawFeature, picked: readonly PickedElement[]): number {
    if (picked.length === 1 && picked[0]!.kind === 'face') return this.defaultExtrudeMeters(feature, picked[0]!.index)

    const basis = this.state.gizmo.elementGizmoBasis(feature)

    if (basis !== null) return basis.sizeMeters * EXTRUDE_ARROW_SHARE

    const { center, range } = this.state.elements.geometryOf(feature)
    const height = range?.minimumMeters ?? this.state.context!.heights.heightAt(center[0], center[1], this.state.groundFallbackMeters)

    return (
      (this.state.gizmo.basisAt(feature, { center, heightMeters: height, baseMeters: height, onTerrain: range === null })?.sizeMeters ?? 2) *
      EXTRUDE_ARROW_SHARE
    )
  }

  /** Half the arrow's length at a face, or a quarter of the face's side when it cannot be measured on the screen. */
  defaultExtrudeMeters(feature: DrawFeature, face: number): number {
    const arrow = this.state.arrows.arrowOf(feature)

    if (arrow !== null) return arrow.lengthMeters * EXTRUDE_ARROW_SHARE

    const elements = this.state.elements.elementsOf(feature)
    const mesh = elements === null ? null : (elements.mesh ?? { vertices: elements.positions, faces: elements.faces })
    const area = mesh?.faces[face] === undefined ? 0 : meshFaceArea(mesh, face)

    return area > 0 ? Math.sqrt(area) / 4 : 1
  }

  /**
   * Where a press grabs the picked face's push and pull arrow on the screen (for tests and tutorials), or null without
   * a picked face showing one.
   */
  pushPullHandle(): { x: number; y: number } | null {
    const feature = this.state.elements.elementEditedFeature()
    const arrow = feature === null ? null : this.state.arrows.arrowOf(feature)

    if (arrow === null) return null

    const share = arrow.knob ? 0.85 : 0.6

    return { x: arrow.from.x + arrow.along.x * share, y: arrow.from.y + arrow.along.y * share }
  }
}
