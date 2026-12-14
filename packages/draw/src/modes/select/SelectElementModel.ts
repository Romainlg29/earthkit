import type { MultiPolygon, Position } from 'geojson'

import type { VertexPath } from '../../editing.js'
import { hasAltitude, lowestAltitude, storedPositions } from '../../geometry/positions.js'
import type { LocalPoint } from '../../localFrame.js'
import { type IndexedMesh, indexMesh, isMeshGeometry, meshFromIndexed, meshSharpEdges, prismMesh } from '../../mesh.js'
import { meshFaceTriangles } from '../../meshEditing.js'
import { altitudeRangeOf, featureAxes, featureCenter, WORLD_AXES } from '../../transform.js'
import type { DrawFeature, DrawPointerEvent, GroundHeight, LongitudeLatitude } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { closeIndexedRing, elementFits, elementsOfMesh, elementsOfPath, insideScreenFace, markVisibility, nearestEdge, nearestVertex } from './selectHelpers.js'
import type { ElementScreens, FeatureElements, PickedElement, PointerPixels } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/**
 * The select mode's model of a feature: its elements (vertices, edges, faces), their screen pixels and where they are picked.
 *
 * @internal
 */
export class SelectElementModel {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /** The feature as it is being changed (dragged, transformed), or null when it is not. */
  editedFeature(id: string): DrawFeature | null {
    if (this.state.keyboardTransform?.base.id === id) return this.state.keyboardTransform.feature

    const drag = this.state.drag

    if (drag?.feature.id === id && (this.state.dragging || drag.kind === 'vertex')) return drag.feature

    return null
  }

  /** Whether a feature has edit mode: lines, polygons and meshes (not points, nor flat multipolygons). */
  canEditVertices(feature: DrawFeature): boolean {
    if (!this.state.editVertices) return false

    const type = feature.geometry.type

    return type === 'LineString' || type === 'Polygon' || (type === 'MultiPolygon' && this.state.mode.elementsOf(feature) !== null)
  }

  /** A selected feature in edit mode shows its elements. */
  editsElements(feature: DrawFeature): boolean {
    return this.state.vertexEditing && this.state.mode.canEditVertices(feature)
  }

  /** The vertices and sharp edges of a mesh feature version (see `meshSharpEdges`). */
  outlineOf(feature: DrawFeature): { vertices: Position[]; edges: Array<[number, number]> } {
    let outline = this.state.outlines.get(feature)

    if (outline === undefined) {
      const mesh = feature.geometry.type === 'MultiPolygon' ? indexMesh(feature.geometry) : { vertices: [], faces: [] }

      outline = { vertices: mesh.vertices, edges: meshSharpEdges(mesh) }
      this.state.outlines.set(feature, outline)
    }

    return outline
  }

  /** A selected line or polygon in edit mode picking vertices shows vertex and midpoint handles. */
  showsVertexHandles(feature: DrawFeature): boolean {
    return this.state.element === 'vertex' && feature.geometry.type !== 'MultiPolygon' && this.state.mode.editsElements(feature)
  }

  /** A selected line, polygon or mesh shows the gizmo, unless it is in edit mode. Points move whole. */
  showsGizmo(feature: DrawFeature): boolean {
    if (this.state.mode.editsElements(feature)) return false

    return feature.geometry.type !== 'Point'
  }

  /** The index of a line's or polygon's vertex among its elements (`featureVertices` order), or -1. */
  vertexIndex(feature: DrawFeature, path: VertexPath): number {
    return this.state.mode.elementsOf(feature)?.paths?.findIndex(each => each.ring === path.ring && each.index === path.index) ?? -1
  }

  /** The vertices, edges and faces of some faces of a feature version, to pick them after an edit. */
  faceElementsOf(feature: DrawFeature, faces: readonly number[]): { vertices: number[]; edges: Array<[number, number]>; faces: number[] } {
    const elements = this.state.mode.elementsOf(feature)

    if (elements === null) return { vertices: [], edges: [], faces: [] }

    const edges = [...new Set(faces.flatMap(face => elements.faceEdges[face] ?? []))].map(index => elements.edges[index]!)

    return {
      vertices: this.pickedVertices(
        elements,
        faces.map(index => ({ kind: 'face', index })),
      ),
      edges,
      faces: [...faces],
    }
  }

  /**
   * A line as a wall `heightMeters` tall (one face per segment, as `wallMesh`), standing at its altitudes or on the
   * terrain under it, with its vertices first in their order then their copies on top; and the wall's top edges.
   */
  wallOf(feature: DrawFeature, heightMeters: number): { mesh: IndexedMesh; top: Array<[number, number]> } | null {
    const elements = this.state.mode.elementsOf(feature)

    if (elements === null || feature.geometry.type !== 'LineString') return null

    // As a prism stands: at a vertex's altitude, or on the terrain under it.
    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.state.groundFallbackMeters)
    // A vertex placed again where one already is (a line closing on its start) is that vertex: the wall stays joined.
    const bottom: Position[] = []
    const indexOf = new Map<string, number>()
    const line = elements.positions.map((position, index) => {
      const base: Position = [position[0]!, position[1]!, elements.heights[index] ?? ground(position[0]!, position[1]!)]
      const key = base.join()
      let at = indexOf.get(key)

      if (at === undefined) indexOf.set(key, (at = bottom.push(base) - 1))

      return at
    })
    const count = bottom.length
    const vertices = [...bottom, ...bottom.map((position): Position => [position[0]!, position[1]!, position[2]! + heightMeters])]
    const faces: number[][][] = []
    const top: Array<[number, number]> = []

    for (let index = 0; index + 1 < line.length; index++) {
      const from = line[index]!
      const to = line[index + 1]!

      // A segment of no length (a vertex placed twice in a row) makes no face.
      if (from === to) continue

      faces.push([[from, to, count + to, count + from]])
      top.push([count + from, count + to])
    }

    return faces.length === 0 ? null : { mesh: { vertices, faces }, top }
  }

  /** A polygon as a mesh of its one face, at its altitudes or on the terrain, its vertices in `featureVertices` order. */
  meshOfPolygon(feature: DrawFeature, elements: FeatureElements): IndexedMesh {
    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.state.groundFallbackMeters)

    return {
      vertices: elements.positions.map((position, index): Position => [
        position[0]!,
        position[1]!,
        elements.heights[index] ?? ground(position[0]!, position[1]!),
      ]),
      faces: elements.faces,
    }
  }

  /** The selected feature in edit mode (its stored version), or null. */
  elementEditedFeature(): DrawFeature | null {
    const context = this.state.context

    if (context === null || !this.state.vertexEditing) return null

    for (const id of this.state.selection) {
      const feature = context.store.get(id)

      if (feature !== undefined && this.state.mode.editsElements(feature)) return feature
    }

    return null
  }

  /** The elements of a feature version (computed once), or null when it has none to edit (a point, flat polygons). */
  elementsOf(feature: DrawFeature): FeatureElements | null {
    const cached = this.state.elementsCache.get(feature)

    if (cached !== undefined) return cached

    const geometry = feature.geometry
    let elements: FeatureElements | null = null

    if (geometry.type === 'MultiPolygon') {
      if (isMeshGeometry(geometry)) elements = elementsOfMesh(indexMesh(geometry))
    } else if (geometry.type === 'LineString' || geometry.type === 'Polygon') elements = elementsOfPath(feature, geometry.type === 'Polygon')

    this.state.elementsCache.set(feature, elements)

    return elements
  }

  /** A feature version with a new mesh, its elements known (so indices picked on the mesh hold). */
  withMesh(feature: DrawFeature, mesh: IndexedMesh): DrawFeature {
    const base = this.state.mode.elementsOf(feature)
    const sameFaces = base?.mesh != null && base.mesh.faces === mesh.faces && feature.geometry.type === 'MultiPolygon'
    let geometry: MultiPolygon

    if (sameFaces) {
      // A move: faces whose vertices all stayed keep their coordinates (features are never changed in place).
      const baseVertices = base.mesh!.vertices
      const baseCoordinates = (feature.geometry as MultiPolygon).coordinates

      geometry = {
        type: 'MultiPolygon',
        coordinates: mesh.faces.map((face, faceIndex) =>
          face.every(ring => ring.every(index => mesh.vertices[index] === baseVertices[index]))
            ? baseCoordinates[faceIndex]!
            : face.map(ring => closeIndexedRing(mesh.vertices, ring)),
        ),
      }
    } else geometry = meshFromIndexed(mesh)

    const edited: DrawFeature = { ...feature, geometry }
    const elements = elementsOfMesh(mesh, sameFaces ? base : null)

    if (sameFaces) elements.origin = { feature, elements: base }

    this.state.elementsCache.set(edited, elements)

    return edited
  }

  /** A polygon as a prism `heightMeters` tall, standing at its altitudes or on the terrain under it. */
  prismOf(feature: DrawFeature, heightMeters: number): DrawFeature {
    if (feature.geometry.type !== 'Polygon') return feature

    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.state.groundFallbackMeters)

    return {
      ...feature,
      geometry: prismMesh(feature.geometry.coordinates, position => (hasAltitude(position) ? position[2]! : ground(position[0]!, position[1]!)), heightMeters),
    }
  }

  /** Screen pixels of a feature version's elements for the current view (kept while it stays), and what can be picked. */
  screensOf(feature: DrawFeature, elements: FeatureElements): ElementScreens {
    const view = this.state.context!.viewVersion?.()
    const cached = this.state.elementScreens.get(feature)

    if (cached !== undefined && view !== undefined && cached.view === view) return cached

    const { x, y } = this.projectElements(elements, view)
    const screens: ElementScreens = {
      view,
      x,
      y,
      visible: new Uint8Array(elements.positions.length),
      frontFaces: new Uint8Array(elements.faces.length),
      visibleEdges: new Uint8Array(elements.edges.length),
    }

    markVisibility(elements, screens)

    if (view !== undefined) this.state.elementScreens.set(feature, screens)

    return screens
  }

  /** The screen pixels of each vertex (NaN where hidden). In a drag's step, those of the stored version are reused. */
  projectElements(elements: FeatureElements, view: number | undefined): { x: Float64Array; y: Float64Array } {
    const context = this.state.context!
    const count = elements.positions.length
    const origin = elements.origin
    const originScreens = origin === undefined ? undefined : this.state.elementScreens.get(origin.feature)
    const reuse = originScreens !== undefined && origin!.elements.positions.length === count && view !== undefined && originScreens.view === view
    const x = reuse ? originScreens.x.slice() : new Float64Array(count)
    const y = reuse ? originScreens.y.slice() : new Float64Array(count)

    for (let index = 0; index < count; index++) {
      const position = elements.positions[index]!

      if (reuse && position === origin!.elements.positions[index]) continue

      const height = elements.heights[index]!
      const screen =
        height === null
          ? context.project([position[0]!, position[1]!], this.state.groundFallbackMeters)
          : context.projectAtHeight([position[0]!, position[1]!], height)

      x[index] = screen?.x ?? Number.NaN
      y[index] = screen?.y ?? Number.NaN
    }

    return { x, y }
  }

  /**
   * The element of a feature in edit mode under a press, of the current element mode: the nearest vertex or edge within
   * reach (10 px with a mouse, 22 with a finger), or the face under it nearest the camera. Only those turned to the
   * camera on a closed mesh.
   */
  elementAt(event: DrawPointerEvent, feature: DrawFeature): PickedElement | null {
    const elements = this.state.mode.elementsOf(feature)

    if (elements === null) return null

    const screens = this.state.mode.screensOf(feature, elements)
    const reach = hitTolerancePixels(event.pointerType)

    if (this.state.element === 'vertex') return nearestVertex(screens, event.screen, reach)

    if (this.state.element === 'edge') return nearestEdge(elements, screens, event.screen, reach)

    return this.frontmostFace(elements, screens, event.screen)
  }

  /** The face under the pointer in front of the others (a hollow shape): the one whose middle is nearest the camera wins. */
  frontmostFace(elements: FeatureElements, screens: ElementScreens, pointer: PointerPixels): PickedElement | null {
    let best = -1
    let bestDepth = Infinity

    for (let faceIndex = 0; faceIndex < elements.faces.length; faceIndex++) {
      const face = elements.faces[faceIndex]!

      if (screens.frontFaces[faceIndex] !== 1 || !insideScreenFace(face, screens, pointer.xPixels, pointer.yPixels)) continue

      const depth = this.faceDepth(elements, face)

      if (best < 0 || depth < bestDepth) {
        best = faceIndex
        bestDepth = depth
      }
    }

    return best < 0 ? null : { kind: 'face', index: best }
  }

  /** How far in front of the camera a face's middle is, or 0 without a depth to read. */
  faceDepth(elements: FeatureElements, face: readonly number[][]): number {
    const depthAtHeight = this.state.context!.depthAtHeight

    if (depthAtHeight === undefined) return 0

    const indices = face[0]!
    let longitude = 0
    let latitude = 0
    let height = 0

    for (const index of indices) {
      const position = elements.positions[index]!

      longitude += position[0]! / indices.length
      latitude += position[1]! / indices.length
      height += (elements.heights[index] ?? this.state.groundFallbackMeters) / indices.length
    }

    return depthAtHeight([longitude, latitude], height) ?? 0
  }

  /** The vertex indices of some elements, each once (none for elements the version does not have). */
  pickedVertices(elements: FeatureElements, picked: readonly PickedElement[]): number[] {
    return [...new Set(picked.flatMap(element => (elementFits(elements, element) ? this.elementVertices(elements, element) : [])))]
  }

  /** The vertex indices of an element. */
  elementVertices(elements: FeatureElements, element: PickedElement): number[] {
    if (element.kind === 'vertex') return [element.index]

    if (element.kind === 'edge') return [element.from, element.to]

    return [...new Set((elements.faces[element.index] ?? []).flat())]
  }

  /** The triangles of a face of a feature version, computed once. */
  trianglesOf(feature: DrawFeature, elements: FeatureElements, face: number): Array<[number, number, number]> {
    let faces = this.state.faceTriangles.get(feature)

    if (faces === undefined) this.state.faceTriangles.set(feature, (faces = new Map<number, Array<[number, number, number]>>()))

    let triangles = faces.get(face)

    if (triangles === undefined) {
      const mesh = elements.mesh ?? { vertices: elements.positions.map(position => [position[0]!, position[1]!, position[2] ?? 0]), faces: elements.faces }

      triangles = meshFaceTriangles(mesh, face)
      faces.set(face, triangles)
    }

    return triangles
  }

  /** The axes of the gizmo on a feature version: east, north and up, or its own (computed once per version). */
  axesOf(feature: DrawFeature): readonly [LocalPoint, LocalPoint, LocalPoint] {
    if (this.state.space === 'world') return WORLD_AXES

    let axes = this.state.localAxes.get(feature)

    if (axes === undefined) {
      axes = featureAxes(feature)
      this.state.localAxes.set(feature, axes)
    }

    return axes
  }

  /** The center, altitudes and terrain sampler of a feature version, computed once. */
  geometryOf(feature: DrawFeature): {
    center: LongitudeLatitude
    range: { minimumMeters: number; maximumMeters: number } | null
    ground: GroundHeight | null
  } {
    let geometry = this.state.featureGeometry.get(feature)

    if (geometry === undefined) {
      geometry = { center: featureCenter(feature), range: altitudeRangeOf(feature), ground: null }
      this.state.featureGeometry.set(feature, geometry)
    }

    return geometry
  }

  /**
   * The terrain under a feature version's positions that have no altitude, sampled once (at the first drag that needs
   * it, as loaded then) and reused for every move of every drag: positions not sampled stand at `fallbackMeters`.
   */
  groundOf(feature: DrawFeature, fallbackMeters: number): GroundHeight {
    const geometry = this.geometryOf(feature)

    if (geometry.ground !== null) return geometry.ground

    const heights = this.state.context!.heights
    let sampled: Map<number, Map<number, number>> | null = null
    const ground: GroundHeight = (longitude, latitude) => {
      if (sampled === null) {
        sampled = new Map()
        for (const position of storedPositions(feature.geometry)) {
          if (hasAltitude(position)) continue

          let row = sampled.get(position[0]!)

          if (row === undefined) sampled.set(position[0]!, (row = new Map<number, number>()))

          if (!row.has(position[1]!)) row.set(position[1]!, heights.heightAt(position[0]!, position[1]!, fallbackMeters, { immediate: true }))
        }
      }

      return sampled.get(longitude)?.get(latitude) ?? fallbackMeters
    }

    geometry.ground = ground

    return ground
  }
}
