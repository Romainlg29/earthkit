import type { Tile } from '3d-tiles-renderer'
import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferGeometry,
  MathUtils,
  Matrix4,
  Mesh,
  Vector2,
  type Intersection,
  type Material,
  type Object3D,
  type Raycaster,
} from 'three'
import {
  attribute,
  diffuseColor,
  output,
  float,
  instanceIndex,
  mat3,
  mix,
  normalGeometry,
  positionGeometry,
  smoothstep,
  transformNormalToView,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

import type { GeographicBoundsRadians } from '../core/terrainEdits.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import { getTerrainMaterialBase, setTerrainMaterialBase } from './terrainMaterialSlots.js'
import { setBaseOutputNode } from './wrapFadeNodeMaterial.js'
import { latitudeToMercatorY, wrapMercatorXNear, WEB_MERCATOR_HALF_EXTENT_METERS } from '../view/webMercator.js'
import { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, HEIGHT_OFFSET_ATTRIBUTE } from './flatPositions.js'
import { TerrainEditTiles } from './TerrainEditTiles.js'
import { forgetTerrainHeightGrid } from './terrainHeights.js'

export { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, HEIGHT_OFFSET_ATTRIBUTE } from './flatPositions.js'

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

const getState = (object: Object3D): FlatMeshState | undefined => {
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
const worldCopyOffset = vec3(
  float(instanceIndex)
    .add(firstWorldCopyOffsetUniform)
    .mul(2 * WEB_MERCATOR_HALF_EXTENT_METERS),
  0,
  0,
)
const flatPosition = attribute(FLAT_POSITION_ATTRIBUTE, 'vec3')

/**
 * The unroll: the map opens from the anchor outwards, like a sheet peeling off the globe, and rolls back up
 * from its edges. Each vertex morphs once the front (at `morph` times the reach) passes its distance from
 * the anchor.
 */
const UNROLL_FRONT_WIDTH = 0.35
const UNROLL_REACH_METERS = 1.5 * WEB_MERCATOR_HALF_EXTENT_METERS

/**
 * `flatMorphFactor` on the CPU, for a thing drawn rigid: how far the point this far from the anchor (Web Mercator metres)
 * has unrolled, at the view's `morph`.
 *
 * @internal
 */
export const unrollMorphAt = (morph: number, distanceMeters: number): number => {
  const distance = Math.min(distanceMeters / UNROLL_REACH_METERS, 1)

  return MathUtils.smoothstep((morph * (1 + UNROLL_FRONT_WIDTH) - distance) / UNROLL_FRONT_WIDTH, 0, 1)
}
const distanceFromAnchorMeters = flatPosition.xy.add(centerFromAnchorUniform).length()
const distanceFromAnchor = distanceFromAnchorMeters.div(UNROLL_REACH_METERS).min(1)
const localMorph = smoothstep(
  0,
  1,
  morphUniform
    .mul(1 + UNROLL_FRONT_WIDTH)
    .sub(distanceFromAnchor)
    .div(UNROLL_FRONT_WIDTH),
)
/** 1 on the crest of the front, 0 away from it. */
const unrollCrest = localMorph.mul(float(1).sub(localMorph)).mul(4)
/** The crest lifts off the map, more the farther it has travelled. */
const crestLift = vec3(0, 0, unrollCrest.mul(unrollCrest).mul(distanceFromAnchorMeters).mul(0.03))

/**
 * A position morphed between the globe and the flat map, as the terrain's: `globePosition` in the mesh's own frame,
 * `flatMapPosition` in Web Mercator metres from the mesh's flat centre. For meshes set up with `enableFlatMorph`
 * (their `positionFlat` attribute decides where the unroll front reaches them).
 *
 * @internal
 */
export const morphPosition = (globePosition: Node<'vec3'>, flatMapPosition: Node<'vec3'>): Node<'vec3'> => {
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

const meshToTileScene = new Matrix4()
const globeMatrix = new Matrix4()
const flatMatrix = new Matrix4()
const centerOffset = new Matrix4()

/**
 * Lays terrain tiles on the flat map and morphs them between globe and map, for `ViewMorph` (docs/spike/SPIKE.md, "The
 * flat map"). Each mesh gets `positionFlat` (Web Mercator from the CPU in double precision, relative to its flat centre)
 * and `heightOffset` (scaled by `exaggeration`); its material's `positionNode` mixes the globe and flat positions, and a
 * mesh drawn on the map swaps its `matrixWorld` for its flat frame. Standard materials emit their imagery colour on the
 * map. Runs after the material replacement and imagery overlay plugins, and again on meshes imagery splitting makes.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, FlatMapPlugin } from '@earthkit/globe/tiles'
 *
 * declare const tiles: EarthTilesRenderer
 *
 * // Lets the terrain's tiles morph between the globe and the flat map; Terrain registers it for you.
 * const flatMap = new FlatMapPlugin()
 * tiles.registerPlugin(flatMap)
 * flatMap.exaggeration = 2
 * ```
 */
export class FlatMapPlugin implements FlatMorphHost {
  readonly name = 'FLAT_MAP_PLUGIN'
  readonly priority = 0
  /** The morph to follow. Null keeps tiles on the globe. */
  view: ViewMorph | null = null
  /** How much terrain heights are scaled when drawn (see `Terrain.exaggeration`). */
  exaggeration = 1
  /** The tile renderer it is registered on. */
  tiles: { group: Object3D; ellipsoid?: unknown; forEachLoadedModel(callback: (scene: Object3D, tile: Tile) => void): void } | null = null
  /** Moves the tiles to the ground an app edited, before their flat positions are computed. @internal */
  readonly terrainEdits = new TerrainEditTiles(this)

  init(tiles: NonNullable<FlatMapPlugin['tiles']>): void {
    this.tiles = tiles
    tiles.forEachLoadedModel((scene, tile) => this.processTileModel(scene, tile))
  }

  processTileModel(scene: Object3D, tile: Tile): void {
    const edits = this.terrainEdits.begin(scene, tile)

    scene.updateMatrix()
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return

      const mesh = object as FlatMesh

      this.terrainEdits.apply(mesh.geometry, this.meshToEarth(mesh, scene), edits)
      this.prepareMesh(mesh, scene, referenceLongitudeOf(edits.region))
    })
    this.terrainEdits.finish(tile, edits.heightRange)
  }

  disposeTile(tile: Tile): void {
    this.terrainEdits.forget(tile)
  }

  /**
   * The mesh's transform up to the tile scene, whose matrix places it in the tile set's frame (ECEF). Shared: read it
   * before the next call.
   *
   * @internal
   */
  meshToEarth(mesh: Object3D, scene: Object3D): Matrix4 {
    meshToTileScene.identity()
    for (let node: Object3D | null = mesh; node !== null; node = node.parent) {
      node.updateMatrix()
      meshToTileScene.premultiply(node.matrix)
      if (node === scene) break
    }

    return meshToTileScene
  }

  /** Brings what was computed from a loaded mesh's vertices up to date after terrain edits moved them. @internal */
  onMeshMoved(mesh: Mesh, scene: Object3D, region: GeographicBoundsRadians | null): void {
    const center = computeFlatPositions(mesh.geometry, this.meshToEarth(mesh, scene), referenceLongitudeOf(region))
    const state = (mesh as FlatMesh)[FLAT_STATE]

    if (state !== undefined) [state.centerXMeters, state.centerYMeters, state.centerZMeters] = center

    forgetTerrainHeightGrid(mesh.geometry)
    exaggeratedGeometries.get(mesh.geometry)?.geometry.dispose()
    exaggeratedGeometries.delete(mesh.geometry)
  }

  protected prepareMesh(mesh: FlatMesh, scene: Object3D, referenceLongitude: number | null): void {
    const center = computeFlatPositions(mesh.geometry, this.meshToEarth(mesh, scene), referenceLongitude)

    enableFlatMorph(mesh, center, this)
    wrapMaterial(mesh.material as Material, mesh.geometry.hasAttribute('normal'))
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

      const mesh = object as Mesh
      const geometry = exaggeratedGeometry(mesh.geometry, exaggeration)

      if (geometry === null) {
        raycaster.intersectObject(object, false, intersects)

        return
      }

      raycastProxy.geometry = geometry
      raycastProxy.material = mesh.material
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

  /** A tile mesh's geometry as drawn, its heights scaled by the exaggeration: what a raycast tests. */
  raycastGeometry(geometry: BufferGeometry): BufferGeometry {
    const { exaggeration } = this

    return exaggeration === 1 ? geometry : (exaggeratedGeometry(geometry, exaggeration) ?? geometry)
  }

  /** The tile group, which places tiles in ECEF (`FlatMorphHost`). */
  get frame(): Object3D | null {
    return this.tiles?.group ?? null
  }
}

const referenceLongitudeOf = (region: GeographicBoundsRadians | null): number | null => (region === null ? null : (region.west + region.east) / 2)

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
 *
 * @internal
 */
export const enableFlatMorph = (mesh: Mesh, center: readonly [number, number, number], host: FlatMorphHost): void => {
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

  // oxlint-disable-next-line max-params -- three's onBeforeRender hook passes these six, all forwarded
  mesh.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
    applyMorph(flatMesh, host)
    previousBeforeRender.call(mesh, renderer, scene, camera, geometry, material, group)
  }
  const previousAfterRender = mesh.onAfterRender

  // oxlint-disable-next-line max-params -- three's onAfterRender hook passes these six, all forwarded
  mesh.onAfterRender = (renderer, scene, camera, geometry, material, group) => {
    previousAfterRender.call(mesh, renderer, scene, camera, geometry, material, group)
    restoreGlobeMatrix(flatMesh)
  }
}

/** Puts a mesh in its globe or flat frame for this draw. */
const applyMorph = (mesh: FlatMesh, host: FlatMorphHost): void => {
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
  // The map is one world wide: each mesh sits within half a world of the camera (of the anchor during the morph), at
  // full precision in the mesh matrix. The other copies are instances offset in the shader, at least a quarter of a
  // world away, so seen only zoomed out, where float32 metres don't show.
  const centerXMeters = wrapMercatorXNear(state.centerXMeters, view.worldCopyReferenceXMeters)

  state.firstWorldCopyOffset = view.firstWorldCopy
  state.centerFromAnchorXMeters = centerXMeters - view.anchorMercatorXMeters
  state.centerFromAnchorYMeters = state.centerYMeters - latitudeToMercatorY(view.anchorLatitudeRadians)
  ;(mesh.geometry as InstancedBufferGeometry).instanceCount = view.worldCopyCount
  flatMatrix
    .multiplyMatrices(frame.matrixWorld, view.flatToEarth)
    .multiply(centerOffset.makeTranslation(centerXMeters, state.centerYMeters, state.centerZMeters))
  state.globeToFlat.copy(flatMatrix).invert().multiply(globeMatrix)
  mesh.matrixWorld.copy(flatMatrix)
  state.flattened = true
  state.morph = morph
  state.flatMapLuminance = view.flatMapLuminance
}

const raycastProxy = new Mesh()
const exaggeratedGeometries = new WeakMap<BufferGeometry, { exaggeration: number; geometry: BufferGeometry }>()

/** The geometry with every position moved along its height offset, scaled: the ground as drawn. Null without offsets. */
const exaggeratedGeometry = (source: BufferGeometry, exaggeration: number): BufferGeometry | null => {
  const cached = exaggeratedGeometries.get(source)

  if (cached?.exaggeration === exaggeration) return cached.geometry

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

const restoreGlobeMatrix = (mesh: FlatMesh): void => {
  const state = mesh[FLAT_STATE]

  if (state === undefined || !state.flattened) return

  ;(mesh.geometry as InstancedBufferGeometry).instanceCount = 1
  if (mesh.parent === null) mesh.matrixWorld.copy(mesh.matrix)
  else mesh.matrixWorld.multiplyMatrices(mesh.parent.matrixWorld, mesh.matrix)

  state.flattened = false
}

const wrapMaterial = (material: Material, hasNormals: boolean): void => {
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
 *
 * @internal
 */
export const toInstancedGeometry = (geometry: BufferGeometry): InstancedBufferGeometry => {
  if ((geometry as InstancedBufferGeometry).isInstancedBufferGeometry) return geometry as InstancedBufferGeometry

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
