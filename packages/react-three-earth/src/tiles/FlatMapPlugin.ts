import type { Tile } from '3d-tiles-renderer'
import { BufferAttribute, BufferGeometry, InstancedBufferGeometry, Matrix3, Matrix4, Mesh, Vector2, type Intersection, type Material, type Object3D, type Raycaster } from 'three'
import { attribute, diffuseColor, output, float, instanceIndex, mat3, mix, normalGeometry, positionGeometry, smoothstep, transformNormalToView, uniform, vec3, vec4 } from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

import type { ViewMorph } from '../view/ViewMorph.js'
import { getTerrainMaterialBase, setTerrainMaterialBase } from './terrainMaterialSlots.js'
import { setBaseOutputNode } from './wrapFadeNodeMaterial.js'
import { earthCenteredToGeodetic, type GeodeticRadians } from '../core/geodesy.js'
import {
  latitudeToMercatorY,
  longitudeToMercatorX,
  mercatorScaleFactor,
  unwrapLongitude,
  wrapMercatorXNear,
  WEB_MERCATOR_HALF_EXTENT_METERS,
} from '../view/webMercator.js'
import { TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SURFACE_ATTRIBUTE, writeTerrainSurface } from './terrainSurface.js'
import type { GeographicBoundsRadians, TerrainEditSet } from '../core/terrainEdits.js'
import { applyTerrainEdits, forgetTileScene, rememberTileScene, TERRAIN_SOURCE_POSITION_ATTRIBUTE, type HeightRangeMeters } from './terrainEditApplication.js'
import { forgetTerrainHeightGrid } from './terrainHeights.js'

/** Name of the vertex attribute holding each vertex's flat-map position, relative to the mesh's flat centre. */
export const FLAT_POSITION_ATTRIBUTE = 'positionFlat'
/**
 * Name of the vertex attribute holding each vertex's height as a vector in the mesh's frame: from the ellipsoid
 * straight up to the vertex (the ellipsoid normal times the height). Exaggeration adds it again, scaled.
 */
export const HEIGHT_OFFSET_ATTRIBUTE = 'heightOffset'

const FLAT_STATE = Symbol('FLAT_STATE')

/** Per-mesh morph state, read by the shared shader uniforms when the mesh is drawn. */
interface FlatMeshState {
  /** The mesh's centre in flat coordinates (Web Mercator metres): `positionFlat` is relative to it. */
  centerXMeters: number
  centerYMeters: number
  centerZMeters: number
  /** Takes the mesh's own (globe) vertex positions into its flat frame. Identity on the globe. */
  readonly globeToFlat: Matrix4
  morph: number
  flatMapLuminance: number
  /** World copies drawn as instances: instance 0 is this many world widths from the mesh's own frame. */
  firstWorldCopyOffset: number
  /** The mesh's flat centre minus the anchor's, in Web Mercator metres: where the unroll front reaches it. */
  centerFromAnchorXMeters: number
  centerFromAnchorYMeters: number
  /** Whether `matrixWorld` holds the flat frame: only between `onBeforeRender` and `onAfterRender`. */
  flattened: boolean
  /** The terrain's exaggeration, for this draw. */
  exaggeration: number
}

type FlatMesh = Mesh & { [FLAT_STATE]?: FlatMeshState }

function getState(object: Object3D): FlatMeshState | undefined {
  return (object as FlatMesh)[FLAT_STATE]
}

const identityMatrix = new Matrix4()
const globeToFlatUniform = uniform(new Matrix4()).onObjectUpdate(({ object }, self) => {
  const state = object === null ? undefined : getState(object)
  self.value = state?.globeToFlat ?? identityMatrix
})
const morphUniform = uniform(0).onObjectUpdate(({ object }) => (object === null ? 0 : (getState(object)?.morph ?? 0)))
const firstWorldCopyOffsetUniform = uniform(0).onObjectUpdate(({ object }) => (object === null ? 0 : (getState(object)?.firstWorldCopyOffset ?? 0)))
const centerFromAnchorUniform = uniform(new Vector2()).onObjectUpdate(({ object }, self) => {
  const state = object === null ? undefined : getState(object)
  self.value.set(state?.centerFromAnchorXMeters ?? 0, state?.centerFromAnchorYMeters ?? 0)
})
const flatMapLuminanceUniform = uniform(1).onObjectUpdate(({ object }) => (object === null ? 1 : (getState(object)?.flatMapLuminance ?? 1)))
/** Exaggeration minus one: 0 leaves every position exactly as loaded. */
const exaggerationLiftUniform = uniform(0).onObjectUpdate(({ object }) => (object === null ? 0 : (getState(object)?.exaggeration ?? 1) - 1))
const flatCenterHeightUniform = uniform(0).onObjectUpdate(({ object }) => (object === null ? 0 : (getState(object)?.centerZMeters ?? 0)))

/**
 * The vertex position, morphed. On the globe the mesh is drawn with its own matrix and `morph` is 0, so the
 * result is the geometry's position exactly (mix with weight 0). Otherwise the mesh is drawn with its flat
 * frame's matrix and the globe position is brought into that frame first.
 */
const worldCopyOffset = vec3(float(instanceIndex).add(firstWorldCopyOffsetUniform).mul(2 * WEB_MERCATOR_HALF_EXTENT_METERS), 0, 0)
const flatPosition = attribute(FLAT_POSITION_ATTRIBUTE, 'vec3')

/**
 * The unroll: the map opens from the anchor outwards, like a sheet peeling off the globe, and rolls back up
 * from its edges. Each vertex morphs once the front (at `morph` times the reach) passes its distance from
 * the anchor.
 */
const UNROLL_FRONT_WIDTH = 0.35
const UNROLL_REACH_METERS = 1.5 * WEB_MERCATOR_HALF_EXTENT_METERS
const distanceFromAnchorMeters = flatPosition.xy.add(centerFromAnchorUniform).length()
const distanceFromAnchor = distanceFromAnchorMeters.div(UNROLL_REACH_METERS).min(1)
const localMorph = smoothstep(0, 1, morphUniform.mul(1 + UNROLL_FRONT_WIDTH).sub(distanceFromAnchor).div(UNROLL_FRONT_WIDTH))
/** 1 on the crest of the front, 0 away from it. */
const unrollCrest = localMorph.mul(float(1).sub(localMorph)).mul(4)
/** The crest lifts off the map, more the farther it has travelled. */
const crestLift = vec3(0, 0, unrollCrest.mul(unrollCrest).mul(distanceFromAnchorMeters).mul(0.03))
/**
 * A position morphed between the globe and the flat map, as the terrain's: `globePosition` in the mesh's own frame,
 * `flatMapPosition` in Web Mercator metres from the mesh's flat centre. For meshes set up with `enableFlatMorph`
 * (their `positionFlat` attribute decides where the unroll front reaches them).
 */
export function morphPosition(globePosition: Node<'vec3'>, flatMapPosition: Node<'vec3'>): Node<'vec3'> {
  return mix(globeToFlatUniform.mul(vec4(globePosition, 1)).xyz, flatMapPosition.add(worldCopyOffset), localMorph).add(crestLift) as unknown as Node<'vec3'>
}
/**
 * Exaggeration: on the globe, the height vector added again, scaled (0 times it at 1: the position bit for bit); on the
 * map, the flat height (already scaled by Mercator's factor) likewise.
 */
const exaggeratedGlobePosition = positionGeometry.add(attribute(HEIGHT_OFFSET_ATTRIBUTE, 'vec3').mul(exaggerationLiftUniform))
const exaggeratedFlatPosition = flatPosition.add(vec3(0, 0, flatPosition.z.add(flatCenterHeightUniform).mul(exaggerationLiftUniform)))
const morphedPosition = morphPosition(exaggeratedGlobePosition as unknown as Node<'vec3'>, exaggeratedFlatPosition as unknown as Node<'vec3'>)
/** 0 where a mesh set up with `enableFlatMorph` is still on the globe, 1 where it lies on the flat map. */
export const flatMorphFactor = localMorph
/**
 * 0 where the terrain is on the globe, 1 where it lies unrolled on the flat map, between the two while the unroll front
 * passes, per vertex. The flat map shows the terrain's colour unlit, so a terrain shading (`registerTerrainShading`)
 * can fade to a colour meant to be seen flat: `mix(globeColor, mapColor, terrainFlatMorph)`.
 */
export const terrainFlatMorph: Node<'float'> = localMorph as unknown as Node<'float'>
/** Takes a direction of the mesh's own (globe) frame into its flat frame: the identity on the globe. */
export const globeToFlatMatrix = globeToFlatUniform
/** `ViewMorph.flatMapLuminance` for the mesh being drawn. */
export const flatMapLuminanceNode = flatMapLuminanceUniform

/**
 * The normal, turned with the geometry into the flat frame, so shading stays continuous when the morph
 * starts (the mesh is then drawn with the flat frame's matrix). On the map itself sunlight is faded out.
 */
// Unrolled ground faces straight up the map (flat +z), so it is not lit as if still curved round the globe.
const morphedNormal = transformNormalToView(mix(mat3(globeToFlatUniform).mul(normalGeometry).normalize(), vec3(0, 0, 1), localMorph).normalize())

/** A thin glow rides the crest of the front. */
const UNROLL_GLOW_COLOR = vec3(0.55, 0.8, 1)
const unrollGlow = UNROLL_GLOW_COLOR.mul(
  unrollCrest
    .pow(32)
    .mul(smoothstep(0.05, 0.3, distanceFromAnchor))
    .mul(morphUniform.mul(float(1).sub(morphUniform)).mul(4))
    .mul(0.35),
)
/**
 * On the flat map the imagery is shown unlit, as a map. Each vertex passes from the lit globe to the unlit
 * map as the unroll front reaches it, so the ground still on the globe keeps its shading and the unrolled
 * ground already looks like the map, with no blend of both.
 */
const flatColor = diffuseColor.rgb.add(unrollGlow).mul(flatMapLuminanceUniform)
const unrollOutput = vec4(mix(output.rgb, flatColor, localMorph), output.a)

const WRAPPED = Symbol('FLAT_MAP_WRAPPED')

type WrappableMaterial = NodeMaterial & { [WRAPPED]?: true }

const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
const meshToTileScene = new Matrix4()
/** 3DTilesRenderer 0.5.4's `UNLOADED` loading state (`constants.js`). */
const TILE_UNLOADED = 0
const globeMatrix = new Matrix4()
const flatMatrix = new Matrix4()
const centerOffset = new Matrix4()

/**
 * Lays terrain tiles on the flat map and morphs them between globe and map, for `ViewMorph`.
 *
 * - On load, each mesh gets a `positionFlat` attribute: every vertex converted to Web Mercator on the CPU
 *   in double precision, relative to the mesh's own flat centre (so float32 keeps centimetres), and a
 *   `heightOffset` attribute (its height along the ellipsoid normal), which `exaggeration` scales in the shader.
 * - Each tile material's `positionNode` mixes the globe and flat positions; the shader is shared by all
 *   tiles, and on the globe it returns the original position bit for bit.
 * - When a mesh is drawn while the morph is under way or done, its `matrixWorld` is swapped for its flat
 *   frame (the map plane placed by `ViewMorph`, offset to the mesh's flat centre), so `highPrecision`
 *   rendering stays exact on the map too. It is restored as soon as the globe is back.
 * - Standard materials emit their imagery colour on the map (see `ViewMorph.flatMapLuminance`).
 *
 * - Terrain edits (`setTerrainEdits`) move the vertices first (`applyTerrainEdits`), so the flat positions, height offsets,
 *   terrain surface, raycasts and height reads all follow the edited ground.
 *
 * Runs after the material replacement and imagery overlay plugins (priority 0), and again on the meshes
 * that imagery tile splitting creates (their attribute is interpolated by the splitter, then recomputed).
 */
export class FlatMapPlugin implements FlatMorphHost {
  readonly name = 'FLAT_MAP_PLUGIN'
  readonly priority = 0
  /** The morph to follow. Null keeps tiles on the globe. */
  view: ViewMorph | null = null
  /** How much terrain heights are scaled when drawn (see `Terrain.exaggeration`). */
  exaggeration = 1
  protected tiles: { group: Object3D; ellipsoid?: unknown; forEachLoadedModel(callback: (scene: Object3D, tile: Tile) => void): void } | null = null

  init(tiles: NonNullable<FlatMapPlugin['tiles']>): void {
    this.tiles = tiles
    tiles.forEachLoadedModel((scene, tile) => this.processTileModel(scene, tile))
  }

  /** The terrain edits the tiles show (see `Terrain.setTerrainEdits`). */
  protected terrainEdits: readonly TerrainEditSet[] = []
  /** The edits each tile scene was last prepared with, to catch up scenes that were still loading when they changed. */
  protected sceneTerrainEdits = new WeakMap<Object3D, readonly TerrainEditSet[]>()

  processTileModel(scene: Object3D, tile: Tile): void {
    // A tile disposed while it was parsing (3DTilesRenderer 0.5.4 sets `internal.loadingState` back to UNLOADED, 0, and
    // still runs the plugins) throws this scene away: remembering it would keep it alive as long as the tile.
    if ((tile as unknown as { internal?: { loadingState?: number } }).internal?.loadingState !== TILE_UNLOADED) rememberTileScene(tile, scene)
    this.sceneTerrainEdits.set(scene, this.terrainEdits)
    const region = tileRegion(tile)
    const referenceLongitude = region === null ? null : (region.west + region.east) / 2
    scene.updateMatrix()
    const heightRange: HeightRangeMeters = { minimumMeters: Infinity, maximumMeters: -Infinity }
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      const mesh = object as FlatMesh
      this.prepareMesh(mesh, scene, referenceLongitude, region, heightRange)
    })
    this.widenTileHeights(tile, heightRange)
  }

  protected prepareMesh(
    mesh: FlatMesh,
    scene: Object3D,
    referenceLongitude: number | null,
    region: GeographicBoundsRadians | null,
    heightRange: HeightRangeMeters | null = null,
  ): void {
    computeMeshToTileScene(mesh, scene)
    if (this.terrainEdits.length > 0 || mesh.geometry.hasAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE)) {
      applyTerrainEdits(mesh.geometry, meshToTileScene, this.terrainEdits, region, heightRange)
    }
    const center = computeFlatPositions(mesh.geometry, meshToTileScene, referenceLongitude)
    enableFlatMorph(mesh, center, this)
    wrapMaterial(mesh.material as Material, mesh.geometry.hasAttribute('normal'))
  }

  /**
   * Shows `editSets` on the loaded tiles: every mesh they touch, or touched before, is moved again from its source
   * positions, and its flat positions and cached heights are brought up to date. Tiles that load later take them on load.
   * Returns the number of meshes that changed.
   *
   * Runs on the main thread over every loaded tile whose region overlaps an edit set, old or new: a brush stroke that
   * rebuilds the set re-edits all of them, not only the tiles under the stroke.
   */
  setTerrainEdits(editSets: readonly TerrainEditSet[]): number {
    this.terrainEdits = editSets
    let changed = 0
    this.tiles?.forEachLoadedModel((scene, tile) => {
      changed += this.reapplyTerrainEdits(scene, tile)
    })
    return changed
  }

  /**
   * Brings a tile scene that finished loading up to the current edits, when they changed while its plugins were still
   * processing it (it was not listed as loaded then). Call it on 3DTilesRenderer's `load-model`. Returns the number of
   * meshes that changed.
   */
  catchUpTerrainEdits(scene: Object3D, tile: Tile): number {
    const preparedWith = this.sceneTerrainEdits.get(scene)
    if (preparedWith === undefined || preparedWith === this.terrainEdits) return 0
    return this.reapplyTerrainEdits(scene, tile)
  }

  disposeTile(tile: Tile): void {
    forgetTileScene(tile)
  }

  /** Moves one tile scene's meshes to the current edits, from their source positions. Returns the meshes that changed. */
  protected reapplyTerrainEdits(scene: Object3D, tile: Tile): number {
    const editSets = this.terrainEdits
    this.sceneTerrainEdits.set(scene, editSets)
    let changed = 0
    const region = tileRegion(tile)
    const referenceLongitude = region === null ? null : (region.west + region.east) / 2
    scene.updateMatrix()
    const heightRange: HeightRangeMeters = { minimumMeters: Infinity, maximumMeters: -Infinity }
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      const mesh = object as FlatMesh
      computeMeshToTileScene(mesh, scene)
      if (!applyTerrainEdits(mesh.geometry, meshToTileScene, editSets, region, heightRange)) return
      changed++
      const center = computeFlatPositions(mesh.geometry, meshToTileScene, referenceLongitude)
      const state = mesh[FLAT_STATE]
      if (state !== undefined) {
        state.centerXMeters = center[0]
        state.centerYMeters = center[1]
        state.centerZMeters = center[2]
      }
      forgetTerrainHeightGrid(mesh.geometry)
      exaggeratedGeometries.get(mesh.geometry)?.geometry.dispose()
      exaggeratedGeometries.delete(mesh.geometry)
    })
    this.widenTileHeights(tile, heightRange)
    return changed
  }

  /**
   * Grows a tile's bounding region to hold ground that edits raised or lowered beyond it: 3DTilesRenderer culls and
   * raycasts tiles by that volume, so ground outside it would vanish at the screen's edge and miss raycasts. Never shrinks
   * it, even once the edits are gone: the region still holds the source heights, so culling stays correct, only a little
   * looser until the tile reloads. Calls 3DTilesRenderer 0.5.4's `TileBoundingVolume.setRegionData`.
   */
  protected widenTileHeights(tile: Tile, heightRange: HeightRangeMeters): void {
    if (heightRange.minimumMeters > heightRange.maximumMeters) return
    const region = (tile.boundingVolume as { region?: number[] } | undefined)?.region
    const volume = (tile as unknown as { engineData?: { boundingVolume?: { setRegionData?(ellipsoid: unknown, ...region: number[]): void } } }).engineData?.boundingVolume
    if (region === undefined || region.length < 6 || volume?.setRegionData === undefined || this.tiles?.ellipsoid === undefined) return
    if (heightRange.minimumMeters >= region[4]! && heightRange.maximumMeters <= region[5]!) return
    region[4] = Math.min(region[4]!, heightRange.minimumMeters)
    region[5] = Math.max(region[5]!, heightRange.maximumMeters)
    volume.setRegionData(this.tiles.ellipsoid, ...region)
  }

  /**
   * Raycasts a tile against its ground as drawn when it is exaggerated (3DTilesRenderer's `raycastTile` hook): each mesh
   * through a copy of its geometry with the heights scaled, made once per exaggeration. Returns false at 1 (the stock
   * raycast is exact then).
   */
  raycastTile(_tile: Tile, scene: Object3D, raycaster: Raycaster, intersects: Intersection[]): boolean {
    const exaggeration = this.exaggeration
    if (exaggeration === 1) return false
    const hits: Intersection[] = []
    scene.traverse(object => {
      if (!object.layers.test(raycaster.layers)) return
      if (!(object instanceof Mesh)) {
        raycaster.intersectObject(object, false, intersects)
        return
      }
      const geometry = exaggeratedGeometry(object.geometry, exaggeration)
      if (geometry === null) {
        raycaster.intersectObject(object, false, intersects)
        return
      }
      raycastProxy.geometry = geometry
      raycastProxy.material = object.material
      raycastProxy.matrixWorld.copy(object.matrixWorld)
      hits.length = 0
      raycastProxy.raycast(raycaster, hits)
      for (const hit of hits) {
        hit.object = object
        intersects.push(hit)
      }
    })
    return true
  }

  /** The tile group, which places tiles in ECEF (`FlatMorphHost`). */
  get frame(): Object3D | null {
    return this.tiles?.group ?? null
  }
}

/** The tile's longitude and latitude bounds, radians, or null for a tile without a region. */
function tileRegion(tile: Tile): GeographicBoundsRadians | null {
  const region = (tile.boundingVolume as { region?: number[] } | undefined)?.region
  if (region === undefined) return null
  return { west: region[0]!, south: region[1]!, east: region[2]!, north: region[3]! }
}

/** Writes into `meshToTileScene` the mesh's transform up to the tile scene, whose matrix places it in the tile set's frame (ECEF). */
function computeMeshToTileScene(mesh: Object3D, scene: Object3D): void {
  meshToTileScene.identity()
  for (let node: Object3D | null = mesh; node !== null; node = node.parent) {
    node.updateMatrix()
    meshToTileScene.premultiply(node.matrix)
    if (node === scene) break
  }
}

/** What a mesh morphed by `enableFlatMorph` follows. */
export interface FlatMorphHost {
  /** The morph to follow; null keeps the mesh on the globe. */
  readonly view: ViewMorph | null
  /** The object whose world matrix places ECEF in the scene (the earth's frame); null keeps the mesh on the globe. */
  readonly frame: Object3D | null
  /** The terrain's exaggeration, for meshes whose positions carry `heightOffset`. Default: 1. */
  readonly exaggeration?: number
}

/**
 * Morphs a mesh between the globe and the flat map, as terrain tiles: its geometry becomes instanced (one instance
 * per world copy on the map), and while the morph is under way or done it is drawn with its flat frame's matrix,
 * centred on `center` (Web Mercator metres). The geometry must hold `positionFlat` relative to `center`, and its
 * material must place vertices with `morphPosition`. Its parent's world matrix must place it in ECEF.
 */
export function enableFlatMorph(mesh: Mesh, center: readonly [number, number, number], host: FlatMorphHost): void {
  const flatMesh = mesh as FlatMesh
  mesh.geometry = toInstancedGeometry(mesh.geometry)
  flatMesh[FLAT_STATE] = {
    centerXMeters: center[0],
    centerYMeters: center[1],
    centerZMeters: center[2],
    globeToFlat: new Matrix4(),
    morph: 0,
    flatMapLuminance: 1,
    firstWorldCopyOffset: 0,
    centerFromAnchorXMeters: 0,
    centerFromAnchorYMeters: 0,
    flattened: false,
    exaggeration: 1,
  }
  // The flat matrix only lives for the draw: raycasts, pointer events and everything else between frames
  // see the globe matrix.
  const previousBeforeRender = mesh.onBeforeRender
  mesh.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
    applyMorph(flatMesh, host)
    previousBeforeRender.call(mesh, renderer, scene, camera, geometry, material, group)
  }
  const previousAfterRender = mesh.onAfterRender
  mesh.onAfterRender = (renderer, scene, camera, geometry, material, group) => {
    previousAfterRender.call(mesh, renderer, scene, camera, geometry, material, group)
    restoreGlobeMatrix(flatMesh)
  }
}

/** Puts a mesh in its globe or flat frame for this draw. */
function applyMorph(mesh: FlatMesh, host: FlatMorphHost): void {
  const state = mesh[FLAT_STATE]
  if (state === undefined) return
  const view = host.view
  const frame = host.frame
  const morph = view?.morph ?? 0
  state.exaggeration = host.exaggeration ?? 1
  if (morph === 0 || view === null || frame === null || mesh.parent === null) {
    restoreGlobeMatrix(mesh)
    state.morph = 0
    state.globeToFlat.identity()
    return
  }
  globeMatrix.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix)
  // The map is one world wide: place each mesh within half a world of the camera (of the anchor during
  // the morph), so the map has no seam near the camera and everything near it is in the mesh matrix, at
  // full precision. The other copies are instances of the same draw, offset in the shader: they are at
  // least a quarter of a world away, so only seen zoomed out, where float32 metres don't show.
  const centerXMeters = wrapMercatorXNear(state.centerXMeters, view.worldCopyReferenceXMeters)
  state.firstWorldCopyOffset = view.firstWorldCopy
  state.centerFromAnchorXMeters = centerXMeters - view.anchorMercatorXMeters
  state.centerFromAnchorYMeters = state.centerYMeters - latitudeToMercatorY(view.anchorLatitudeRadians)
  ;(mesh.geometry as InstancedBufferGeometry).instanceCount = view.worldCopyCount
  flatMatrix.multiplyMatrices(frame.matrixWorld, view.flatToEarth).multiply(centerOffset.makeTranslation(centerXMeters, state.centerYMeters, state.centerZMeters))
  state.globeToFlat.copy(flatMatrix).invert().multiply(globeMatrix)
  mesh.matrixWorld.copy(flatMatrix)
  state.flattened = true
  state.morph = morph
  state.flatMapLuminance = view.flatMapLuminance
}

const raycastProxy = new Mesh()
const exaggeratedGeometries = new WeakMap<BufferGeometry, { exaggeration: number; geometry: BufferGeometry }>()

/** The geometry with every position moved along its height offset, scaled: the ground as drawn. Null without offsets. */
function exaggeratedGeometry(source: BufferGeometry, exaggeration: number): BufferGeometry | null {
  const cached = exaggeratedGeometries.get(source)
  if (cached !== undefined && cached.exaggeration === exaggeration) return cached.geometry
  const offsets = source.getAttribute(HEIGHT_OFFSET_ATTRIBUTE)
  const positions = source.getAttribute('position')
  if (offsets === undefined || positions === undefined) return null
  cached?.geometry.dispose()
  const lift = exaggeration - 1
  const moved = new Float32Array(positions.count * 3)
  for (let index = 0; index < positions.count; index++) {
    moved[index * 3] = positions.getX(index) + offsets.getX(index) * lift
    moved[index * 3 + 1] = positions.getY(index) + offsets.getY(index) * lift
    moved[index * 3 + 2] = positions.getZ(index) + offsets.getZ(index) * lift
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(moved, 3))
  geometry.setIndex(source.index)
  geometry.computeBoundingSphere()
  exaggeratedGeometries.set(source, { exaggeration, geometry })
  return geometry
}

function restoreGlobeMatrix(mesh: FlatMesh): void {
  const state = mesh[FLAT_STATE]
  if (state === undefined || !state.flattened) return
  ;(mesh.geometry as InstancedBufferGeometry).instanceCount = 1
  if (mesh.parent === null) mesh.matrixWorld.copy(mesh.matrix)
  else mesh.matrixWorld.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix)
  state.flattened = false
}

function wrapMaterial(material: Material, hasNormals: boolean): void {
  const nodeMaterial = material as WrappableMaterial
  if ((material as { isNodeMaterial?: boolean }).isNodeMaterial !== true || nodeMaterial[WRAPPED] === true) return
  nodeMaterial[WRAPPED] = true
  nodeMaterial.positionNode = morphedPosition
  // Through the terrain material's slots: a plugin's terrain shading reads it as its input normal.
  if (hasNormals && getTerrainMaterialBase(nodeMaterial, 'normal') === null) setTerrainMaterialBase(nodeMaterial, 'normal', morphedNormal)
  setBaseOutputNode(nodeMaterial, unrollOutput as unknown as Node)
  nodeMaterial.needsUpdate = true
}

/**
 * The same geometry (shared attributes, index and groups) as an `InstancedBufferGeometry`, so world copies
 * are drawn by its `instanceCount`. Instancing through `mesh.count` instead would give every tile mesh its
 * own render cache key in three r187, and so its own node build: a hitch per tile loaded on the map.
 */
export function toInstancedGeometry(geometry: BufferGeometry): InstancedBufferGeometry {
  if ((geometry as InstancedBufferGeometry).isInstancedBufferGeometry === true) return geometry as InstancedBufferGeometry
  const instanced = new InstancedBufferGeometry()
  instanced.name = geometry.name
  instanced.index = geometry.index
  // Shared, not copied: attributes plugins add later (imagery UVs) reach both.
  instanced.attributes = geometry.attributes
  instanced.morphAttributes = geometry.morphAttributes
  instanced.morphTargetsRelative = geometry.morphTargetsRelative
  instanced.groups = geometry.groups
  instanced.drawRange = geometry.drawRange
  instanced.boundingBox = geometry.boundingBox
  instanced.boundingSphere = geometry.boundingSphere
  instanced.userData = geometry.userData
  instanced.instanceCount = 1
  return instanced
}

/**
 * Writes `positionFlat`: each vertex in Web Mercator metres (height scaled by the local scale factor),
 * relative to the centre of the mesh's flat bounding box, and `heightOffset`: each vertex's height along the
 * ellipsoid normal, in the mesh's frame, and `terrainSurface` (see `TERRAIN_SURFACE_ATTRIBUTE`): each vertex's
 * elevation and its normal in east-north-up. Returns the flat centre.
 */
export function computeFlatPositions(geometry: BufferGeometry, meshToEarth: Matrix4, referenceLongitude: number | null): [number, number, number] {
  const position = geometry.getAttribute('position')
  const count = position.count
  const flat = new Float64Array(count * 3)
  const e = meshToEarth.elements
  let reference = referenceLongitude
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const heightOffsets = new Float32Array(count * 3)
  // Directions from the tile set's frame back into the mesh's (the inverse of its linear part).
  const earthToMesh = new Matrix3().setFromMatrix4(meshToEarth).invert().elements
  const normal = geometry.getAttribute('normal')
  const trueElevation = geometry.getAttribute(TERRAIN_ELEVATION_ATTRIBUTE)
  const surface = new Float32Array(count * 3)
  for (let index = 0; index < count; index++) {
    const x = position.getX(index)
    const y = position.getY(index)
    const z = position.getZ(index)
    earthCenteredToGeodetic(
      e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
      e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
      e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
      geodetic,
    )
    const cosLatitude = Math.cos(geodetic.latitude)
    const upX = cosLatitude * Math.cos(geodetic.longitude) * geodetic.heightMeters
    const upY = cosLatitude * Math.sin(geodetic.longitude) * geodetic.heightMeters
    const upZ = Math.sin(geodetic.latitude) * geodetic.heightMeters
    heightOffsets[index * 3] = earthToMesh[0]! * upX + earthToMesh[3]! * upY + earthToMesh[6]! * upZ
    heightOffsets[index * 3 + 1] = earthToMesh[1]! * upX + earthToMesh[4]! * upY + earthToMesh[7]! * upZ
    heightOffsets[index * 3 + 2] = earthToMesh[2]! * upX + earthToMesh[5]! * upY + earthToMesh[8]! * upZ
    // Normals into the tile set's frame by the transpose of `earthToMesh` (the normal matrix).
    const normalX = normal === undefined ? 0 : normal.getX(index)
    const normalY = normal === undefined ? 0 : normal.getY(index)
    const normalZ = normal === undefined ? 0 : normal.getZ(index)
    writeTerrainSurface(
      surface,
      index,
      geodetic.longitude,
      geodetic.latitude,
      trueElevation === undefined ? geodetic.heightMeters : trueElevation.getX(index),
      earthToMesh[0]! * normalX + earthToMesh[1]! * normalY + earthToMesh[2]! * normalZ,
      earthToMesh[3]! * normalX + earthToMesh[4]! * normalY + earthToMesh[5]! * normalZ,
      earthToMesh[6]! * normalX + earthToMesh[7]! * normalY + earthToMesh[8]! * normalZ,
    )
    reference ??= geodetic.longitude
    const longitude = unwrapLongitude(geodetic.longitude, reference)
    const flatX = longitudeToMercatorX(longitude)
    const flatY = latitudeToMercatorY(geodetic.latitude)
    const flatZ = geodetic.heightMeters * mercatorScaleFactor(geodetic.latitude)
    flat[index * 3] = flatX
    flat[index * 3 + 1] = flatY
    flat[index * 3 + 2] = flatZ
    if (flatX < min[0]!) min[0] = flatX
    if (flatX > max[0]!) max[0] = flatX
    if (flatY < min[1]!) min[1] = flatY
    if (flatY > max[1]!) max[1] = flatY
    if (flatZ < min[2]!) min[2] = flatZ
    if (flatZ > max[2]!) max[2] = flatZ
  }
  const center: [number, number, number] = count === 0 ? [0, 0, 0] : [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2]
  const relative = new Float32Array(count * 3)
  for (let index = 0; index < count * 3; index++) relative[index] = flat[index]! - center[index % 3]!
  writeAttribute(geometry, FLAT_POSITION_ATTRIBUTE, relative)
  writeAttribute(geometry, HEIGHT_OFFSET_ATTRIBUTE, heightOffsets)
  writeAttribute(geometry, TERRAIN_SURFACE_ATTRIBUTE, surface)
  return center
}

/**
 * Sets a three-component attribute, writing into the existing one when it has the same size (terrain edits recompute
 * them): its GPU buffer is updated rather than replaced by a new one.
 */
function writeAttribute(geometry: BufferGeometry, name: string, values: Float32Array): void {
  const existing = geometry.getAttribute(name) as BufferAttribute | undefined
  if (existing !== undefined && existing.itemSize === 3 && existing.array.length === values.length && existing.array instanceof Float32Array) {
    existing.array.set(values)
    existing.needsUpdate = true
    return
  }
  geometry.setAttribute(name, new BufferAttribute(values, 3))
}
