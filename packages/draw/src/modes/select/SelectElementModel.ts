import type { MultiPolygon, Position } from 'geojson'

import { featureVertices, type VertexPath } from '../../editing.js'
import { distanceToSegment, hasAltitude, lowestAltitude, storedPositions } from '../../geometry/positions.js'
import type { LocalPoint } from '../../localFrame.js'
import { type IndexedMesh, indexMesh, isMeshGeometry, meshFromIndexed, meshSharpEdges, prismMesh } from '../../mesh.js'
import { meshFaceTriangles } from '../../meshEditing.js'
import { altitudeRangeOf, featureAxes, featureCenter, WORLD_AXES } from '../../transform.js'
import type { DrawFeature, DrawPointerEvent, GroundHeight, LongitudeLatitude } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { SelectHitTesting } from './SelectHitTesting.js'
import { closeIndexedRing, elementFits, elementsOfMesh, insideScreenFace } from './selectHelpers.js'
import type { ElementScreens, FeatureElements, PickedElement } from './selectShared.js'

/**
 * The select mode's model of a feature: its elements (vertices, edges, faces), their screen pixels and where they are picked.
 *
 * @internal
 */
export abstract class SelectElementModel extends SelectHitTesting {
  /** The feature as it is being changed (dragged, transformed), or null when it is not. */
  protected editedFeature(id: string): DrawFeature | null {
    if (this.keyboardTransform?.base.id === id) return this.keyboardTransform.feature

    const drag = this.drag

    if (drag?.feature.id === id && (this.dragging || drag.kind === 'vertex')) return drag.feature

    return null
  }

  /** Whether a feature has edit mode: lines, polygons and meshes (not points, nor flat multipolygons). */
  protected canEditVertices(feature: DrawFeature): boolean {
    if (!this.editVertices) return false

    const type = feature.geometry.type

    return type === 'LineString' || type === 'Polygon' || (type === 'MultiPolygon' && this.elementsOf(feature) !== null)
  }

  /** A selected feature in edit mode shows its elements. */
  protected editsElements(feature: DrawFeature): boolean {
    return this.vertexEditing && this.canEditVertices(feature)
  }

  /** The vertices and sharp edges of a mesh feature version (see `meshSharpEdges`). */
  protected outlineOf(feature: DrawFeature): { vertices: Position[]; edges: Array<[number, number]> } {
    let outline = this.outlines.get(feature)

    if (outline === undefined) {
      const mesh = feature.geometry.type === 'MultiPolygon' ? indexMesh(feature.geometry) : { vertices: [], faces: [] }

      outline = { vertices: mesh.vertices, edges: meshSharpEdges(mesh) }
      this.outlines.set(feature, outline)
    }

    return outline
  }

  /** A selected line or polygon in edit mode picking vertices shows vertex and midpoint handles. */
  protected override showsVertexHandles(feature: DrawFeature): boolean {
    return this.element === 'vertex' && feature.geometry.type !== 'MultiPolygon' && this.editsElements(feature)
  }

  /** A selected line, polygon or mesh shows the gizmo, unless it is in edit mode. Points move whole. */
  protected showsGizmo(feature: DrawFeature): boolean {
    if (this.editsElements(feature)) return false

    return feature.geometry.type !== 'Point'
  }

  /** The index of a line's or polygon's vertex among its elements (`featureVertices` order), or -1. */
  protected vertexIndex(feature: DrawFeature, path: VertexPath): number {
    return this.elementsOf(feature)?.paths?.findIndex(each => each.ring === path.ring && each.index === path.index) ?? -1
  }

  /** The vertices, edges and faces of some faces of a feature version, to pick them after an edit. */
  protected faceElementsOf(feature: DrawFeature, faces: readonly number[]): { vertices: number[]; edges: Array<[number, number]>; faces: number[] } {
    const elements = this.elementsOf(feature)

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
  protected wallOf(feature: DrawFeature, heightMeters: number): { mesh: IndexedMesh; top: Array<[number, number]> } | null {
    const elements = this.elementsOf(feature)

    if (elements === null || feature.geometry.type !== 'LineString') return null

    // As a prism stands: at a vertex's altitude, or on the terrain under it.
    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.groundFallbackMeters)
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
      const a = line[index]!
      const b = line[index + 1]!

      // A segment of no length (a vertex placed twice in a row) makes no face.
      if (a === b) continue

      faces.push([[a, b, count + b, count + a]])
      top.push([count + a, count + b])
    }

    return faces.length === 0 ? null : { mesh: { vertices, faces }, top }
  }

  /** A polygon as a mesh of its one face, at its altitudes or on the terrain, its vertices in `featureVertices` order. */
  protected meshOfPolygon(feature: DrawFeature, elements: FeatureElements): IndexedMesh {
    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.groundFallbackMeters)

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
  protected elementEditedFeature(): DrawFeature | null {
    const context = this.context

    if (context === null || !this.vertexEditing) return null

    for (const id of this.selection) {
      const feature = context.store.get(id)

      if (feature !== undefined && this.editsElements(feature)) return feature
    }

    return null
  }

  /** The elements of a feature version (computed once), or null when it has none to edit (a point, flat polygons). */
  protected elementsOf(feature: DrawFeature): FeatureElements | null {
    const cached = this.elementsCache.get(feature)

    if (cached !== undefined) return cached

    let elements: FeatureElements | null = null
    const geometry = feature.geometry

    if (geometry.type === 'MultiPolygon') {
      if (isMeshGeometry(geometry)) elements = elementsOfMesh(indexMesh(geometry))
    } else if (geometry.type === 'LineString' || geometry.type === 'Polygon') {
      const vertices = featureVertices(feature)
      const rings: number[][] = []

      vertices.forEach((vertex, index) => (rings[vertex.path.ring] ??= []).push(index))
      const edges: Array<[number, number]> = []

      for (const ring of rings) {
        const count = geometry.type === 'Polygon' ? ring.length : ring.length - 1

        for (let index = 0; index < count; index++) edges.push([ring[index]!, ring[(index + 1) % ring.length]!])
      }

      elements = {
        positions: vertices.map(vertex => vertex.position),
        heights: vertices.map(vertex => (vertex.position.length > 2 && Number.isFinite(vertex.position[2]) ? vertex.position[2]! : null)),
        edges,
        faces: geometry.type === 'Polygon' ? [rings] : [],
        closed: false,
        mesh: null,
        paths: vertices.map(vertex => vertex.path),
        faceEdges: geometry.type === 'Polygon' ? [edges.map((_, index) => index)] : [],
      }
    }

    this.elementsCache.set(feature, elements)

    return elements
  }

  /** A feature version with a new mesh, its elements known (so indices picked on the mesh hold). */
  protected withMesh(feature: DrawFeature, mesh: IndexedMesh): DrawFeature {
    const base = this.elementsOf(feature)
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

    this.elementsCache.set(edited, elements)

    return edited
  }

  /** A polygon as a prism `heightMeters` tall, standing at its altitudes or on the terrain under it. */
  protected prismOf(feature: DrawFeature, heightMeters: number): DrawFeature {
    if (feature.geometry.type !== 'Polygon') return feature

    const ground = this.groundOf(feature, lowestAltitude(feature.geometry) ?? this.groundFallbackMeters)

    return {
      ...feature,
      geometry: prismMesh(feature.geometry.coordinates, position => (hasAltitude(position) ? position[2]! : ground(position[0]!, position[1]!)), heightMeters),
    }
  }

  /** Screen pixels of a feature version's elements for the current view (kept while it stays), and what can be picked. */
  protected screensOf(feature: DrawFeature, elements: FeatureElements): ElementScreens {
    const context = this.context!
    const view = context.viewVersion?.()
    const cached = this.elementScreens.get(feature)

    if (cached !== undefined && view !== undefined && cached.view === view) return cached

    const count = elements.positions.length
    // A drag's step: the stored version's pixels for this view, only the moved vertices projected again.
    const origin = elements.origin
    const originScreens = origin === undefined ? undefined : this.elementScreens.get(origin.feature)
    const reuse = originScreens !== undefined && origin!.elements.positions.length === count && view !== undefined && originScreens.view === view
    const x = reuse ? originScreens.x.slice() : new Float64Array(count)
    const y = reuse ? originScreens.y.slice() : new Float64Array(count)

    for (let index = 0; index < count; index++) {
      const position = elements.positions[index]!

      if (reuse && position === origin!.elements.positions[index]) continue

      const height = elements.heights[index]!
      const screen =
        height === null
          ? context.project([position[0]!, position[1]!], this.groundFallbackMeters)
          : context.projectAtHeight([position[0]!, position[1]!], height)

      x[index] = screen?.x ?? Number.NaN
      y[index] = screen?.y ?? Number.NaN
    }

    const frontFaces = new Uint8Array(elements.faces.length)
    const visible = new Uint8Array(count)
    const visibleEdges = new Uint8Array(elements.edges.length)

    elements.faces.forEach((face, faceIndex) => {
      // Counter-clockwise seen from outside is clockwise on the screen (y down): a negative area.
      const ring = face[0] ?? []
      let area = 0

      for (let index = 0; index < ring.length; index++) {
        const a = ring[index]!
        const b = ring[(index + 1) % ring.length]!

        area += x[a]! * y[b]! - x[b]! * y[a]!
      }

      if (!elements.closed || area < 0) {
        frontFaces[faceIndex] = 1
        if (elements.closed) {
          for (const each of face) for (const index of each) visible[index] = 1

          for (const edge of elements.faceEdges[faceIndex] ?? []) visibleEdges[edge] = 1
        }
      }
    })
    if (!elements.closed) {
      visible.fill(1)
      visibleEdges.fill(1)
    }

    const screens: ElementScreens = { view, x, y, visible, frontFaces, visibleEdges }

    if (view !== undefined) this.elementScreens.set(feature, screens)

    return screens
  }

  /**
   * The element of a feature in edit mode under a press, of the current element mode: the nearest vertex or edge within
   * reach (10 px with a mouse, 22 with a finger), or the face under it nearest the camera. Only those turned to the
   * camera on a closed mesh.
   */
  protected elementAt(event: DrawPointerEvent, feature: DrawFeature): PickedElement | null {
    const elements = this.elementsOf(feature)

    if (elements === null) return null

    const { x, y, visible, frontFaces, visibleEdges } = this.screensOf(feature, elements)
    const pointerX = event.screen.xPixels
    const pointerY = event.screen.yPixels
    const reach = hitTolerancePixels(event.pointerType)

    if (this.element === 'vertex') {
      let best = -1
      let bestDistance = reach

      for (let index = 0; index < x.length; index++) {
        if (visible[index] !== 1) continue

        const distance = Math.hypot(x[index]! - pointerX, y[index]! - pointerY)

        if (distance <= bestDistance) {
          best = index
          bestDistance = distance
        }
      }

      return best < 0 ? null : { kind: 'vertex', index: best }
    }

    if (this.element === 'edge') {
      let best: [number, number] | null = null
      let bestDistance = reach

      for (let edgeIndex = 0; edgeIndex < elements.edges.length; edgeIndex++) {
        if (visibleEdges[edgeIndex] !== 1) continue

        const edge = elements.edges[edgeIndex]!
        const [a, b] = edge
        const distance = distanceToSegment(pointerX, pointerY, x[a]!, y[a]!, x[b]!, y[b]!)

        if (distance <= bestDistance) {
          best = edge
          bestDistance = distance
        }
      }

      return best === null ? null : { kind: 'edge', from: best[0], to: best[1] }
    }

    // Faces in front of each other (a hollow shape): the one whose middle is nearest the camera wins.
    let best = -1
    let bestDepth = Infinity
    const depthAtHeight = this.context!.depthAtHeight

    elements.faces.forEach((face, faceIndex) => {
      if (frontFaces[faceIndex] !== 1 || !insideScreenFace(face, x, y, pointerX, pointerY)) return

      let depth = 0

      if (depthAtHeight !== undefined) {
        const indices = face[0]!
        let longitude = 0
        let latitude = 0
        let height = 0

        for (const index of indices) {
          const position = elements.positions[index]!

          longitude += position[0]! / indices.length
          latitude += position[1]! / indices.length
          height += (elements.heights[index] ?? this.groundFallbackMeters) / indices.length
        }

        depth = depthAtHeight([longitude, latitude], height) ?? 0
      }

      if (best < 0 || depth < bestDepth) {
        best = faceIndex
        bestDepth = depth
      }
    })

    return best < 0 ? null : { kind: 'face', index: best }
  }

  /** The vertex indices of some elements, each once (none for elements the version does not have). */
  protected pickedVertices(elements: FeatureElements, picked: readonly PickedElement[]): number[] {
    return [...new Set(picked.flatMap(element => (elementFits(elements, element) ? this.elementVertices(elements, element) : [])))]
  }

  /** The vertex indices of an element. */
  protected elementVertices(elements: FeatureElements, element: PickedElement): number[] {
    if (element.kind === 'vertex') return [element.index]

    if (element.kind === 'edge') return [element.from, element.to]

    return [...new Set((elements.faces[element.index] ?? []).flat())]
  }

  /** The triangles of a face of a feature version, computed once. */
  protected trianglesOf(feature: DrawFeature, elements: FeatureElements, face: number): Array<[number, number, number]> {
    let faces = this.faceTriangles.get(feature)

    if (faces === undefined) this.faceTriangles.set(feature, (faces = new Map()))

    let triangles = faces.get(face)

    if (triangles === undefined) {
      const mesh = elements.mesh ?? { vertices: elements.positions.map(position => [position[0]!, position[1]!, position[2] ?? 0]), faces: elements.faces }

      triangles = meshFaceTriangles(mesh, face)
      faces.set(face, triangles)
    }

    return triangles
  }

  /** The axes of the gizmo on a feature version: east, north and up, or its own (computed once per version). */
  protected axesOf(feature: DrawFeature): readonly [LocalPoint, LocalPoint, LocalPoint] {
    if (this.space === 'world') return WORLD_AXES

    let axes = this.localAxes.get(feature)

    if (axes === undefined) {
      axes = featureAxes(feature)
      this.localAxes.set(feature, axes)
    }

    return axes
  }

  /** The center, altitudes and terrain sampler of a feature version, computed once. */
  protected geometryOf(feature: DrawFeature): {
    center: LongitudeLatitude
    range: { minimumMeters: number; maximumMeters: number } | null
    ground: GroundHeight | null
  } {
    let geometry = this.featureGeometry.get(feature)

    if (geometry === undefined) {
      geometry = { center: featureCenter(feature), range: altitudeRangeOf(feature), ground: null }
      this.featureGeometry.set(feature, geometry)
    }

    return geometry
  }

  /**
   * The terrain under a feature version's positions that have no altitude, sampled once (at the first drag that needs
   * it, as loaded then) and reused for every move of every drag: positions not sampled stand at `fallbackMeters`.
   */
  protected groundOf(feature: DrawFeature, fallbackMeters: number): GroundHeight {
    const geometry = this.geometryOf(feature)

    if (geometry.ground !== null) return geometry.ground

    const heights = this.context!.heights
    let sampled: Map<number, Map<number, number>> | null = null
    const ground: GroundHeight = (longitude, latitude) => {
      if (sampled === null) {
        sampled = new Map()
        for (const position of storedPositions(feature.geometry)) {
          if (hasAltitude(position)) continue

          let row = sampled.get(position[0]!)

          if (row === undefined) sampled.set(position[0]!, (row = new Map()))

          if (!row.has(position[1]!)) row.set(position[1]!, heights.heightAt(position[0]!, position[1]!, fallbackMeters, { immediate: true }))
        }
      }

      return sampled.get(longitude)?.get(latitude) ?? fallbackMeters
    }

    geometry.ground = ground

    return ground
  }
}
