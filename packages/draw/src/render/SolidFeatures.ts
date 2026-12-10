import type { MultiPolygon, Polygon, Position } from 'geojson'
import { createFlatMapEmissionNode } from '@earthkit/globe/nodes'
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME } from '@earthkit/globe/rendering'
import { type Earth, type Anchor } from '@earthkit/globe'
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, FrontSide, Group, Line, LineSegments, Mesh, type Object3D } from 'three'
import { uniform, vec4 } from 'three/tsl'
import { LineBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu'

import { distanceMeters, hasAltitude, storedPositions, unwrapLongitudeNear } from '../geometry/positions.js'
import { LocalFrame } from '../localFrame.js'
import { type IndexedMesh, indexMesh, isClosedMesh, isMeshGeometry, meshSharpEdges, meshVolume, openRing } from '../mesh.js'
import type { DrawFeature, DrawStyle } from '../types.js'
import { type RefinableMesh, refineTriangles } from './refineTriangles.js'
import { addFace, geographicPoint, prepareFace, splitEdge } from './solidFaces.js'
import type { GeographicPoint } from './solidTypes.js'
import { TriangleSoup } from './TriangleSoup.js'

export { LocalFrame } from '../localFrame.js'
export { refineTriangles, type RefinableMesh }

/** Edges longer than this are split, and faces wider than this get inner vertices, so solids follow the curve of the Earth. */
const MAXIMUM_EDGE_METERS = 2000
/** At most this many pieces per edge of a line. */
const MAXIMUM_EDGE_PIECES = 64
/** About this many triangles at most per face: wider faces get longer triangles. */
const MAXIMUM_FACE_TRIANGLES = 4096
/** How much longer a preview's triangles may be than a solid's: a rebuild per pointer move stays cheap. */
const PREVIEW_COARSENESS = 4
/** Edges between faces meeting at more than this angle are outlined (so a cylinder's wall shows no seams). */
const EDGE_THRESHOLD_DEGREES = 30

/**
 * Whether a feature is drawn in 3D rather than draped on the terrain: a line string, polygon or multipolygon with an
 * altitude (a third coordinate) on any position. A mesh (`isMeshFeature`) is drawn as a solid from its faces; the others
 * as flat faces or a line at their altitudes, positions without one at the lowest altitude given. Hit testing
 * (`hitFeature`), the gizmo (`transformFrame`) and the selection outline place them the same way.
 *
 * @example
 * ```ts
 * import { isSolidFeature } from '@earthkit/draw'
 * import { createRectangle } from '@earthkit/draw/geometry'
 * isSolidFeature({ ...createRectangle([6.14, 46.2], 20, 30, { heightMeters: 10 }), id: 'box' }) // true
 * ```
 */
export const isSolidFeature = (feature: DrawFeature): boolean => {
  const geometry = feature.geometry

  if (geometry.type === 'Point') return false

  return storedPositions(geometry).some(position => hasAltitude(position))
}

/** The solids of one feature: their anchor and what it holds. */
interface Solid {
  feature: DrawFeature
  style: DrawStyle
  anchor: Anchor
  /** The geometries to dispose with it. */
  owned: Array<{ dispose(): void }>
  /** The shared materials it uses (`acquireMaterials`), released with it. */
  materialKey: string | null
}

/** Materials shared by the solids of one style. */
interface SharedMaterials {
  key: string
  material: MeshStandardNodeMaterial
  edgeMaterial: LineBasicNodeMaterial
  users: number
}

/** Pieces an edge of a line is split into: at most 2 km long, never more than 64. */
const edgePieces = (from: GeographicPoint, to: GeographicPoint): number => {
  return Math.max(1, Math.min(MAXIMUM_EDGE_PIECES, Math.ceil(distanceMeters(from, to) / MAXIMUM_EDGE_METERS)))
}

/**
 * Positions with their long edges split (around a ring, back to the first, when `closed`), longitudes unwrapped near
 * the previous one (from `referenceLongitude`), each with its height.
 */
const densify = (positions: readonly Position[], referenceLongitude: number, heightOf: (position: Position) => number, closed: boolean): GeographicPoint[] => {
  const points: GeographicPoint[] = []
  let previous = referenceLongitude

  for (const position of positions) {
    // Near the previous position, so an edge is never split the long way round (a ring around a pole keeps going east).
    const longitude = unwrapLongitudeNear(position[0]!, previous)

    points.push([longitude, position[1]!, heightOf(position)])
    previous = longitude
  }

  const result: GeographicPoint[] = []
  const edges = closed ? points.length : points.length - 1

  for (let index = 0; index < points.length; index++) {
    const from = points[index]!

    result.push(from)
    if (index >= edges) continue

    const next = points[(index + 1) % points.length]!
    const to: GeographicPoint = [unwrapLongitudeNear(next[0], from[0]), next[1], next[2]]
    const pieces = edgePieces(from, to)

    for (let piece = 1; piece < pieces; piece++) {
      const fraction = piece / pieces

      result.push([from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction, from[2] + (to[2] - from[2]) * fraction])
    }
  }

  return result
}

/** What `buildSolidGeometry` returns. */
export interface SolidGeometry {
  /** The faces, or null for a line drawn as a line. */
  faces: BufferGeometry | null
  /**
   * The outline of the faces, as line segments: a mesh's sharp edges (between faces meeting at more than 30°, and its
   * open borders), or every ring of a polygon at an altitude. Null without faces.
   */
  edges: BufferGeometry | null
  /** A line string at an altitude, or null. */
  line: BufferGeometry | null
  /**
   * True when the faces close a volume, all facing outwards (a closed mesh wound counter-clockwise seen from outside),
   * so they can be drawn on one side. Open faces are seen from both sides.
   */
  closed: boolean
}

/** Options of `buildSolidGeometry`. */
export interface SolidGeometryOptions {
  /**
   * How much longer the triangles may be than the finest that follows the curve of the Earth: 1 for the solid as it
   * stays, more for a preview rebuilt under the pointer (`SolidFeatures.setPreviews` uses 4). Default: 1.
   */
  coarseness?: number
}

/** The edges outlined on a solid's faces, as pairs of positions: a mesh's sharp edges, or every ring's edges. */
const outlineEdges = (geometry: Polygon | MultiPolygon, mesh: IndexedMesh | null): Array<[Position, Position]> => {
  if (mesh !== null) {
    return meshSharpEdges(mesh, EDGE_THRESHOLD_DEGREES).map(([from, to]) => [mesh.vertices[from]!, mesh.vertices[to]!])
  }

  const edges: Array<[Position, Position]> = []

  for (const polygon of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) {
    for (const ring of polygon) {
      const open = openRing(ring)

      for (let index = 0; index < open.length; index++) edges.push([open[index]!, open[(index + 1) % open.length]!])
    }
  }

  return edges
}

/**
 * The geometry of a solid feature, in the local frame: a mesh's faces, a polygon (or each of a multipolygon's) at an
 * altitude as a flat face, or a line string with altitudes as a line. Positions without an altitude stand at
 * `fallbackHeightMeters`.
 *
 * @example
 * ```ts
 * import { createRectangle, LocalFrame } from '@earthkit/draw/geometry'
 * import { buildSolidGeometry } from '@earthkit/draw'
 * const box = { ...createRectangle([6.14, 46.2], 20, 30, { heightMeters: 10 }), id: 'box' }
 * const solid = buildSolidGeometry(box, new LocalFrame(6.14, 46.2, 0))
 * ```
 */
export const buildSolidGeometry = (
  feature: DrawFeature,
  frame: LocalFrame,
  fallbackHeightMeters = 0,
  { coarseness = 1 }: SolidGeometryOptions = {},
): SolidGeometry => {
  const geometry = feature.geometry
  const heightOf = (position: Position) => (hasAltitude(position) ? position[2]! : fallbackHeightMeters)

  if (geometry.type === 'LineString') return buildLineGeometry(geometry.coordinates, frame, heightOf)

  if (geometry.type === 'Point') return { faces: null, edges: null, line: null, closed: false }

  const soup = new TriangleSoup()
  const faces = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
    .map(face => prepareFace(face, frame, heightOf))
    .filter(face => face !== null)
  // Wider faces get longer triangles (about 4096 at most for the widest), all faces the same limit.
  let largestArea = 0

  for (const face of faces) largestArea = Math.max(largestArea, Math.hypot(...face.normal) / 2)

  const maximumEdgeMeters = Math.max(MAXIMUM_EDGE_METERS, Math.sqrt((2 * largestArea) / MAXIMUM_FACE_TRIANGLES)) * Math.max(1, coarseness)

  for (const face of faces) addFace(soup, face, frame, maximumEdgeMeters)

  const mesh = geometry.type === 'MultiPolygon' && isMeshGeometry(geometry) ? indexMesh(geometry) : null
  const outline = buildOutline(outlineEdges(geometry, mesh), frame, heightOf, maximumEdgeMeters)
  let edges: BufferGeometry | null = null

  if (outline.length > 0) {
    edges = new BufferGeometry()
    edges.setAttribute('position', new Float32BufferAttribute(outline, 3))
  }

  // Closed and wound outwards: one side. Wound inwards, or open: both, rather than guess.
  const closed = mesh !== null && isClosedMesh(mesh) && meshVolume(mesh) > 0

  return { faces: soup.positions.length > 0 ? soup.toGeometry() : null, edges, line: null, closed }
}

const buildLineGeometry = (coordinates: Position[], frame: LocalFrame, heightOf: (position: Position) => number): SolidGeometry => {
  const line = densify(coordinates, frame.longitudeDegrees, heightOf, false)
  const lineGeometry = new BufferGeometry()

  lineGeometry.setAttribute(
    'position',
    new Float32BufferAttribute(
      line.flatMap(([longitude, latitude, height]) => frame.toLocal(longitude, latitude, height)),
      3,
    ),
  )

  return { faces: null, edges: null, line: lineGeometry, closed: false }
}

/** The outline as line segment positions, split at the faces' points so it lies on them. */
const buildOutline = (edges: Array<[Position, Position]>, frame: LocalFrame, heightOf: (position: Position) => number, maximumEdgeMeters: number): number[] => {
  const outline: number[] = []

  for (const [fromPosition, toPosition] of edges) {
    const from = geographicPoint(fromPosition, frame, heightOf)
    const to = geographicPoint(toPosition, frame, heightOf)
    const fromLocal = frame.toLocal(...from)
    const toLocal = frame.toLocal(...to)
    let previous = fromLocal

    for (const { local } of [...splitEdge({ from, to, fromLocal, toLocal }, maximumEdgeMeters, frame), { local: toLocal }]) {
      outline.push(...previous, ...local)
      previous = local
    }
  }

  return outline
}

/** The longitude and latitude a feature's anchor stands at (the middle of its extent), and its lowest altitude. */
const anchorPosition = (feature: DrawFeature): [longitude: number, latitude: number, height: number] => {
  const positions = storedPositions(feature.geometry)
  const reference = positions[0]?.[0] ?? 0
  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  let lowest = Infinity

  for (const position of positions) {
    const longitude = unwrapLongitudeNear(position[0]!, reference)

    west = Math.min(west, longitude)
    east = Math.max(east, longitude)
    south = Math.min(south, position[1]!)
    north = Math.max(north, position[1]!)
    if (hasAltitude(position)) lowest = Math.min(lowest, position[2]!)
  }

  return [(west + east) / 2, (south + north) / 2, Number.isFinite(lowest) ? lowest : 0]
}

const sameSolidStyle = (left: DrawStyle, right: DrawStyle): boolean => {
  return (
    left.fillColor === right.fillColor &&
    left.solidOpacity === right.solidOpacity &&
    left.lineColor === right.lineColor &&
    left.lineOpacity === right.lineOpacity
  )
}

/**
 * Draws 3D features as solids in the scene: meshes (prisms, boxes, cylinders, walls, spheres, imported solids) from
 * their faces, and polygons or lines at an altitude. Each feature gets a `Anchor`, so it stays on its spot
 * through the globe-to-map morph; its geometry is built once per change, in the anchor's frame, at the altitudes its
 * positions give.
 *
 * @example
 * ```ts
 * import { SolidFeatures } from '@earthkit/draw'
 * const solids = new SolidFeatures(earth)
 * ```
 */
export class SolidFeatures {
  /** Holds the anchors: add it under the earth (`context.addObject`). */
  readonly object = new Group()
  protected readonly solids = new Map<string, Solid>()
  /** Features being dragged or transformed, shown in 3D while they change (`setPreviews`). */
  protected readonly previews = new Map<string, Solid>()
  protected readonly materials = new Map<string, SharedMaterials>()
  /** Lets go of the translucent pass, held while there is an atmosphere (see `update`). */
  protected releaseTranslucentPass: (() => void) | null = null
  /** Whether see-through faces are on the translucent layer, which needs the pass built into a pipeline. */
  protected onTranslucentLayer = false

  constructor(protected readonly earth: Earth) {
    this.object.name = 'DrawSolids'
  }

  /** Replaces the solids. Unchanged features (same object, same colours) keep theirs. */
  setFeatures(features: Iterable<{ feature: DrawFeature; style: DrawStyle }>): void {
    this.sync(this.solids, features)
  }

  /**
   * Replaces the previews: features changing under the pointer (a drag, a gizmo), drawn as solids alongside the others
   * and rebuilt only when their feature object changes, with coarser triangles (`PREVIEW_COARSENESS`) so a rebuild per
   * pointer move stays cheap. Pass none when the change ends: the feature then gets its full solid from `setFeatures`.
   */
  setPreviews(features: Iterable<{ feature: DrawFeature; style: DrawStyle }>): void {
    this.sync(this.previews, features, PREVIEW_COARSENESS)
  }

  protected sync(solids: Map<string, Solid>, features: Iterable<{ feature: DrawFeature; style: DrawStyle }>, coarseness = 1): void {
    const kept = new Set<string>()

    for (const { feature, style } of features) {
      kept.add(feature.id)
      const existing = solids.get(feature.id)

      if (existing?.feature === feature && sameSolidStyle(existing.style, style)) continue

      // Built before the old one goes, so the shared materials it uses are kept rather than disposed and compiled again.
      solids.set(feature.id, this.createSolid(feature, style, coarseness))
      if (existing !== undefined) this.removeSolid(existing)
    }

    for (const [id, solid] of solids) {
      if (kept.has(id)) continue

      this.removeSolid(solid)
      solids.delete(id)
    }
  }

  get size(): number {
    return this.solids.size
  }

  dispose(): void {
    for (const solid of this.solids.values()) this.removeSolid(solid)

    for (const solid of this.previews.values()) this.removeSolid(solid)

    this.solids.clear()
    this.previews.clear()
    this.object.removeFromParent()
    this.releaseTranslucentPass?.()
    this.releaseTranslucentPass = null
  }

  /**
   * Call once per frame. With an atmosphere, see-through faces go on the translucent layer, drawn after the atmosphere
   * and hazed at their own distance (in the scene, a face crossing the horizon changes shade along it). They move there
   * only once a pipeline runs the translucent pass, and back when none does, so apps composing their own pipeline
   * still see them.
   */
  update(): void {
    const hasAtmosphere = this.earth.atmosphere !== null

    if (hasAtmosphere && this.releaseTranslucentPass === null) this.releaseTranslucentPass = this.earth.renderPasses.retainTranslucentPass()
    else if (!hasAtmosphere && this.releaseTranslucentPass !== null) {
      this.releaseTranslucentPass()
      this.releaseTranslucentPass = null
    }

    const translucent = hasAtmosphere && this.earth.renderPasses.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)

    if (translucent === this.onTranslucentLayer) return

    this.onTranslucentLayer = translucent
    this.object.traverse(object => this.placeOnLayer(object))
    this.earth.requestFrame()
  }

  protected placeOnLayer(object: Object3D): void {
    const mesh = object as Mesh

    if (!mesh.isMesh || !(mesh.material as MeshStandardNodeMaterial).transparent) return

    mesh.layers.set(this.onTranslucentLayer ? TRANSLUCENT_LAYER : 0)
  }

  protected createSolid(feature: DrawFeature, style: DrawStyle, coarseness = 1): Solid {
    const [longitudeDegrees, latitudeDegrees, heightMeters] = anchorPosition(feature)
    const anchor = this.earth.createAnchor([longitudeDegrees, latitudeDegrees, heightMeters])

    this.object.add(anchor)
    const solid: Solid = { feature, style, anchor, owned: [], materialKey: null }
    const add = (object: Object3D, geometry: BufferGeometry) => {
      this.placeOnLayer(object)
      solid.owned.push(geometry)
      anchor.add(object)
    }
    const frame = new LocalFrame(longitudeDegrees, latitudeDegrees, heightMeters)
    const { faces, edges, line, closed } = buildSolidGeometry(feature, frame, heightMeters, { coarseness })
    // Closed solids show their outside only, so transparent faces never blend with the far side; open faces show both.
    const shared = this.acquireMaterials(style, !closed)

    solid.materialKey = shared.key
    if (faces !== null) {
      add(new Mesh(faces, shared.material), faces)
    }

    if (edges !== null) add(new LineSegments(edges, shared.edgeMaterial), edges)

    if (line !== null) add(new Line(line, shared.edgeMaterial), line)

    return solid
  }

  protected removeSolid(solid: Solid): void {
    solid.anchor.dispose()
    for (const owned of solid.owned) owned.dispose()

    if (solid.materialKey !== null) this.releaseMaterials(solid.materialKey)

    solid.materialKey = null
  }

  /**
   * Materials for a style, shared by every solid in it: a solid rebuilt (an edit, a preview following the pointer)
   * reuses them, so WebGPU never compiles a new node material mid-drag. Released with `releaseMaterials`.
   */
  protected acquireMaterials(style: DrawStyle, doubleSided: boolean): SharedMaterials {
    const key = `${style.fillColor}|${style.solidOpacity}|${style.lineColor}|${style.lineOpacity}|${doubleSided ? 2 : 1}`
    let shared = this.materials.get(key)

    if (shared === undefined) {
      const colorNode = vec4(uniform(new Color(style.fillColor)), 1)
      const material = new MeshStandardNodeMaterial({
        side: doubleSided ? DoubleSide : FrontSide,
        transparent: style.solidOpacity < 1,
        opacity: style.solidOpacity,
        depthWrite: style.solidOpacity >= 1,
      })

      material.colorNode = colorNode
      // On the flat map the sun fades out: keep the colour, like the flat terrain.
      material.emissiveNode = createFlatMapEmissionNode(colorNode, this.earth.view)
      const edgeMaterial = new LineBasicNodeMaterial({ color: new Color(style.lineColor), transparent: style.lineOpacity < 1, opacity: style.lineOpacity })

      shared = { key, material, edgeMaterial, users: 0 }
      this.materials.set(key, shared)
    }

    shared.users++

    return shared
  }

  protected releaseMaterials(key: string): void {
    const shared = this.materials.get(key)

    if (shared === undefined || --shared.users > 0) return

    shared.material.dispose()
    shared.edgeMaterial.dispose()
    this.materials.delete(key)
  }
}
