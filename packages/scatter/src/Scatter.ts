import { BackgroundCompilationGroup, compileInBackground } from '@earthkit/globe/rendering'
import { HEIGHT_OFFSET_ATTRIBUTE } from '@earthkit/globe/tiles'
import { interleavedGradientNoise, TERRAIN_SURFACE_ATTRIBUTE } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { type Earth, type Terrain } from '@earthkit/globe'
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Sphere,
  Vector3,
  type InterleavedBufferAttribute,
  type Material,
  type Mesh,
  type Object3D,
} from 'three'
import {
  abs,
  asin,
  atan,
  attribute,
  clamp,
  cos,
  cross,
  exp2,
  float,
  floor,
  Fn,
  fract,
  If,
  max,
  min,
  modelViewMatrix,
  modelWorldMatrix,
  normalize,
  sin,
  positionGeometry,
  positionLocal,
  pow,
  select,
  smoothstep,
  transformNormalToView,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Node, type NodeMaterial } from 'three/webgpu'

import { scatterAttributeName } from './attributeName.js'
import { gridPositionNode, sampleView, ScatterImpostor, viewBasisNode, viewDirectionNode, type ScatterImpostorOptions } from './impostor.js'
import { createGroundTintShading, createGroundTintUniforms, PATCH_SEED_SALT } from './groundTint.js'
import { visibleCount } from './placement/seededBlocks.js'
import { GpuCulling, supportsGpuCulling, type CullingHandle, type CullingLayout, type CullingPool } from './gpuCulling.js'
import type { ScatterExpression } from './expression.js'
import {
  compileDensity,
  compileObjectSettings,
  compileVariant,
  compileAttributes,
  OBJECT_SETTINGS,
  placementRequestTransferables,
  runPlacement,
  toGeodetic,
  type ObjectSettingName,
  type PlacementRequest,
  type PlacementResponse,
  type PlacementResult,
} from './placementTask.js'

/**
 * Where objects may stand, as weights over a terrain tile's region: a `ScatterDensityMap` (raster data), a
 * `ScatterFeatureMap` (map features picked by a filter), or the app's own.
 */
export interface ScatterDensitySampler {
  /**
   * The weights over a region (radians: west, south, east, north) on a `size` × `size` grid at cell centres, rows from
   * the south and columns from the west, 0 to 1; or those with numbers by name on the same grid, which the scatter's
   * expressions read as `['get', name]`.
   */
  sample(region: readonly [number, number, number, number], size: number): Promise<Float32Array | ScatterDensitySample>
}

/** A density map's reading over a region: its weights, and numbers by name on the same grid for `['get', name]`. */
export interface ScatterDensitySample {
  weights: Float32Array
  properties: Record<string, Float32Array>
}

/** What decides where objects stand and how they look. Every one can change at run time (`setSettings`). */
export interface ScatterSettings {
  /**
   * The spacing of the grid objects are placed on, in metres: at most one object per cell of this size, so at `density`
   * 1 they stand about this far apart. Default: 7.
   */
  spacingMeters: number
  /**
   * The share of cells, inside patches (or weighed by the density map), that hold an object, from 0 to 1: a number, or an
   * expression evaluated per object (see `ScatterExpression`), such as `['interpolate', ['linear'], ['slope'], 0, 1, 30, 0.2]`
   * or a map feature's property, `['get', 'canopy']`. Default: 0.75.
   */
  density: ScatterExpression
  /** About the share of the ground covered by patches (woods, scree), from 0 to 1; 1 fills everywhere. Default: 0.5. */
  patchCoverage: number
  /** About how wide patches are, in metres. Default: 700. */
  patchSizeMeters: number
  /** The slopes objects stand on, in degrees from 0 (flat) to 90, as [minimum, maximum], with a soft edge of ±2.5°. Default: [0, 35]. */
  slopeDegrees: readonly [number, number]
  /**
   * The elevations objects stand at, in metres above the ellipsoid, as [minimum, maximum]. The minimum above 0 keeps them
   * out of the sea. Default: [1, 2200].
   */
  elevationMeters: readonly [number, number]
  /**
   * Each object's scale (below 0 places as 0), as an expression evaluated per object (see `ScatterExpression`): a number, a `[minimum, maximum]`
   * range picked at random per object, or an expression over the ground, such as
   * `['interpolate', ['linear'], ['elevation'], 0, 1.2, 2000, 0.6]`. Default: [0.7, 1.3].
   */
  scale: ScatterExpression
  /** Each object's heading in degrees, clockwise from north: 0 turns its +z to the north, 90 to the east. Default: [0, 360]. */
  rotationDegrees: ScatterExpression
  /**
   * How much each object tilts with the ground: 0 stands it upright (trees), 1 lays it along it (rocks), clamped to 0 to
   * 1. Default: 0.
   */
  alignToSurface: ScatterExpression
  /** How far each object leans from where `alignToSurface` stands it, in degrees. Default: 0. */
  tiltDegrees: ScatterExpression
  /** Which way each object leans (`tiltDegrees`), in degrees clockwise from north. Default: [0, 360]. */
  tiltDirectionDegrees: ScatterExpression
  /** How far each object is raised along the vertical, in metres; below 0 sinks it into the ground. Default: 0. */
  heightOffsetMeters: ScatterExpression
  /**
   * Which of several geometries (`geometry` given as an array) each object is, as an expression evaluated per object: its
   * index from 0, rounded down and clamped to the geometries, such as `['step', ['elevation'], 0, 1200, 1]` (the second
   * above 1200 m) or `['step', ['random'], 0, 0.7, 1]` (70 % the first). Null picks one at random, each as likely.
   * Default: null.
   */
  variant: ScatterExpression | null
  /**
   * Numbers per object for the material, by name, each an expression evaluated per object (at most 4): a colour shift, an
   * age, a wind phase. The material reads each with `scatterAttribute(name)` (a float). Default: none. For example
   * `{ hue: ['random'], dryness: ['interpolate', ['linear'], ['slope'], 0, 0, 35, 1] }`.
   */
  attributes: Readonly<Record<string, ScatterExpression>>
  /** Changes every random choice: two scatters with the same settings and different seeds place different objects. Default: 1. */
  seed: number
  /**
   * Out to this distance from the camera, in metres, every object shows; beyond it four times fewer show each time the
   * distance doubles, which keeps their density on screen constant. Default: 400.
   */
  fullDensityDistanceMeters: number
  /** No object shows beyond this distance from the camera, in metres. Default: 6000. */
  maximumDistanceMeters: number
  /**
   * How much objects grow past `fullDensityDistanceMeters`, where they are thinned, so woods still read as woods from
   * afar: 0 keeps their size, 1 grows them with the distance, keeping the share of ground they cover. Default: 0.5.
   */
  thinningCompensation: number
  /**
   * How wide the crossfade between two levels of detail (`levelsOfDetail`) is, as a share of the distance they switch
   * at: 0.2 blends a switch at 100 m from 90 m to 110 m, dithered per pixel so neither level shows through the other.
   * 0 switches at once. Default: 0.2.
   */
  levelOfDetailCrossfade: number
  /**
   * A colour (CSS, such as `'#1f3d24'`) the ground is tinted with where objects would stand, past the distances they
   * thin out at (from half of `maximumDistanceMeters` to all of it), so woods still read as woods out to the horizon:
   * the same procedural patches, slope and elevation limits and density. With the procedural patches only (not with a
   * `densityMap` or a `surface`), and not on the flat map. Null leaves the ground alone. Default: null.
   */
  groundTint: string | null
  /** How much `groundTint` covers the ground under full patches, from 0 to 1. Default: 0.6. */
  groundTintOpacity: number
  /**
   * How dark the soft shadow under each object is at its centre, from 0 (none) to 1: a disc lying on the ground
   * under it, so objects stand on the ground instead of floating over it. Default: 0 (off).
   */
  contactShadowOpacity: number
  /** The contact shadow's radius, as a share of the object's own (its widest reach from its axis, at its scale). Default: 1. */
  contactShadowRadius: number
  /** Out to this distance from the camera, in metres, contact shadows show, fading out over its last quarter. Default: 300. */
  contactShadowDistanceMeters: number
  /**
   * How far the objects lean downwind at most, in degrees (0 to 15), swaying with the wind in gusts that roll across
   * them: each vertex slides downwind by its height above the object's base (a shear, not a rotation), so the base stays
   * put. Off at no cost with 0. Impostors are drawn upright: objects come to rest before they take over. While on and
   * swaying objects are drawn, the earth renders every frame. Default: 0 (off).
   */
  windSwayDegrees: number
  /** The compass direction the wind blows towards, in degrees (0 north, 90 east). Default: 90. */
  windDirectionDegrees: number
  /** How often the objects sway, in hertz. Default: 0.4. */
  windSwayFrequencyHertz: number
  /**
   * Culls each object on the GPU against the view, on WebGPU: once a frame a compute pass keeps only the objects on
   * screen and within their fade distance, and the tiles draw those (indirect draws, no extra draw calls), so objects
   * off screen cost no vertices. Culled for the main camera only: turn it off when another view (a shadow map, a
   * reflection) must see objects the camera does not. WebGL2, or a GPU without indirect draws from an offset, draws
   * every object of the tiles in view. Changing it places every tile again. Default: true.
   */
  gpuCulling: boolean
}

/**
 * A simpler version of an object drawn from a distance on (`levelsOfDetail`): fewer triangles, or a cheaper material,
 * for the objects far from the camera, crossfaded with the level before it.
 */
export interface ScatterLevelOfDetail {
  /** From this distance from the camera, in metres, objects are drawn with this level instead of the one before. */
  distanceMeters: number
  /**
   * The object at this level, standing on y = 0 with +y up, in metres, like `geometry`. The scatter does not dispose it.
   * Give this or `impostor`.
   */
  geometry?: BufferGeometry
  /** The node material to draw `geometry` with (cloned). Default: the material of the object it simplifies. */
  material?: Material
  /**
   * Draws each object as an impostor from here on (the last level only): one quad facing the camera, from views of the
   * object baked from every direction above the ground. `true` bakes the geometry this level simplifies with its
   * material, options change the bake (`ScatterImpostorOptions`), and a `ScatterImpostor` of yours is shared, not
   * disposed. Until baked (a frame or two after the first), the level before it keeps going.
   */
  impostor?: true | ScatterImpostorOptions | ScatterImpostor
}

/** One placed object, as `Scatter.objectsWithin` returns it. */
export interface ScatterObject {
  /** Where it stands (its base, height offset and exaggeration included), in world coordinates. */
  position: Vector3
  /** Its distance from the centre asked about, in metres. */
  distanceMeters: number
  /** Which geometry it is (its index in `geometry`). */
  variant: number
  /** Its size, as a multiple of the geometry's (the `scale` setting's value for it). */
  scale: number
  /** The terrain tile (or surface mesh) it stands on. */
  tile: object
}

/** A tile placed or removed (`Scatter.onTilePlaced`, `Scatter.onTileRemoved`). */
export interface ScatterTileEvent {
  /** The terrain tile, or the surface's mesh. */
  tile: object
  /** How many objects it holds (before thinning with distance), every variant together. */
  objectCount: number
}

/** Another scatter whose objects this one keeps clear of (`ScatterOptions.avoid`). */
export interface ScatterAvoidance {
  /** The scatter to keep clear of, on the same terrain (or the same `surface`). */
  scatter: Scatter
  /** The gap kept between the two objects' footprints (each its widest reach from its axis, at its scale), in metres. Default: 0. */
  distanceMeters?: number
}

/** What a `Scatter` is made from: the geometry to scatter, its material and any of the `ScatterSettings`. */
export interface ScatterOptions extends Partial<ScatterSettings> {
  /** The plugin's name, unique on an earth: give each scatter its own. Default: `'@earthkit/scatter'`, then numbered. */
  name?: string
  /**
   * The object to scatter (required: the package ships none), standing on y = 0 with +y up, in metres; or several, its
   * variants (a few kinds of tree), which `variant` picks among per object, each drawn with one more draw call per tile.
   * Their attributes are shared by every tile, not copied; the scatter does not dispose them.
   */
  geometry: BufferGeometry | readonly BufferGeometry[]
  /**
   * A node material (WebGPU first) to draw `geometry` with, lit by the atmosphere like the terrain when it is a
   * `MeshStandardNodeMaterial`. It is cloned, so yours is left as it is. A `positionNode` of yours is kept, but three
   * runs it after instancing: `positionLocal` there is in the terrain tile's frame (axes along the globe's, not the
   * object's). Read the object's own vertex from `positionGeometry` for wind sway, and offset only gently.
   * With several geometries, one material for them all, or an array with one per geometry.
   * Default: a matte `MeshStandardNodeMaterial`, reading the geometry's vertex colours when it has a `color` attribute.
   */
  material?: Material | readonly Material[]
  /** The most objects one terrain tile holds; a coarser tile places sparser ones. Default: 16384. */
  maximumInstancesPerTile?: number
  /**
   * Starts the worker objects are placed in. Default: the worker shipped with the package. Pass your bundler's worker
   * when it does not follow `new Worker(new URL(…, import.meta.url))`, or null to place on the main thread (a tile per
   * frame).
   */
  createWorker?: (() => Worker) | null
  /**
   * Where objects may stand, from the app's data (a `ScatterDensityMap`: an image over bounds, or raster tiles such as land
   * cover; or a `ScatterFeatureMap`: map features picked by a MapLibre filter, such as forests): its weights
   * multiply `density` in place of the procedural patches (`patchCoverage` and `patchSizeMeters` then do nothing). Slope
   * and elevation still apply. The scatter does not dispose it. Default: none (procedural patches).
   */
  densityMap?: ScatterDensitySampler | null
  /**
   * An object whose meshes the objects stand on instead of the terrain: your own model, a photogrammetry mesh, a
   * 3D Tiles renderer's group. Its visible meshes are walked each frame, and each places its own objects, on the
   * highest of its triangles at each point (roofs as well as the ground between them; walls are too steep for any
   * slope); elevation is measured above the ellipsoid. A mesh that moves (or gets another geometry) is placed again, so
   * keep surfaces still; a `Anchor` holds a model in place. Default: none (the terrain).
   */
  surface?: Object3D | null
  /**
   * Simpler versions of the object for objects farther from the camera, each from its own distance, in increasing order
   * (for several geometries, an array per geometry, or null for one without). Each object switches at its own
   * distance, crossfaded over `levelOfDetailCrossfade`, so a tile near a switch draws both levels (one more draw call per
   * level a tile reaches). Default: none (the object at every distance). For example
   * `[{ distanceMeters: 150, geometry: lowTree }, { distanceMeters: 600, geometry: crossedCards, material: cardMaterial }]`.
   */
  levelsOfDetail?: readonly ScatterLevelOfDetail[] | readonly (readonly ScatterLevelOfDetail[] | null)[] | null
  /**
   * Other scatters whose objects this one keeps clear of: no rock under a tree, no bush in a building's yard. A tile
   * waits for theirs to be placed, then leaves out its objects that would come closer to theirs than `distanceMeters`
   * (footprint to footprint); a tile of theirs placed again places this one's again. On the same tile only: objects on
   * either side of a tile's edge are not compared. The other scatter is not changed. Default: none.
   */
  avoid?: readonly ScatterAvoidance[]
}

/** `scatter.inspect()`, in `earth.inspect().plugins[name]`. */
export interface ScatterInspection {
  /** Terrain tiles that hold placed objects (drawn or kept for when they show again). */
  tiles: number
  /** Tiles drawn this frame: one draw call each, and one more per variant beyond the first that it holds. */
  tilesDrawn: number
  /** Tiles near enough that wait for their objects, being placed or queued. */
  tilesPending: number
  /** Objects placed on every tile held. */
  instances: number
  /** Objects drawn this frame, before the per-object fade with distance (with GPU culling: those tested, before it). */
  instancesDrawn: number
  /** Draw calls this frame: one per tile, variant and level of detail drawn. */
  drawCalls: number
  /** Impostors (`levelsOfDetail`) still baking: their level waits, the one before it standing in. */
  impostorsBaking: number
  /** Where objects are placed: in the worker, or on the main thread (no worker, or it failed). */
  placement: 'worker' | 'main thread'
  /**
   * How objects are culled: each on the GPU (`gpuCulling` on WebGPU; `instancesDrawn` then counts those tested, before
   * culling), or by tile only.
   */
  culling: 'gpu' | 'tiles'
}

/** The objects of one terrain tile, or of one mesh of a surface. */
interface TileScatter {
  /** The terrain tile, or the surface's mesh itself. */
  readonly tile: object
  readonly terrainMesh: Mesh
  /** The geometry it was placed on: a surface mesh given another is placed again. */
  readonly geometry: BufferGeometry
  readonly region: readonly number[]
  /** A surface's mesh rather than a terrain tile: no exaggeration, the highest of overlapping triangles. */
  readonly surface: boolean
  /** The mesh's world matrix it was placed for: a surface mesh moved since is placed again. */
  readonly matrixWorld: readonly number[]
  /** The request placing its objects, while one is out. */
  requestId: number | null
  /** The density map's weights over its region, once read (with a map); dropped once placed. */
  densityGrid: Float32Array | null
  /** The density map's numbers by name over its region, read with the weights (null without any). */
  propertyGrids: Record<string, Float32Array> | null
  /** The reading of the density map out for it, while one is. */
  samplingId: number | null
  /** When a failed reading of the density map may be tried again (`performance.now()`, milliseconds). */
  densityRetryAt: number
  /** Set once placed: an instanced mesh per variant holding objects (none for a variant without). */
  meshes: VariantMesh[] | null
  /** How many objects it holds, every variant together. */
  instanceCount: number
  /** The largest scale among the tile's objects (1 until placed), for culling a surface's mesh with them. */
  maximumScale: number
  /** The largest height offset among the tile's objects, in metres (0 until placed). */
  maximumHeightOffsetMeters: number
  /** The exaggeration its matrices are written for. */
  exaggeration: number
  /** The tile's distance from the camera this frame (to its bounding sphere), in metres. */
  distanceMeters: number
  /** The last frame it was visible. */
  seenFrame: number
  /** Which placement of the scatter it is, once placed (a number unique to it): an avoiding scatter compares it. */
  placement: number
  /** Per avoided scatter, the placement of its tile this one kept clear of (-1: none was placed), once requested. */
  avoided: Map<Scatter, number> | null
}

/** What the scatter reads of a 3DTilesRenderer tile. */
interface TerrainTile {
  boundingVolume?: { region?: number[] }
  engineData?: { scene?: Object3D | null }
}

interface TileEventDispatcher {
  addEventListener(type: 'dispose-model', listener: (event: { tile: TerrainTile }) => void): void
  removeEventListener(type: 'dispose-model', listener: (event: { tile: TerrainTile }) => void): void
}

export { scatterAttributeName }

/**
 * Reads the scatter's number `name` per object (`attributes`) in a material's nodes, as a float: such as
 * `material.colorNode = mix(leaves, autumn, scatterAttribute('hue'))`. Each object's value is fixed where it stands.
 * @example
 * import { scatterAttribute } from '@earthkit/scatter'
 * import { color, mix } from 'three/tsl'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * // The scatter declares `attributes: { hue: ['random'] }`.
 * const material = new MeshStandardNodeMaterial()
 * material.colorNode = mix(color('#4f7a3a'), color('#b5651d'), scatterAttribute('hue'))
 */
export const scatterAttribute = (name: string): Node<'float'> => {
  return attribute(scatterAttributeName(name), 'float') as unknown as Node<'float'>
}

/** A tile's objects of one variant: one instance per object, sorted by rank from high to low. */
interface VariantMesh {
  /** One instanced mesh per level of detail, sharing the per-object attributes. */
  levels: { mesh: InstancedMesh; level: ScatterLevel }[]
  /** Per object: its height as a vector, which exaggeration scales. */
  lifts: Float32Array
  ranks: Float32Array
  /** Per object: its origin and rank (4), and its matrix (16), in the tile mesh's frame, as drawn (lifted). */
  instances: Float32Array
  matrices: Float32Array
  /** Its range in the variant's pool, with GPU culling. */
  culling: CullingHandle | null
}

/** One level of detail of one variant: drawn for the objects from `startMeters` to `endMeters` from the camera. */
interface ScatterLevel {
  /** Its object, or for an impostor the quad drawn per object. */
  readonly geometry: BufferGeometry
  readonly material: NodeMaterial
  readonly startMeters: number
  readonly endMeters: number
  /** Its switch distances as its material reads them: an impostor not yet baked holds them off. */
  readonly band: LevelBand
  /** Its baked views, for an impostor level. */
  readonly impostor: ScatterImpostor | null
  /** The contact shadows' discs, drawn under the objects of every level (not a level of detail). */
  readonly contactShadow?: boolean
  /**
   * For an impostor level: whether its shader compiled, whether it took over (baked and compiled), and the check that
   * hands over once both are true (`holdImpostors`).
   */
  readonly impostorState: { compiled: boolean; released: boolean; update: () => void } | null
}

/** Per object, from its instance matrix: its +y axis (unit) with its scale, and its +z and +x axes (unit). */
const objectAxes = (matrices: Float32Array): { up: InstancedBufferAttribute; forward: InstancedBufferAttribute; right: InstancedBufferAttribute } => {
  const count = matrices.length / 16
  const up = new Float32Array(count * 4)
  const forward = new Float32Array(count * 3)
  const right = new Float32Array(count * 3)

  for (let index = 0; index < count; index++) {
    const m = index * 16
    const xx = matrices[m]!,
      xy = matrices[m + 1]!,
      xz = matrices[m + 2]!
    const xLength = Math.hypot(xx, xy, xz)
    const xInverse = xLength > 0 ? 1 / xLength : 0

    right[index * 3] = xx * xInverse
    right[index * 3 + 1] = xy * xInverse
    right[index * 3 + 2] = xz * xInverse
    const yx = matrices[m + 4]!,
      yy = matrices[m + 5]!,
      yz = matrices[m + 6]!
    const zx = matrices[m + 8]!,
      zy = matrices[m + 9]!,
      zz = matrices[m + 10]!
    const scale = Math.hypot(yx, yy, yz)
    const zLength = Math.hypot(zx, zy, zz)
    const inverse = scale > 0 ? 1 / scale : 0
    const zInverse = zLength > 0 ? 1 / zLength : 0

    up[index * 4] = yx * inverse
    up[index * 4 + 1] = yy * inverse
    up[index * 4 + 2] = yz * inverse
    up[index * 4 + 3] = scale
    forward[index * 3] = zx * zInverse
    forward[index * 3 + 1] = zy * zInverse
    forward[index * 3 + 2] = zz * zInverse
  }

  return { up: new InstancedBufferAttribute(up, 4), forward: new InstancedBufferAttribute(forward, 3), right: new InstancedBufferAttribute(right, 3) }
}

/** Per object, for its contact shadow: the ground's normal under it (unit, xyz) and its scale (w), in the tile mesh's frame. */
const GROUND_ATTRIBUTE = 'scatterGround'
/** Per object, for its contact shadow: where the ground is from its origin, in the tile mesh's frame (xyz), and mesh units per metre (w). */
const GROUND_OFFSET_ATTRIBUTE = 'scatterGroundOffset'

/** What a variant's culling pool holds for these levels and the app's attributes. */
const cullingLayout = (levels: readonly ScatterLevel[], attributeNames: readonly string[]): CullingLayout => {
  return {
    levels: levels.map(({ geometry }) => ({ count: geometry.index?.count ?? geometry.getAttribute('position').count, indexed: geometry.index !== null })),
    attributeNames: attributeNames.map(scatterAttributeName),
    impostor: levels.some(level => level.impostor !== null),
    shadow: levels.some(level => level.contactShadow === true),
    // Where each level after the first takes over: its material's own uniform (held off with its impostor).
    switches: levels
      .filter(level => level.contactShadow !== true)
      .slice(1)
      .map(level => level.band.start ?? NEVER_SWITCHES),
  }
}

/** A level's geometry drawing a tile's objects from its pool. */
const poolGeometry = (pool: CullingPool, handle: CullingHandle, level: ScatterLevel, levelIndex: number): BufferGeometry => {
  return pool.createGeometry(handle, levelIndex, level.geometry, level.impostor !== null, level.contactShadow === true)
}

/** A geometry's widest reach from its vertical axis (y), in metres at scale 1. */
const horizontalRadius = (geometry: BufferGeometry): number => {
  const positions = geometry.getAttribute('position')
  let reach = 0

  for (let index = 0; index < (positions?.count ?? 0); index++) reach = Math.max(reach, Math.hypot(positions!.getX(index), positions!.getZ(index)))

  return Math.max(reach, 1e-3)
}

/**
 * The material of the contact shadows: a disc per object lying on the ground under it (its normal there), a little
 * above it to stay in front, dark under it and soft to its edge, shrinking with the object as it fades, and
 * faded out over the last quarter of `distance`. Transparent, writing no depth.
 */
const createContactShadowMaterial = (
  objectRadius: number,
  uniforms: FadeUniforms,
  shadow: { opacity: Node<'float'>; radius: Node<'float'>; distance: Node<'float'> },
): NodeMaterial => {
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x000000 })
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const ground = attribute(GROUND_ATTRIBUTE, 'vec4')
  const normal = normalize(ground.xyz)
  const { size } = objectFade(instance.xyz, instance.w, uniforms, null)
  const groundOffset = attribute(GROUND_OFFSET_ATTRIBUTE, 'vec4')
  const center = instance.xyz.add(groundOffset.xyz)
  const distance = modelViewMatrix.mul(vec4(center, 1)).xyz.length()
  // Two axes on the ground, from whichever world axis is least along the normal.
  const helper = select(abs(normal.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0))
  const tangent = normalize(cross(helper, normal))
  const bitangent = cross(normal, tangent)
  const corner = positionGeometry.xy
  // A uniform, not a constant: the shader is the same for every geometry and scatter (one pipeline).
  const radius = shadow.radius.mul(uniform(objectRadius)).mul(ground.w).mul(size)
  // Lifted off the ground by a little more with distance, so depth precision keeps it in front.
  const lift = distance.mul(0.002).add(0.03).mul(groundOffset.w)

  material.positionNode = center.add(normal.mul(lift)).add(tangent.mul(corner.x).add(bitangent.mul(corner.y)).mul(radius))
  const fromCenter = varying(corner, 'scatterShadowCorner').length()
  // Full over the inner third (mostly under the object), soft out to the edge.
  const falloff = float(1).sub(smoothstep(0.35, 1, fromCenter))
  const fade = float(1).sub(smoothstep(shadow.distance.mul(0.75), shadow.distance, varying(distance, 'scatterShadowDistance')))

  material.opacityNode = falloff.mul(shadow.opacity).mul(fade)

  return material
}

let sharedImpostorQuad: BufferGeometry | null = null

/** The quad an impostor draws per object: corners at ±1, two triangles, shared by every impostor level. */
const impostorQuad = (): BufferGeometry => {
  if (sharedImpostorQuad === null) {
    sharedImpostorQuad = new BufferGeometry()
    sharedImpostorQuad.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
    sharedImpostorQuad.setIndex([0, 1, 2, 0, 2, 3])
  }

  return sharedImpostorQuad
}

/** A float uniform node, its value set from the CPU. */
type FloatUniform = Node<'float'> & { value: number }

/** Per object, for an impostor: the object's +y axis (unit, xyz) and its scale (w), in the tile mesh's frame. */
const IMPOSTOR_UP_ATTRIBUTE = 'scatterImpostorUp'
/** Per object, for an impostor: the object's +x axis (unit), in the tile mesh's frame. */
const IMPOSTOR_RIGHT_ATTRIBUTE = 'scatterImpostorRight'
/** Per object, for an impostor: the object's +z axis (unit), in the tile mesh's frame. */
const IMPOSTOR_FORWARD_ATTRIBUTE = 'scatterImpostorForward'
/** A switch distance standing for none: past any distance drawn. */
const NO_SWITCH_METERS = 1e12

/** The per-instance attribute the material reads: the object's origin in the tile mesh's frame (xyz) and its rank (w). */
const INSTANCE_ATTRIBUTE = 'scatterInstance'
/** Tiles kept, out of view, with their objects placed, so panning back does not place them again. */
const MAXIMUM_HIDDEN_TILES = 64
/** Tiles each scatter has out in the worker at once: enough to keep it busy, few enough that the nearest go first. */
const REQUESTS_IN_FLIGHT = 2
/** Tiles each scatter may have reading its density map at once (fetching tiles), besides those in the worker. */
const SAMPLES_IN_FLIGHT = 4
/** The density map's grid over a terrain tile, per side: about 20 m cells on the nearest tiles. */
const DENSITY_GRID_SIZE = 128
/** How long a tile waits before reading its density map again after a failed reading, in milliseconds. */
const DENSITY_RETRY_MILLISECONDS = 3000

/** A switch distance never reached, for a level without one. */
const NEVER_SWITCHES = uniform(NO_SWITCH_METERS)

let defaultNameCount = 0
/** Request ids, unique across scatters, which share workers. */
let nextRequestId = 0

/**
 * One placement worker shared by every scatter started with the same `createWorker`: a single extra thread however many
 * kinds of objects are scattered, so placing never crowds out the terrain's own workers. Ended when its last scatter is removed.
 */
class SharedPlacementWorker {
  protected static readonly workers = new Map<() => Worker, SharedPlacementWorker>()
  protected readonly users = new Set<Scatter>()
  /** The scatter waiting for each request out. */
  protected readonly requests = new Map<number, Scatter>()
  /** Who posted each request, kept until the worker answers it even when the answer is no longer wanted. */
  protected readonly owners = new Map<number, Scatter>()
  /** Requests each scatter posted that the worker has not answered yet, wanted or not. */
  protected readonly posted = new Map<Scatter, number>()
  protected readonly worker: Worker

  static acquire(createWorker: () => Worker, user: Scatter): SharedPlacementWorker {
    let shared = SharedPlacementWorker.workers.get(createWorker)

    if (shared === undefined) {
      shared = new SharedPlacementWorker(createWorker)
      SharedPlacementWorker.workers.set(createWorker, shared)
    }

    shared.users.add(user)

    return shared
  }

  protected constructor(protected readonly createWorker: () => Worker) {
    this.worker = createWorker()
    this.worker.onmessage = ({ data }: MessageEvent<PlacementResponse>) => {
      const owner = this.owners.get(data.id)

      this.owners.delete(data.id)
      if (owner !== undefined) this.posted.set(owner, Math.max(0, (this.posted.get(owner) ?? 0) - 1))

      const user = this.requests.get(data.id)

      this.requests.delete(data.id)
      user?.respond(data)
    }
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here.
    this.worker.onerror = event => {
      event.preventDefault?.()
      this.end()
      for (const user of [...this.users]) user.failWorker(event.message ?? 'it did not load')
    }
  }

  post(request: PlacementRequest, user: Scatter): void {
    this.requests.set(request.id, user)
    this.owners.set(request.id, user)
    this.posted.set(user, (this.posted.get(user) ?? 0) + 1)
    this.worker.postMessage(request, placementRequestTransferables(request))
  }

  /** Requests `user` posted that the worker is still working through. */
  outstanding(user: Scatter): number {
    return this.posted.get(user) ?? 0
  }

  release(user: Scatter): void {
    this.users.delete(user)
    this.posted.delete(user)
    for (const [id, waiting] of this.requests) if (waiting === user) this.requests.delete(id)

    if (this.users.size === 0) this.end()
  }

  protected end(): void {
    if (SharedPlacementWorker.workers.get(this.createWorker) === this) SharedPlacementWorker.workers.delete(this.createWorker)

    this.worker.terminate()
  }
}

/**
 * Starts the scatter worker shipped with the package. Bundlers that do not follow `new Worker(new URL(…, import.meta.url))`
 * can pass their own factory as `createWorker`.
 * @example
 * import { createScatterWorker, Scatter } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 *
 * const trees = new Scatter({ geometry: new ConeGeometry(2, 8, 6).translate(0, 4, 0), createWorker: createScatterWorker })
 * earth.addPlugin(trees)
 */
export const createScatterWorker = (): Worker => {
  // The build rewrites this path to the bundled worker (dist/scatter-worker.js).
  return new Worker(new URL('./scatterWorker.ts', import.meta.url), { type: 'module', name: 'earthkit scatter' })
}

/**
 * Objects scattered on the terrain as a plugin: the app's geometry (trees, rocks, anything), placed by procedural rules (slope,
 * elevation, patches) with no input, drawn instanced per terrain tile and thinned with distance.
 *
 * Every terrain tile near enough places its objects, in a worker, from a seeded grid over the globe (see
 * `placement.ts`), so a place keeps the same objects at every level of detail and across sessions. A tile is one draw
 * call per variant; the objects it draws are those its distance calls for (more near the camera, fewer far), each fading out at its
 * own distance. Tiles out of view are culled with the terrain. Objects follow the terrain's exaggeration, and are hidden
 * on the flat map.
 *
 * @example
 * import { Scatter } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const treeGeometry = new ConeGeometry(2, 8, 6).translate(0, 4, 0)
 * const treeMaterial = new MeshStandardNodeMaterial({ color: '#2d5a32', roughness: 0.9 })
 * const trees = new Scatter({ geometry: treeGeometry, material: treeMaterial, density: 0.9, slopeDegrees: [0, 30] })
 * earth.addPlugin(trees)
 */
export class Scatter implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  /** The object scattered: the first of `geometries`. */
  readonly geometry: BufferGeometry
  /** The objects scattered, the variants `variant` picks among (one unless several were passed). */
  readonly geometries: readonly BufferGeometry[]
  /** The material objects are drawn with: the first of `materials`. */
  readonly material: NodeMaterial
  /** The materials, one per geometry (clones of those passed, with the fade with distance), of its nearest level of detail. */
  readonly materials: readonly NodeMaterial[]
  readonly maximumInstancesPerTile: number
  /** Per geometry, its levels of detail from the nearest: the geometry itself, then those of `levelsOfDetail`. */
  protected readonly levels: readonly (readonly ScatterLevel[])[]
  /** The impostors this scatter made (from `impostor: true` or options), baked on its first frame and disposed with it. */
  protected readonly ownedImpostors: ScatterImpostor[] = []
  /** Each material's background compilation group (see the constructor). */
  protected readonly compilationGroups = new Map<NodeMaterial, BackgroundCompilationGroup>()
  protected settingsValue: ScatterSettings
  protected readonly createWorker: (() => Worker) | null
  /** The worker this scatter shares with the others started by the same `createWorker`, once it placed a tile. */
  protected worker: SharedPlacementWorker | null = null
  protected workerFailed = false
  protected readonly group = new Group()
  protected readonly tiles = new Map<object, TileScatter>()
  /** Requests out, by id: the tile they place. */
  protected readonly requests = new Map<number, TileScatter>()
  protected densityMapValue: ScatterDensitySampler | null
  /** The density map a failure was last reported for, so each map warns once. */
  protected warnedDensityMap: ScatterDensitySampler | null = null
  /** Tiles reading the density map, before their request goes out. */
  protected sampling = 0
  protected readonly fullDensityDistance = uniform(0)
  protected readonly maximumDistance = uniform(0)
  protected readonly thinningCompensation = uniform(0)
  protected readonly levelOfDetailCrossfade = uniform(0)
  protected readonly groundTintUniforms = createGroundTintUniforms()
  protected readonly contactShadowOpacity = uniform(0)
  protected readonly contactShadowRadius = uniform(1)
  protected readonly contactShadowDistance = uniform(300)
  protected readonly wind: WindUniforms = { lean: uniform(0), north: uniform(0), east: uniform(1), phase: uniform(0) }
  /** Instances drawn this frame by levels that sway (not impostors): while any, frames keep coming with wind on. */
  protected swayingDrawn = 0
  /** Per-object culling on the GPU, while in use (`gpuCulling` on WebGPU): the tiles then draw from its pools. */
  protected culling: GpuCulling | null = null
  /** The culling's bounding radius per object, in metres at scale 1 (with the wind and the contact shadows). */
  protected readonly cullingRadius = uniform(1)
  /** How far the contact shadows reach from an object's origin, in metres (0 without them). */
  protected readonly cullingShadowReach = uniform(0)
  /** 1 while two adjacent crossfades of a variant overlap (switch distances close together), else 0. */
  protected readonly cullingCrossfadesOverlap = uniform(0)
  /** Per geometry, its contact shadows' disc: a quad, and a material with the object's radius. */
  protected readonly shadowLevels: readonly ScatterLevel[]
  /** The plugin context while installed, to register the ground tint once it is first set. */
  protected context: PluginContext | null = null
  /** Removes the ground tint's terrain shading, while registered. */
  protected removeGroundTint: (() => void) | null = null
  protected earth: Earth | null = null
  protected terrain: Terrain | null = null
  protected frame = 0
  protected statistics: ScatterInspection = {
    tiles: 0,
    tilesDrawn: 0,
    tilesPending: 0,
    instances: 0,
    instancesDrawn: 0,
    drawCalls: 0,
    impostorsBaking: 0,
    placement: 'worker',
    culling: 'tiles',
  }

  protected readonly onDisposeModel = ({ tile }: { tile: TerrainTile }): void => this.disposeTile(tile)
  protected surfaceValue: Object3D | null
  /** The surface's meshes this frame, and the set of them (reused). */
  protected readonly surfaceMeshes: Mesh[] = []
  protected readonly walked = new Set<object>()
  /** The scatters this one keeps clear of (`avoid`). */
  protected avoidList: readonly Required<ScatterAvoidance>[] = []
  /** The installed scatters keeping clear of this one: told when a tile of this one is placed. */
  protected readonly avoidedBy = new Set<Scatter>()
  /** Per geometry, its widest reach from its axis (y) at scale 1, in metres: its footprint, for `avoid` and contact shadows. */
  protected readonly footprintRadii: readonly number[]
  /** Counts the tiles placed, to tell placements apart. */
  protected placements = 0
  protected readonly tilePlacedListeners = new Set<(event: ScatterTileEvent) => void>()
  protected readonly tileRemovedListeners = new Set<(event: ScatterTileEvent) => void>()
  /** The object's reach from its base, in metres, at scale 1: how far beyond a surface's sphere it may stand out. */
  protected readonly objectRadius: number

  constructor({
    name,
    geometry,
    material,
    maximumInstancesPerTile = 16_384,
    createWorker = createScatterWorker,
    densityMap = null,
    surface = null,
    levelsOfDetail = null,
    avoid = [],
    ...settings
  }: ScatterOptions) {
    const geometries: readonly BufferGeometry[] = Array.isArray(geometry) ? geometry : [geometry as BufferGeometry]

    if (geometries.length === 0 || geometries.some(each => (each as Partial<BufferGeometry> | undefined)?.isBufferGeometry !== true)) {
      throw new Error(
        'Scatter: geometry is required: pass the object to scatter, a BufferGeometry standing on y = 0 with +y up, in metres (the package ships none), or an array of them.',
      )
    }

    if (!(maximumInstancesPerTile >= 1)) throw new Error(`Scatter: maximumInstancesPerTile must be 1 or more, got ${maximumInstancesPerTile}.`)

    const materials: readonly (Material | undefined)[] = Array.isArray(material) ? material : geometries.map(() => material as Material | undefined)

    if (materials.length !== geometries.length) {
      throw new Error(
        `Scatter: material must be one material, or an array with one per geometry; got ${materials.length} materials for ${geometries.length} geometries.`,
      )
    }

    if (materials.some(each => each !== undefined && (each as Partial<NodeMaterial>).isNodeMaterial !== true)) {
      throw new Error('Scatter: material must be a node material (MeshStandardNodeMaterial from three/webgpu), not a classic one such as MeshStandardMaterial.')
    }

    const levelLists = resolveLevelsOfDetail(levelsOfDetail, geometries.length)

    this.name = name ?? (++defaultNameCount === 1 ? '@earthkit/scatter' : `@earthkit/scatter-${defaultNameCount}`)
    this.geometries = geometries
    this.geometry = geometries[0]!
    const uniforms: FadeUniforms = {
      fullDensityDistance: this.fullDensityDistance,
      maximumDistance: this.maximumDistance,
      thinningCompensation: this.thinningCompensation,
      crossfade: this.levelOfDetailCrossfade,
      wind: this.wind,
    }
    // One clone per material passed for the geometries drawn alike at every distance, which share it; a level of
    // detail has its own (its switch distances are its own uniforms).
    const clones = new Map<unknown, NodeMaterial>()

    this.levels = geometries.map((each, index) => {
      const source = materials[index]
      const simpler = levelLists[index] ?? []
      const levels: ScatterLevel[] = []

      for (let at = 0; at <= simpler.length; at++) {
        const spec = at === 0 ? null : simpler[at - 1]!
        const startMeters = spec?.distanceMeters ?? 0
        const endMeters = at === simpler.length ? Infinity : simpler[at]!.distanceMeters
        const band: LevelBand = {
          start: startMeters > 0 ? (uniform(startMeters) as FloatUniform) : null,
          end: endMeters < Infinity ? (uniform(endMeters) as FloatUniform) : null,
        }

        if (spec?.impostor !== undefined) {
          const given = spec.impostor
          const options: ScatterImpostorOptions = given === true || given instanceof ScatterImpostor ? {} : given
          const impostor =
            given instanceof ScatterImpostor
              ? given
              : new ScatterImpostor({ ...options, geometry: options.geometry ?? each, material: options.material ?? source })

          if (!(given instanceof ScatterImpostor)) this.ownedImpostors.push(impostor)

          const material = createImpostorMaterial(impostor, (impostor.material ?? source) as NodeMaterial | undefined, uniforms, band)

          levels.push({
            geometry: impostorQuad(),
            material,
            startMeters,
            endMeters,
            band,
            impostor,
            impostorState: { compiled: false, released: false, update: () => {} },
          })
          continue
        }

        const geometry = spec?.geometry ?? each
        const levelMaterial = spec?.material ?? source
        const vertexColors = geometry.hasAttribute('color')
        let material: NodeMaterial

        if (simpler.length === 0) {
          const key = levelMaterial ?? (vertexColors ? 'default with vertex colours' : 'default')

          material = clones.get(key) ?? createFadingMaterial(levelMaterial as NodeMaterial | undefined, vertexColors, uniforms)
          clones.set(key, material)
        } else {
          // Objects still by the time impostors (drawn upright) take over: no doubled crown across the crossfade.
          const impostorSpec = simpler.find(each => each.impostor !== undefined)
          const stillFrom = impostorSpec === undefined ? null : (uniform(impostorSpec.distanceMeters) as FloatUniform)

          material = createFadingMaterial(levelMaterial as NodeMaterial | undefined, vertexColors, uniforms, band, stillFrom)
        }

        levels.push({ geometry, material, startMeters, endMeters, band, impostor: null, impostorState: null })
      }

      return levels
    })
    this.materials = this.levels.map(levels => levels[0]!.material)
    this.footprintRadii = geometries.map(horizontalRadius)
    this.shadowLevels = geometries.map((each, index) => {
      const band: LevelBand = { start: null, end: null }
      const material = createContactShadowMaterial(this.footprintRadii[index]!, uniforms, {
        opacity: this.contactShadowOpacity,
        radius: this.contactShadowRadius,
        distance: this.contactShadowDistance,
      })

      compileInBackground(material, { onlyBeforeFirstDraw: true })

      return { geometry: impostorQuad(), material, startMeters: 0, endMeters: Infinity, band, impostor: null, impostorState: null, contactShadow: true }
    })
    // Objects appear with their tiles: until the shader has compiled, they wait rather than stall the frame. Once drawn,
    // a later change of shader compiles at once, so what is on screen never disappears; the group is shared with the
    // other scatters whose clones build the same pipelines (the same material, the same kind of distance band and
    // geometry attributes), which an undrawn one would otherwise start compiling in the background under the drawn one's objects.
    const compiled = new Map<NodeMaterial, { sourceKey: object; band: string; signatures: Set<string> }>()

    this.levels.forEach((levels, index) => {
      levels.forEach((level, levelIndex) => {
        const source = (levelIndex === 0 ? undefined : levelLists[index]![levelIndex - 1]!.material) ?? materials[index]
        let entry = compiled.get(level.material)

        if (entry === undefined) {
          const sourceKey = level.impostor ?? source ?? (level.material.vertexColors ? DEFAULT_VERTEX_COLOURS_KEY : DEFAULT_KEY)

          compiled.set(
            level.material,
            (entry = {
              sourceKey,
              band: `${level.impostor !== null ? 'impostor' : ''}${level.band.start !== null ? 'from' : ''}${level.band.end !== null ? 'to' : ''}`,
              signatures: new Set(),
            }),
          )
        }

        entry.signatures.add(attributeSignature(level.geometry))
      })
    })
    for (const [clone, { sourceKey, band, signatures }] of compiled) {
      const group = compilationGroup(sourceKey, `${band}|${[...signatures].sort().join(';')}`)

      this.compilationGroups.set(clone, group)
      compileInBackground(clone, { onlyBeforeFirstDraw: group })
    }

    this.material = this.materials[0]!
    this.maximumInstancesPerTile = Math.floor(maximumInstancesPerTile)
    this.createWorker = createWorker
    this.densityMapValue = densityMap
    this.surfaceValue = surface
    this.objectRadius = Math.max(
      ...this.levels.flat().map(({ geometry: each, impostor }) => {
        if (impostor !== null) return impostor.center.length() + impostor.viewRadius

        if (each.boundingSphere === null) each.computeBoundingSphere()

        return (each.boundingSphere?.center.length() ?? 0) + (each.boundingSphere?.radius ?? 0)
      }),
    )
    this.settingsValue = resolveScatterSettings(settings)
    this.applyDistances()
    this.group.name = this.name
    this.avoidList = this.resolveAvoid(avoid)
  }

  /**
   * Calls `listener` each time a tile's objects are placed (and placed again), once its meshes exist: to add colliders,
   * pick targets or count objects. Returns the function that stops it.
   */
  onTilePlaced(listener: (event: ScatterTileEvent) => void): () => void {
    this.tilePlacedListeners.add(listener)

    return () => this.tilePlacedListeners.delete(listener)
  }

  /** Calls `listener` each time a placed tile's objects go (the tile unloaded, or placed again under new settings). Returns the function that stops it. */
  onTileRemoved(listener: (event: ScatterTileEvent) => void): () => void {
    this.tileRemovedListeners.add(listener)

    return () => this.tileRemovedListeners.delete(listener)
  }

  /**
   * The placed objects within `radiusMeters` of a point in world coordinates, nearest first, at most `limit`: every
   * object placed on the tiles seen last frame, including those thinned out with distance (they show as the camera nears).
   * Positions are where the objects are drawn (exaggeration included). For a geographic point, convert it with the
   * earth (`earth.camera.toScenePosition(position)`, or the terrain's height sampling).
   */
  objectsWithin(center: Vector3, radiusMeters: number, limit = Number.POSITIVE_INFINITY): ScatterObject[] {
    if (!(radiusMeters >= 0)) throw new Error(`Scatter "${this.name}": objectsWithin needs a radius of 0 metres or more, got ${radiusMeters}.`)

    const found: ScatterObject[] = []
    const point = new Vector3()
    const tileSphere = new Sphere()

    this.group.updateWorldMatrix(true, true)
    for (const state of this.tiles.values()) {
      // Only the tiles seen this frame: a tile hidden since (a parent the terrain refined) holds the same objects as the
      // tiles that replaced it, at its old exaggeration.
      if (state.meshes === null || state.meshes.length === 0 || state.seenFrame !== this.frame) continue

      // The tile as a whole first, from its mesh's bounding sphere grown by its objects and the exaggeration's lift.
      const geometry = state.terrainMesh.geometry

      if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

      if (geometry.boundingSphere !== null) {
        tileSphere.copy(geometry.boundingSphere).applyMatrix4(state.terrainMesh.matrixWorld)
        const lift = Math.abs(state.exaggeration - 1) * Math.max(Math.abs(state.region[4] ?? 0), Math.abs(state.region[5] ?? 0))

        if (
          tileSphere.center.distanceTo(center) >
          tileSphere.radius + radiusMeters + lift + state.maximumHeightOffsetMeters + this.objectRadius * state.maximumScale
        ) {
          continue
        }
      }

      for (const { levels, ranks, instances, matrices } of state.meshes) {
        const mesh = levels[0]!.mesh
        const elements = mesh.matrixWorld.elements
        // Metres per mesh unit, from the mesh's world matrix (a surface may be scaled).
        const metersPerUnit = Math.hypot(elements[0]!, elements[1]!, elements[2]!)
        const variant = Math.max(
          0,
          this.levels.findIndex(each => each[0] === levels[0]!.level),
        )

        for (let index = 0; index < ranks.length; index++) {
          point.set(instances[index * 4]!, instances[index * 4 + 1]!, instances[index * 4 + 2]!).applyMatrix4(mesh.matrixWorld)
          const distanceMeters = point.distanceTo(center)

          if (distanceMeters > radiusMeters) continue

          const scale = Math.hypot(matrices[index * 16]!, matrices[index * 16 + 1]!, matrices[index * 16 + 2]!) * metersPerUnit

          found.push({ position: point.clone(), distanceMeters, variant, scale, tile: state.tile })
        }
      }
    }

    found.sort((first, second) => first.distanceMeters - second.distanceMeters)
    if (found.length > limit) found.length = Math.max(0, Math.floor(limit))

    return found
  }

  /** The scatters this one keeps clear of, with the gap to each. */
  get avoid(): readonly Required<ScatterAvoidance>[] {
    return this.avoidList
  }

  /**
   * Keeps clear of other scatters' objects (`ScatterOptions.avoid`), or of none with an empty array: every tile's objects
   * are placed again when they change. The same scatters and gaps change nothing, so a new array each render is fine.
   * Two scatters cannot avoid each other: to move `avoid` from one to the other, clear it on the first before setting it
   * on the second.
   */
  setAvoid(avoid: readonly ScatterAvoidance[]): void {
    const next = this.resolveAvoid(avoid)

    if (
      next.length === this.avoidList.length &&
      next.every((each, index) => each.scatter === this.avoidList[index]!.scatter && each.distanceMeters === this.avoidList[index]!.distanceMeters)
    ) {
      return
    }

    if (this.context !== null) for (const { scatter } of this.avoidList) scatter.avoidedBy.delete(this)

    this.avoidList = next
    if (this.context !== null) for (const { scatter } of this.avoidList) scatter.avoidedBy.add(this)

    this.clearTiles()
    this.earth?.requestFrame()
  }

  /** The avoidances checked, with their defaults: errors name the fix. */
  protected resolveAvoid(avoid: readonly ScatterAvoidance[]): Required<ScatterAvoidance>[] {
    if (!Array.isArray(avoid)) {
      throw new Error(`Scatter "${this.name}": avoid must be an array of { scatter, distanceMeters }, such as [{ scatter: trees, distanceMeters: 2 }].`)
    }

    return avoid.map(({ scatter, distanceMeters = 0 }) => {
      if (!(scatter instanceof Scatter)) {
        throw new Error(`Scatter "${this.name}": each avoid entry needs a scatter (a Scatter plugin, such as the ref of a <Scatter>).`)
      }

      if (scatter === this) throw new Error(`Scatter "${this.name}": a scatter cannot avoid itself; spacingMeters spaces its own objects.`)

      if (!(distanceMeters >= 0) || !Number.isFinite(distanceMeters)) {
        throw new Error(`Scatter "${this.name}": avoid's distanceMeters must be a finite number of metres, 0 or more, got ${distanceMeters}.`)
      }

      if (scatter.keepsClearOf(this)) {
        throw new Error(
          `Scatter "${this.name}" and "${scatter.name}" would wait for each other's tiles: only one of two scatters can avoid the other. Keep the avoid on the one placed around the other.`,
        )
      }

      return { scatter, distanceMeters }
    })
  }

  /** Whether this scatter keeps clear of another, directly or through those it avoids. */
  protected keepsClearOf(other: Scatter, seen = new Set<Scatter>()): boolean {
    if (seen.has(this)) return false

    seen.add(this)

    return this.avoidList.some(({ scatter }) => scatter === other || scatter.keepsClearOf(other, seen))
  }

  /** The settings in effect: the defaults, overridden by those passed. */
  get settings(): Readonly<ScatterSettings> {
    return this.settingsValue
  }

  /**
   * Changes the settings: the defaults, overridden by `settings` (settings left out go back to their defaults). Distances
   * apply at once; placement rules place every tile's objects again.
   */
  setSettings(settings: Partial<ScatterSettings>): void {
    const next = resolveScatterSettings(settings)
    // Contact shadows turned on or off add or remove their meshes: every tile is placed again.
    const shadowsToggled = next.contactShadowOpacity > 0 !== this.settingsValue.contactShadowOpacity > 0
    const replace =
      shadowsToggled ||
      next.gpuCulling !== this.settingsValue.gpuCulling ||
      PLACEMENT_KEYS.some(key => JSON.stringify(next[key]) !== JSON.stringify(this.settingsValue[key]))

    this.settingsValue = next
    this.applyDistances()
    if (replace) this.clearTiles()

    if (this.culling !== null) this.culling.version++

    this.earth?.requestFrame()
  }

  /** The density map in effect, or null for the procedural patches. */
  get densityMap(): ScatterDensitySampler | null {
    return this.densityMapValue
  }

  /** The object whose meshes objects stand on, or null for the terrain. */
  get surface(): Object3D | null {
    return this.surfaceValue
  }

  /** Places objects on the meshes of an object (or on the terrain with null): every object is placed again. */
  setSurface(surface: Object3D | null): void {
    if (surface === this.surfaceValue) return

    this.surfaceValue = surface
    this.applyGroundTint()
    this.clearTiles()
    this.earth?.requestFrame()
  }

  /** Places objects from a density map (or the procedural patches with null): every tile's objects are placed again. */
  setDensityMap(densityMap: ScatterDensitySampler | null): void {
    if (densityMap === this.densityMapValue) return

    this.densityMapValue = densityMap
    this.applyGroundTint()
    this.clearTiles()
    this.earth?.requestFrame()
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    this.context = context
    this.applyGroundTint()
    context.addObject(this.group)
    context.onUpdate(frame => this.update(frame))
    const stopWaiting = this.holdImpostors()

    for (const { scatter } of this.avoidList) scatter.avoidedBy.add(this)

    context.onDispose(() => {
      stopWaiting()
      for (const { scatter } of this.avoidList) scatter.avoidedBy.delete(this)

      for (const avoider of [...this.avoidedBy]) avoider.avoidedRemoved(this)

      // The context undoes its registrations itself.
      this.context = null
      this.removeGroundTint = null
      this.attachTerrain(null)
      this.worker?.release(this)
      this.worker = null
      this.useCulling(false)
      this.earth = null
      this.statistics = {
        tiles: 0,
        tilesDrawn: 0,
        tilesPending: 0,
        instances: 0,
        instancesDrawn: 0,
        drawCalls: 0,
        impostorsBaking: 0,
        placement: this.statistics.placement,
        culling: this.statistics.culling,
      }
    })
  }

  uninstall(): void {
    for (const level of new Set([...this.levels.flat(), ...this.shadowLevels].map(each => each.material))) level.dispose()

    for (const impostor of this.ownedImpostors) impostor.dispose()
  }

  /**
   * Holds each impostor level off until it can draw, the level before it standing in: its views baked and its shader
   * compiled (it is drawn collapsed meanwhile, which asks for the pipeline and costs no fragments). Returns the function
   * that stops waiting, for when the scatter is removed (installed again, it holds again).
   */
  protected holdImpostors(): () => void {
    const stops: (() => void)[] = []

    for (const levels of this.levels) {
      levels.forEach((level, at) => {
        const impostor = level.impostor

        if (impostor === null) return

        const previous = levels[at - 1]!
        const state = level.impostorState!
        const update = (state.update = (): void => {
          state.released = state.compiled && impostor.baked
          level.band.start!.value = state.released ? level.startMeters : NO_SWITCH_METERS
          previous.band.end!.value = state.released ? previous.endMeters : NO_SWITCH_METERS
          // The culling packs by these distances: it runs again even under a still camera.
          if (this.culling !== null) this.culling.version++

          if (state.released) this.earth?.requestFrame()
        })

        state.compiled = false
        update()
        compileInBackground(level.material, {
          // Always in the background (not only before the first draw), so that installed again it still reports ready.
          onlyBeforeFirstDraw: false,
          onReady: () => {
            state.compiled = true
            update()
          },
        })
        stops.push(impostor.onBaked(update))
      })
    }

    return () => stops.forEach(stop => stop())
  }

  inspect(): ScatterInspection {
    const baking = new Set(
      this.levels.flat().flatMap(level => (level.impostor !== null && !level.impostor.baked && !level.impostor.failed ? [level.impostor] : [])),
    ).size

    return { ...this.statistics, tiles: this.tiles.size, impostorsBaking: baking }
  }

  /** Starts or stops culling on the GPU: the tiles placed for the other way are placed again. */
  protected useCulling(on: boolean): void {
    if (on === (this.culling !== null)) return

    this.clearTiles()
    this.culling?.dispose()
    this.culling = on
      ? new GpuCulling(
          {
            fullDensityDistance: this.fullDensityDistance,
            maximumDistance: this.maximumDistance,
            thinningCompensation: this.thinningCompensation,
            radius: this.cullingRadius,
            shadowReach: this.cullingShadowReach,
            crossfade: this.levelOfDetailCrossfade,
            crossfadesOverlap: this.cullingCrossfadesOverlap,
          },
          {
            instance: INSTANCE_ATTRIBUTE,
            up: IMPOSTOR_UP_ATTRIBUTE,
            forward: IMPOSTOR_FORWARD_ATTRIBUTE,
            right: IMPOSTOR_RIGHT_ATTRIBUTE,
            ground: GROUND_ATTRIBUTE,
            groundOffset: GROUND_OFFSET_ATTRIBUTE,
          },
        )
      : null
  }

  protected applyDistances(): void {
    this.fullDensityDistance.value = this.settingsValue.fullDensityDistanceMeters
    this.maximumDistance.value = this.settingsValue.maximumDistanceMeters
    this.thinningCompensation.value = this.settingsValue.thinningCompensation
    this.levelOfDetailCrossfade.value = this.settingsValue.levelOfDetailCrossfade
    this.contactShadowOpacity.value = this.settingsValue.contactShadowOpacity
    this.contactShadowRadius.value = this.settingsValue.contactShadowRadius
    this.contactShadowDistance.value = this.settingsValue.contactShadowDistanceMeters
    const { windSwayDegrees, windDirectionDegrees } = this.settingsValue

    ;(this.wind.lean as FloatUniform).value = (windSwayDegrees * Math.PI) / 180
    ;(this.wind.north as FloatUniform).value = Math.cos((windDirectionDegrees * Math.PI) / 180)
    ;(this.wind.east as FloatUniform).value = Math.sin((windDirectionDegrees * Math.PI) / 180)

    this.applyGroundTint()
  }

  /** Updates the ground tint's uniforms from the settings, and registers its shading once it is first set. */
  protected applyGroundTint(): void {
    const settings = this.settingsValue
    const tint = this.groundTintUniforms
    const procedural = this.densityMapValue === null && this.surfaceValue === null

    tint.opacity.value = settings.groundTint !== null && procedural ? settings.groundTintOpacity : 0
    if (settings.groundTint !== null) tint.color.value.set(settings.groundTint)

    tint.density.value = typeof settings.density === 'number' ? Math.min(1, Math.max(0, settings.density)) : 0.75
    tint.coverage.value = settings.patchCoverage
    tint.noiseCellMeters.value = Math.max(1, settings.patchSizeMeters * 2)
    tint.patchSeed.value = (settings.seed ^ PATCH_SEED_SALT) >>> 0
    tint.minimumSlope.value = settings.slopeDegrees[0]
    tint.maximumSlope.value = settings.slopeDegrees[1]
    tint.minimumElevation.value = settings.elevationMeters[0]
    tint.maximumElevation.value = settings.elevationMeters[1]
    tint.fadeStart.value = settings.maximumDistanceMeters * 0.5
    tint.fadeEnd.value = settings.maximumDistanceMeters
    // Registered on first use only: a terrain shading rebuilds the terrain's shaders. Turned off later, its opacity is 0.
    if (settings.groundTint !== null && this.context !== null && this.removeGroundTint === null) {
      this.removeGroundTint = this.context.registerTerrainShading(createGroundTintShading(`${this.name}:ground-tint`, tint))
    }
  }

  protected attachTerrain(terrain: Terrain | null): void {
    if (this.terrain === terrain) return

    this.clearTiles()
    ;(this.terrain?.tiles as unknown as TileEventDispatcher | undefined)?.removeEventListener('dispose-model', this.onDisposeModel)
    this.terrain = terrain
    ;(terrain?.tiles as unknown as TileEventDispatcher | undefined)?.addEventListener('dispose-model', this.onDisposeModel)
  }

  protected update({ earth, camera, morph, renderer, deltaSeconds }: PluginFrame): boolean {
    this.attachTerrain(earth.terrain)
    // Impostors bake once, in the background (their shaders compile first); the bake keeps the first.
    if (renderer !== undefined) for (const levels of this.levels) for (const { impostor } of levels) impostor?.bake(renderer)

    const terrain = this.terrain
    const surface = this.surfaceValue

    this.statistics = {
      tiles: this.tiles.size,
      tilesDrawn: 0,
      tilesPending: 0,
      instances: 0,
      instancesDrawn: 0,
      drawCalls: 0,
      impostorsBaking: 0,
      placement: this.usesWorker() ? 'worker' : 'main thread',
      culling: this.culling === null ? 'tiles' : 'gpu',
    }
    this.swayingDrawn = 0
    // The sway's cycle, from this frame's time step (a pause after rendering on demand only skips ahead).
    const phase = this.wind.phase as FloatUniform

    phase.value = (phase.value + this.settingsValue.windSwayFrequencyHertz * Math.PI * 2 * Math.min(deltaSeconds ?? 0, 1)) % (Math.PI * 2)
    // On the flat map the terrain is laid flat in its vertex shader; the objects are not (yet).
    this.group.visible = (surface !== null || terrain !== null) && morph === 0
    if (!this.group.visible) return false

    this.useCulling(this.settingsValue.gpuCulling && supportsGpuCulling(renderer))
    this.statistics.culling = this.culling === null ? 'tiles' : 'gpu'

    const frame = ++this.frame
    const exaggeration = surface === null ? terrain!.exaggeration : 1

    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    cameraInverse.copy(camera.matrixWorld).invert()
    this.group.updateWorldMatrix(true, false)
    groupInverse.copy(this.group.matrixWorld).invert()
    if (this.culling !== null) {
      // Room for the wind's lean and the contact shadows' discs around each object.
      const { contactShadowOpacity, contactShadowRadius, windSwayDegrees } = this.settingsValue
      // The shader shears each vertex by its height times the lean in radians.
      const radius = this.objectRadius * (1 + (windSwayDegrees * Math.PI) / 180)
      let lowest = 0

      for (const state of this.tiles.values()) lowest = Math.max(lowest, state.maximumHeightOffsetMeters)

      const shadowReach = contactShadowOpacity > 0 ? contactShadowRadius * this.objectRadius + lowest : 0
      // Adjacent crossfades overlap when the next switch's starts before this one's ends.
      const half = this.settingsValue.levelOfDetailCrossfade / 2
      let overlap = 0

      for (const levels of this.levels) {
        for (let index = 2; index < levels.length; index++) {
          const previous = levels[index - 1]!.band.start?.value ?? NO_SWITCH_METERS
          const next = levels[index]!.band.start?.value ?? NO_SWITCH_METERS

          if (next < NO_SWITCH_METERS && next * (1 - half) - 2e-3 <= previous * (1 + half) + 2e-3) overlap = 1
        }
      }

      if (this.cullingRadius.value !== radius || this.cullingShadowReach.value !== shadowReach || this.cullingCrossfadesOverlap.value !== overlap) {
        this.cullingRadius.value = radius
        this.cullingShadowReach.value = shadowReach
        this.cullingCrossfadesOverlap.value = overlap
        this.culling.version++
      }
    }

    const waiting: TileScatter[] = []

    if (surface === null) {
      for (const tile of terrain!.tiles.visibleTiles as Iterable<TerrainTile>) {
        const region = tile.boundingVolume?.region
        const scene = tile.engineData?.scene

        if (region === undefined || scene == null) continue

        const terrainMesh = this.tiles.get(tile)?.terrainMesh ?? findMesh(scene)

        if (terrainMesh !== null) this.visit(tile, terrainMesh, region, false, exaggeration, frame, waiting)
      }
    } else {
      surface.updateWorldMatrix(true, true)
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, cameraInverse))
      collectSurfaceMeshes(surface, this.group, this.surfaceMeshes)
      this.walked.clear()
      for (const mesh of this.surfaceMeshes) {
        this.walked.add(mesh)
        // A mesh moved, or given another geometry, is placed again.
        const held = this.tiles.get(mesh)

        if (held !== undefined && (held.geometry !== mesh.geometry || !sameElements(held.matrixWorld, mesh.matrixWorld.elements))) this.disposeTile(mesh)

        this.visit(mesh, mesh, null, true, exaggeration, frame, waiting)
      }

      // Meshes gone from the surface (unloaded, removed, hidden) are dropped at once: their owner may dispose them.
      // Deleting the entry at hand while iterating a Map is safe: `disposeTile` removes only that one.
      for (const state of this.tiles.values()) if (state.surface && !this.walked.has(state.tile)) this.disposeTile(state.tile)
    }

    let hidden: TileScatter[] = []

    for (const state of this.tiles.values()) {
      this.statistics.instances += state.instanceCount
      if (state.seenFrame === frame) continue

      for (const { levels } of state.meshes ?? []) for (const { mesh } of levels) mesh.visible = false

      hidden.push(state)
    }

    if (hidden.length > MAXIMUM_HIDDEN_TILES) {
      hidden = hidden.sort((first, second) => first.seenFrame - second.seenFrame)
      for (const state of hidden.slice(0, hidden.length - MAXIMUM_HIDDEN_TILES)) this.disposeTile(state.tile)
    }

    if (waiting.length > 0) {
      // The nearest first; the main thread places one tile a frame, the worker keeps a few out.
      waiting.sort((first, second) => first.distanceMeters - second.distanceMeters)
      const densityMap = this.densityMapValue
      // With a density map, tiles read it first (a few at once, fetching its tiles), then wait their turn to be placed.
      const now = performance.now()
      const unread = densityMap === null ? [] : waiting.filter(state => state.densityGrid === null && state.samplingId === null && now >= state.densityRetryAt)

      for (const state of unread.slice(0, Math.max(0, SAMPLES_IN_FLIGHT - this.sampling))) this.readDensityMap(state, densityMap!)

      const ready = densityMap === null ? waiting : waiting.filter(state => state.densityGrid !== null)
      // Counted from what the worker still has, answered or dropped here, so stale requests hold their slot until done.
      const slots = this.usesWorker() ? REQUESTS_IN_FLIGHT - (this.worker?.outstanding(this) ?? 0) : 1

      for (const state of ready.slice(0, Math.max(0, slots))) this.requestPlacement(state, exaggeration)
    }

    this.culling?.run(renderer, camera)

    // Swaying objects move every frame.
    return this.statistics.tilesPending > 0 || (this.settingsValue.windSwayDegrees > 0 && this.swayingDrawn > 0)
  }

  /** Holds a terrain tile or a surface mesh seen this frame: draws its objects, or queues it to be placed. */
  protected visit(
    key: object,
    terrainMesh: Mesh,
    region: readonly number[] | null,
    surface: boolean,
    exaggeration: number,
    frame: number,
    waiting: TileScatter[],
  ): void {
    const {
      fullDensityDistanceMeters,
      maximumDistanceMeters,
      thinningCompensation,
      levelOfDetailCrossfade,
      contactShadowOpacity,
      contactShadowDistanceMeters,
    } = this.settingsValue
    // A surface's mesh may move: its sphere is measured each frame (a terrain tile's once).
    const distanceMeters = surface
      ? distanceToSphere(surfaceSphere(terrainMesh, sphere), cameraPosition)
      : distanceToMesh(terrainMesh, cameraPosition, region?.[5] ?? 0, exaggeration)

    if (distanceMeters > maximumDistanceMeters) return

    let state = this.tiles.get(key)

    if (state === undefined) {
      state = {
        tile: key,
        terrainMesh,
        geometry: terrainMesh.geometry,
        region: region ?? surfaceRegion(terrainMesh),
        surface,
        matrixWorld: [...terrainMesh.matrixWorld.elements],
        requestId: null,
        densityGrid: null,
        propertyGrids: null,
        samplingId: null,
        densityRetryAt: 0,
        meshes: null,
        placement: -1,
        avoided: null,
        instanceCount: 0,
        maximumScale: 1,
        maximumHeightOffsetMeters: 0,
        exaggeration,
        distanceMeters,
        seenFrame: frame,
      }
      this.tiles.set(key, state)
    }

    state.seenFrame = frame
    state.distanceMeters = distanceMeters
    if (state.meshes === null) {
      this.statistics.tilesPending++
      if (state.requestId === null && state.samplingId === null && !this.waitsForAvoided(state)) waiting.push(state)

      return
    }

    if (state.exaggeration !== exaggeration) this.liftInstances(state, exaggeration)

    // A surface's mesh is walked in view or not: culled here with its sphere, grown by the objects at their largest.
    const growth = Math.max(1, distanceMeters / fullDensityDistanceMeters) ** thinningCompensation

    if (surface) sphere.radius += this.objectRadius * state.maximumScale * growth + state.maximumHeightOffsetMeters

    const inView = !surface || frustum.intersectsSphere(sphere)
    // The distances its objects stand at, as far as its levels of detail go: those a tile cannot reach are not drawn.
    const reach = this.objectRadius * state.maximumScale * growth + state.maximumHeightOffsetMeters
    const nearest = Math.max(0, distanceMeters - reach)
    const farthest = Math.min(farthestMeters + reach, maximumDistanceMeters)
    const halfCrossfade = levelOfDetailCrossfade / 2
    let drawn = 0

    for (const { levels, ranks, culling } of state.meshes) {
      const count = visibleCount(ranks, ranks.length, distanceMeters, fullDensityDistanceMeters)
      let shown = false
      let swaying = 0

      for (const { mesh, level } of levels) {
        mesh.count = count
        if (level.contactShadow === true) {
          // Last of the variant's meshes: drawn only under objects drawn this frame.
          mesh.visible = shown && contactShadowOpacity > 0 && nearest <= contactShadowDistanceMeters
          if (mesh.visible) this.statistics.drawCalls++

          continue
        }

        const startMeters = level.band.start?.value ?? 0
        const endMeters = level.band.end?.value ?? Infinity
        // An impostor held off is drawn (collapsed) only to compile its shader, where it will take over.
        const compiling = level.impostorState !== null && !level.impostorState.compiled && farthest >= level.startMeters * (1 - halfCrossfade)

        mesh.visible = count > 0 && inView && (compiling || (farthest >= startMeters * (1 - halfCrossfade) && nearest <= endMeters * (1 + halfCrossfade)))
        if (mesh.visible) {
          shown = true
          this.statistics.drawCalls++
          if (level.impostor === null) swaying = count
        }
      }

      if (shown) drawn += count

      this.swayingDrawn += swaying
      // Its candidates, culled on the GPU this frame (seen through the tile's mesh).
      if (shown && culling !== null) {
        modelView.multiplyMatrices(cameraInverse, this.group.matrixWorld).multiply(levels[0]!.mesh.matrix)
        culling.pool.queue(culling, count, modelView)
      }
    }

    if (drawn > 0) {
      this.statistics.tilesDrawn++
      this.statistics.instancesDrawn += drawn
    }
  }

  protected usesWorker(): boolean {
    return this.createWorker !== null && !this.workerFailed
  }

  /** Reads the density map over a tile's region, for its placement in a later frame. */
  protected readDensityMap(state: TileScatter, densityMap: ScatterDensitySampler): void {
    const id = nextRequestId++

    state.samplingId = id
    this.sampling++
    const [west = 0, south = 0, east = 0, north = 0] = state.region
    // A tile disposed, or placed again under new settings or another map, while the map read it, is left alone.
    const current = (): boolean => state.samplingId === id && this.tiles.get(state.tile) === state && this.densityMapValue === densityMap

    densityMap.sample([west, south, east, north], DENSITY_GRID_SIZE).then(
      grid => {
        this.sampling--
        if (!current()) return

        state.samplingId = null
        // The weights alone (any array of numbers), or with numbers by name.
        const sample = ArrayBuffer.isView(grid) || Array.isArray(grid) ? { weights: grid, properties: null } : grid

        state.densityGrid = Float32Array.from(sample.weights as ArrayLike<number>)
        state.propertyGrids = sample.properties ?? null
        this.earth?.requestFrame()
      },
      (error: unknown) => {
        this.sampling--
        if (!current()) return

        state.samplingId = null
        // Read again later: the data may not be there yet (a style still loading, a source being added).
        state.densityRetryAt = performance.now() + DENSITY_RETRY_MILLISECONDS
        if (this.warnedDensityMap !== densityMap) {
          this.warnedDensityMap = densityMap
          console.warn(
            `Scatter "${this.name}": the density map failed (${error instanceof Error ? error.message : String(error)}); its tiles stay empty and are read again every ${DENSITY_RETRY_MILLISECONDS / 1000} s.`,
          )
        }

        setTimeout(() => this.earth?.requestFrame(), DENSITY_RETRY_MILLISECONDS)
      },
    )
  }

  /** Sends a tile to the worker (started on first use), or places it now on the main thread. */
  protected requestPlacement(state: TileScatter, exaggeration: number): void {
    // A copy of the grid, which the request transfers: the tile is asked again if the worker fails.
    this.sendRequest(state, this.createRequest(state, exaggeration, state.densityGrid?.slice() ?? null, copyGrids(state.propertyGrids)), exaggeration)
  }

  /** Whether a request is still the one a held tile waits for. */
  protected isCurrent(state: TileScatter, id: number): boolean {
    return state.requestId === id && this.tiles.get(state.tile) === state
  }

  protected sendRequest(state: TileScatter, request: PlacementRequest | null, exaggeration: number): void {
    if (request === null) {
      // A mesh without positions or triangles holds nothing: an empty mesh keeps it from being asked again.
      this.receive(emptyResult(exaggeration), state)

      return
    }

    state.requestId = request.id
    this.requests.set(request.id, state)
    const worker = this.usesWorker() ? this.startWorker() : null

    if (worker === null) {
      this.respond({ id: request.id, result: runPlacement(request) })

      return
    }

    worker.post(request, this)
  }

  protected startWorker(): SharedPlacementWorker | null {
    if (this.worker !== null) return this.worker

    try {
      this.worker = SharedPlacementWorker.acquire(this.createWorker!, this)
    } catch (error) {
      this.failWorker((error as Error).message)

      return null
    }

    return this.worker
  }

  /** Places on the main thread from now on; the tiles that were out are asked again. Called by the shared worker too. */
  failWorker(reason: string): void {
    console.warn(
      `Scatter "${this.name}": the scatter worker failed (${reason}); placing objects on the main thread from now on, a tile per frame. ` +
        "Pass createWorker to start your bundler's worker, or createWorker: null to skip it.",
    )
    this.workerFailed = true
    this.worker?.release(this)
    this.worker = null
    for (const state of this.requests.values()) state.requestId = null

    this.requests.clear()
    this.earth?.requestFrame()
  }

  /** Takes the worker's answer for one of its tiles. Called by the shared worker. */
  respond(response: PlacementResponse): void {
    const state = this.requests.get(response.id)

    this.requests.delete(response.id)
    // A tile disposed, or placed again under new settings, since it was asked.
    if (state === undefined || !this.isCurrent(state, response.id)) return

    state.requestId = null
    if ('error' in response) {
      console.warn(`Scatter "${this.name}": placing a tile failed (${response.error}); it is left empty.`)
      this.receive(emptyResult(state.exaggeration), state)
    } else this.receive(response.result, state)

    this.earth?.requestFrame()
  }

  /** The request for a tile: copies of its mesh's attributes, its matrix, region, the settings and the density map's grid. */
  protected createRequest(
    state: TileScatter,
    exaggeration: number,
    densityGrid: Float32Array | null,
    propertyGrids: Record<string, Float32Array> | null = null,
  ): PlacementRequest | null {
    const { terrainMesh, region } = state
    const geometry = terrainMesh.geometry
    const positions = copyAttribute(geometry.getAttribute('position'))

    if (positions === null) return null

    const index = geometry.index === null ? sequence(positions.length / 3) : (geometry.index.array as Uint16Array | Uint32Array).slice()

    terrainMesh.updateWorldMatrix(true, false)
    const { spacingMeters, density, patchCoverage, patchSizeMeters, slopeDegrees, elevationMeters, seed } = this.settingsValue
    const { scale, rotationDegrees, alignToSurface, tiltDegrees, tiltDirectionDegrees, heightOffsetMeters, variant, attributes } = this.settingsValue

    return {
      id: nextRequestId++,
      region: [region[0] ?? 0, region[1] ?? 0, region[2] ?? 0, region[3] ?? 0],
      matrixWorld: [...terrainMesh.matrixWorld.elements],
      positions,
      index,
      normals: copyAttribute(geometry.getAttribute('normal')),
      surfaces: state.surface ? null : copyAttribute(geometry.getAttribute(TERRAIN_SURFACE_ATTRIBUTE)),
      lifts: state.surface ? null : copyAttribute(geometry.getAttribute(HEIGHT_OFFSET_ATTRIBUTE)),
      topmost: state.surface,
      densityGrid,
      densitySize: densityGrid === null ? 0 : Math.round(Math.sqrt(densityGrid.length)),
      propertyGrids,
      settings: {
        spacingMeters,
        density,
        patchCoverage,
        patchSizeMeters,
        slopeDegrees,
        elevationMeters,
        seed,
        scale,
        rotationDegrees,
        alignToSurface,
        tiltDegrees,
        tiltDirectionDegrees,
        heightOffsetMeters,
        variant,
        attributes,
      },
      exaggeration,
      maximumInstances: this.maximumInstancesPerTile,
      variantCount: this.geometries.length,
      ...this.avoidRequest(state),
    }
  }

  /**
   * Whether a tile waits for a scatter it avoids: one placing the same tile now or about to (it visits the tile: within
   * its distance, seen last frame, its density map readable). An avoided scatter not installed, on another terrain or on
   * other meshes is not waited for; nor one whose tile it stopped visiting, so a tile never waits for good.
   */
  protected waitsForAvoided(state: TileScatter): boolean {
    for (const { scatter } of this.avoidList) {
      if (scatter.context === null || scatter.surfaceValue !== this.surfaceValue || scatter.terrain !== this.terrain || !scatter.seesTiles()) continue

      if (state.distanceMeters > scatter.settingsValue.maximumDistanceMeters) continue

      const theirs = scatter.tiles.get(state.tile)

      // Not seen yet: it visits the tile in its next update.
      if (theirs === undefined) return true

      if (theirs.meshes !== null) continue

      const visiting = theirs.seenFrame >= scatter.frame - 1
      const readable = theirs.densityRetryAt <= performance.now()

      if (theirs.requestId !== null || theirs.samplingId !== null || (visiting && readable)) return true
    }

    return false
  }

  /** Whether the scatter walks tiles at all (installed on a terrain or a surface): one that cannot is never waited for. */
  protected seesTiles(): boolean {
    return this.terrain !== null || this.surfaceValue !== null
  }

  /** The avoided scatters' objects on a tile, for its request, and which of their placements they come from. */
  protected avoidRequest(state: TileScatter): Pick<PlacementRequest, 'avoid' | 'footprintRadii'> {
    if (this.avoidList.length === 0) return { avoid: null, footprintRadii: this.footprintRadii }

    state.avoided = new Map()
    const placed: { scatter: Scatter; theirs: TileScatter; distanceMeters: number }[] = []
    let count = 0

    for (const { scatter, distanceMeters } of this.avoidList) {
      const theirs = scatter.context !== null && scatter.surfaceValue === this.surfaceValue ? scatter.tiles.get(state.tile) : undefined
      const done = theirs !== undefined && theirs.meshes !== null

      state.avoided.set(scatter, done ? theirs.placement : -1)
      if (!done) continue

      placed.push({ scatter, theirs, distanceMeters })
      for (const { ranks } of theirs.meshes!) count += ranks.length
    }

    if (count === 0) return { avoid: null, footprintRadii: this.footprintRadii }

    const avoid = new Float32Array(count * 5)
    let offset = 0

    for (const { scatter, theirs, distanceMeters } of placed) offset = scatter.writeFootprints(theirs, distanceMeters, avoid, offset)

    return { avoid, footprintRadii: this.footprintRadii }
  }

  /**
   * Writes a placed tile's objects as `PlacementRequest.avoid` entries from `offset` (origin as placed, exaggeration
   * undone; reach in mesh units; the gap in metres). Returns the offset past them.
   */
  protected writeFootprints(state: TileScatter, gapMeters: number, target: Float32Array, offset: number): number {
    const excess = state.exaggeration - 1

    for (const { levels, lifts, ranks, instances, matrices } of state.meshes!) {
      const variant = this.levels.findIndex(each => each[0] === levels[0]!.level)
      const radius = this.footprintRadii[Math.max(0, variant)]!

      for (let index = 0; index < ranks.length; index++) {
        // Its scale in mesh units: the length of its matrix's first axis.
        const scale = Math.hypot(matrices[index * 16]!, matrices[index * 16 + 1]!, matrices[index * 16 + 2]!)

        target[offset] = instances[index * 4]! - lifts[index * 3]! * excess
        target[offset + 1] = instances[index * 4 + 1]! - lifts[index * 3 + 1]! * excess
        target[offset + 2] = instances[index * 4 + 2]! - lifts[index * 3 + 2]! * excess
        target[offset + 3] = radius * scale
        target[offset + 4] = gapMeters
        offset += 5
      }
    }

    return offset
  }

  /** Told by an avoided scatter going away: its tiles kept clear of objects that are gone, so they are placed again. */
  protected avoidedRemoved(scatter: Scatter): void {
    let changed = false

    for (const [tile, state] of [...this.tiles]) {
      if ((state.avoided?.get(scatter) ?? -1) < 0) continue

      this.disposeTile(tile)
      changed = true
    }

    if (changed) this.earth?.requestFrame()
  }

  /** Told by a scatter this one avoids that it placed a tile: a tile of this one placed without it is placed again. */
  protected avoidedTilePlaced(scatter: Scatter, tile: object, placement: number): void {
    const state = this.tiles.get(tile)

    // Not `state?.avoided === null`: with no state that is false, and the method must return
    // oxlint-disable-next-line typescript/prefer-optional-chain
    if (state === undefined || state.avoided === null) return

    if (state.avoided.get(scatter) === placement) return

    this.disposeTile(tile)
    this.earth?.requestFrame()
  }

  /** Makes a placed tile's instanced meshes, one per variant holding objects, from the worker's arrays. */
  protected receive(result: PlacementResult, state: TileScatter): void {
    // A tile let go meanwhile (a listener changing the settings while others are placed) is not built.
    if (this.tiles.get(state.tile) !== state) return

    state.densityGrid = null
    state.propertyGrids = null
    state.instanceCount = result.ranks.length
    state.maximumScale = result.maximumScale
    state.maximumHeightOffsetMeters = result.maximumHeightOffsetMeters
    state.exaggeration = result.exaggeration
    state.placement = this.placements++
    state.meshes = []
    const attributeNames = Object.keys(this.settingsValue.attributes)
    const counts = result.variantCounts ?? new Uint32Array([result.ranks.length])
    let first = 0

    for (let variant = 0; variant < counts.length && variant < this.geometries.length; variant++) {
      const count = counts[variant]!
      const start = first

      first += count
      if (count === 0) continue

      // Its own copies when the tile holds several variants (a view into the shared buffers would upload all of them).
      const whole = count === result.ranks.length
      const part = <T extends Float32Array>(array: T, size: number): T => (whole ? array : (array.slice(start * size, (start + count) * size) as T))
      const instanceValues = part(result.instances, 4)
      const matrixValues = part(result.matrices, 16)
      const attributeValues = new Float32Array(count * attributeNames.length)

      for (let at = 0; at < count * attributeNames.length; at++) attributeValues[at] = result.attributes[start * attributeNames.length + at]!

      // Contact shadows only while on, so that off they cost no mesh at all.
      const levels = this.settingsValue.contactShadowOpacity > 0 ? [...this.levels[variant]!, this.shadowLevels[variant]!] : this.levels[variant]!
      const levelCount = this.levels[variant]!.length
      const variantMesh: VariantMesh = {
        levels: [],
        lifts: part(result.lifts, 3),
        ranks: part(result.ranks, 1),
        instances: instanceValues,
        matrices: matrixValues,
        culling: null,
      }
      const variantName = this.geometries.length === 1 ? `${this.name} tile` : `${this.name} tile, variant ${variant}`
      const createMesh = (level: ScatterLevel, levelIndex: number, geometry: BufferGeometry, matrices: InstancedBufferAttribute): void => {
        // Made empty, then given the worker's matrices (the constructor would fill a buffer of its own).
        const mesh = new InstancedMesh(geometry, level.material, 0)

        mesh.instanceMatrix = matrices
        mesh.count = 0
        mesh.visible = false
        mesh.matrixAutoUpdate = false
        mesh.matrix.multiplyMatrices(groupInverse, state.terrainMesh.matrixWorld)
        mesh.matrixWorldNeedsUpdate = true
        // Culled with its terrain tile, which is visible only in view: objects grown with distance would outgrow a bounding sphere.
        mesh.frustumCulled = false
        // Never in the way of a raycast through the terrain (controls, `unproject`).
        mesh.raycast = () => {}
        mesh.name = level.contactShadow === true ? `${variantName}, contact shadow` : levelCount === 1 ? variantName : `${variantName}, level ${levelIndex}`
        variantMesh.levels.push({ mesh, level })
        this.group.add(mesh)
      }

      if (this.culling !== null) {
        // Into the variant's pool: its meshes draw the objects the culling packs into its range, indirectly.
        const pool = this.culling.pool(variant, cullingLayout(levels, attributeNames))
        const shadow = levels.some(level => level.contactShadow === true)
        const handle = pool.add(
          count,
          {
            instances: instanceValues,
            matrices: matrixValues,
            attributes: attributeValues,
            grounds: shadow ? part(result.grounds, 4) : null,
            groundOffsets: shadow ? part(result.groundOffsets, 4) : null,
          },
          () => {
            for (const [levelIndex, { mesh, level }] of variantMesh.levels.entries()) {
              // Its render objects dropped first: a pipeline that bound the old matrices at build time (three's
              // per-object instancing, with many attributes) would keep drawing from them. They rebuild from the cache.
              mesh.dispatchEvent({ type: 'dispose' })
              mesh.geometry = poolGeometry(pool, handle, level, levelIndex)
              mesh.instanceMatrix = pool.matrices
            }
          },
        )

        variantMesh.culling = handle
        levels.forEach((level, levelIndex) => createMesh(level, levelIndex, poolGeometry(pool, handle, level, levelIndex), pool.matrices))
        this.culling.version++
        state.meshes.push(variantMesh)
        continue
      }

      // The per-object attributes, shared by every level of detail's mesh (uploaded once).
      const instances = new InstancedBufferAttribute(instanceValues, 4)
      const matrices = new InstancedBufferAttribute(matrixValues, 16)
      const appAttributes = attributeNames.map((attributeName, index) => {
        const values = new Float32Array(count)

        for (let at = 0; at < count; at++) values[at] = attributeValues[at * attributeNames.length + index]!

        return [scatterAttributeName(attributeName), new InstancedBufferAttribute(values, 1)] as const
      })
      // An impostor faces the camera in the object's own frame: its axes per object, from the matrices.
      const impostorAttributes = levels.some(level => level.impostor !== null) ? objectAxes(matrixValues) : null

      levels.forEach((level, levelIndex) => {
        // A geometry per tile, sharing the object's attributes, for the tile's own per-instance attributes.
        const geometry = new BufferGeometry()

        geometry.setIndex(level.geometry.index)
        for (const [attributeName, value] of Object.entries(level.geometry.attributes)) geometry.setAttribute(attributeName, value)

        geometry.setAttribute(INSTANCE_ATTRIBUTE, instances)
        for (const [attributeName, value] of appAttributes) geometry.setAttribute(attributeName, value)

        if (level.contactShadow === true) {
          geometry.setAttribute(GROUND_ATTRIBUTE, new InstancedBufferAttribute(part(result.grounds, 4), 4))
          geometry.setAttribute(GROUND_OFFSET_ATTRIBUTE, new InstancedBufferAttribute(part(result.groundOffsets, 4), 4))
        }

        if (level.impostor !== null && impostorAttributes !== null) {
          geometry.setAttribute(IMPOSTOR_UP_ATTRIBUTE, impostorAttributes.up)
          geometry.setAttribute(IMPOSTOR_FORWARD_ATTRIBUTE, impostorAttributes.forward)
          geometry.setAttribute(IMPOSTOR_RIGHT_ATTRIBUTE, impostorAttributes.right)
        }

        createMesh(level, levelIndex, geometry, matrices)
      })
      state.meshes.push(variantMesh)
    }

    // The exaggeration may have changed while the worker placed it.
    const exaggeration = state.surface ? 1 : (this.terrain?.exaggeration ?? 1)

    if (state.exaggeration !== exaggeration) this.liftInstances(state, exaggeration)

    for (const avoider of this.avoidedBy) avoider.avoidedTilePlaced(this, state.tile, state.placement)

    if (this.tilePlacedListeners.size > 0) {
      const event: ScatterTileEvent = { tile: state.tile, objectCount: state.instanceCount }

      for (const listener of this.tilePlacedListeners) listener(event)
    }
  }

  /** Moves a tile's objects to the terrain's new exaggeration: each by its height times the change. */
  protected liftInstances(state: TileScatter, exaggeration: number): void {
    if (state.meshes === null) return

    const change = exaggeration - state.exaggeration

    state.exaggeration = exaggeration
    for (const { levels, lifts, instances, matrices, culling } of state.meshes) {
      for (let index = 0; index < lifts.length / 3; index++) {
        for (let axis = 0; axis < 3; axis++) {
          const offset = lifts[index * 3 + axis]! * change

          matrices[index * 16 + 12 + axis]! += offset
          instances[index * 4 + axis]! += offset
        }
      }

      if (culling !== null) {
        culling.pool.update(culling)
        this.culling!.version++
        continue
      }

      // Every level shares these two attributes.
      const mesh = levels[0]!.mesh

      mesh.instanceMatrix.needsUpdate = true
      mesh.geometry.getAttribute(INSTANCE_ATTRIBUTE).needsUpdate = true
    }
  }

  protected disposeTile(tile: object): void {
    const state = this.tiles.get(tile)

    if (state === undefined) return

    this.tiles.delete(tile)
    if (state.requestId !== null) this.requests.delete(state.requestId)

    if (state.meshes !== null && this.tileRemovedListeners.size > 0) {
      const event: ScatterTileEvent = { tile, objectCount: state.instanceCount }

      for (const listener of this.tileRemovedListeners) listener(event)
    }

    // The tile's own: its instance attribute and the app's numbers, not the object's attributes.
    const shared = new Set([...this.levels.flat(), ...this.shadowLevels].flatMap(level => Object.values(level.geometry.attributes)))
    const freed = new Set<unknown>()

    for (const { levels, culling } of state.meshes ?? []) {
      if (culling !== null) {
        // The pool's buffers stay, for the other tiles: only the tile's range is let go.
        culling.pool.release(culling)
        if (this.culling !== null) this.culling.version++

        for (const { mesh } of levels) {
          this.group.remove(mesh)
          mesh.dispatchEvent({ type: 'dispose' })
        }

        continue
      }

      for (const { mesh } of levels) {
        this.group.remove(mesh)
        // The wrapper geometry is not disposed: that would free the object's attributes, which the other tiles (and the app)
        // share. Only the tile's own buffers are freed, once each; the wrapper is garbage collected.
        for (const value of Object.values(mesh.geometry.attributes)) {
          if (shared.has(value) || freed.has(value)) continue

          freed.add(value)
          ;(value as { dispose?: () => void }).dispose?.()
        }

        mesh.dispose()
      }
    }
  }

  protected clearTiles(): void {
    for (const tile of [...this.tiles.keys()]) this.disposeTile(tile)
  }
}

/** The settings keys that change where objects stand or their transforms: a change places them again. */
const PLACEMENT_KEYS = [
  'spacingMeters',
  'density',
  'patchCoverage',
  'patchSizeMeters',
  'slopeDegrees',
  'elevationMeters',
  'seed',
  'variant',
  'attributes',
  ...(Object.keys(OBJECT_SETTINGS) as ObjectSettingName[]),
] as const

/** Each setting's default (`ScatterSettings` documents them). */
const DEFAULT_SETTINGS: Readonly<ScatterSettings> = {
  spacingMeters: 7,
  density: 0.75,
  patchCoverage: 0.5,
  patchSizeMeters: 700,
  slopeDegrees: [0, 35],
  elevationMeters: [1, 2200],
  scale: [0.7, 1.3],
  rotationDegrees: [0, 360],
  alignToSurface: 0,
  tiltDegrees: 0,
  tiltDirectionDegrees: [0, 360],
  heightOffsetMeters: 0,
  variant: null,
  attributes: {},
  seed: 1,
  fullDensityDistanceMeters: 400,
  maximumDistanceMeters: 6000,
  thinningCompensation: 0.5,
  levelOfDetailCrossfade: 0.2,
  groundTint: null,
  groundTintOpacity: 0.6,
  contactShadowOpacity: 0,
  contactShadowRadius: 1,
  contactShadowDistanceMeters: 300,
  windSwayDegrees: 0,
  windDirectionDegrees: 90,
  windSwayFrequencyHertz: 0.4,
  gpuCulling: true,
}

/**
 * The defaults overridden by `settings`, checked: errors name the setting and the fix.
 * @example
 * import { resolveScatterSettings } from '@earthkit/scatter'
 *
 * const settings = resolveScatterSettings({ spacingMeters: 10, slopeDegrees: [0, 25] })
 * console.log(settings.density) // 0.75, the default
 */
export const resolveScatterSettings = (settings: Partial<ScatterSettings>): ScatterSettings => {
  const defined = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<ScatterSettings>
  const resolved: ScatterSettings = { ...DEFAULT_SETTINGS, ...defined }
  const positive = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as number

    if (!(Number.isFinite(value) && value > 0)) throw new Error(`Scatter: ${key} must be a number above 0, got ${value}.`)
  }
  const share = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as number

    if (!(value >= 0 && value <= 1)) throw new Error(`Scatter: ${key} must be between 0 and 1, got ${value}.`)
  }
  const range = (key: keyof ScatterSettings): void => {
    const value = resolved[key] as readonly [number, number]

    if (!Array.isArray(value) || value.length !== 2 || !(value[0] <= value[1])) {
      throw new Error(`Scatter: ${key} must be [minimum, maximum] with the minimum no larger, got ${JSON.stringify(value)}.`)
    }
  }

  positive('spacingMeters')
  positive('patchSizeMeters')
  positive('fullDensityDistanceMeters')
  positive('maximumDistanceMeters')
  compileDensity(resolved.density)
  compileVariant(resolved.variant)
  compileAttributes(resolved.attributes)
  share('patchCoverage')
  share('thinningCompensation')
  share('levelOfDetailCrossfade')
  share('groundTintOpacity')
  share('contactShadowOpacity')
  positive('contactShadowRadius')
  positive('contactShadowDistanceMeters')
  if (!(resolved.windSwayDegrees >= 0 && resolved.windSwayDegrees <= 15)) {
    throw new Error(`Scatter: windSwayDegrees must be between 0 and 15, got ${resolved.windSwayDegrees}.`)
  }

  if (!Number.isFinite(resolved.windDirectionDegrees)) {
    throw new Error(`Scatter: windDirectionDegrees must be a number of degrees (0 north, 90 east), got ${resolved.windDirectionDegrees}.`)
  }

  positive('windSwayFrequencyHertz')
  if (typeof resolved.gpuCulling !== 'boolean') throw new Error(`Scatter: gpuCulling must be true or false, got ${JSON.stringify(resolved.gpuCulling)}.`)

  if (resolved.groundTint !== null && typeof resolved.groundTint !== 'string') {
    throw new Error(`Scatter: groundTint must be a CSS colour string or null, got ${JSON.stringify(resolved.groundTint)}.`)
  }

  range('slopeDegrees')
  range('elevationMeters')
  // Each object setting compiles here, so a mistake throws when set, not in the worker.
  compileObjectSettings(resolved)
  if (!Number.isInteger(resolved.seed)) throw new Error(`Scatter: seed must be an integer, got ${resolved.seed}.`)

  return resolved
}

const DEFAULT_KEY = {}
const DEFAULT_VERTEX_COLOURS_KEY = {}
/** Background compilation groups by source material (or default), then by geometry attributes: see the constructor. */
const compilationGroups = new WeakMap<object, Map<string, BackgroundCompilationGroup>>()

const compilationGroup = (sourceKey: object, signature: string): BackgroundCompilationGroup => {
  let bySignature = compilationGroups.get(sourceKey)

  if (bySignature === undefined) compilationGroups.set(sourceKey, (bySignature = new Map()))

  let group = bySignature.get(signature)

  if (group === undefined) bySignature.set(signature, (group = new BackgroundCompilationGroup()))

  return group
}

/** The attributes a geometry gives a pipeline: names and sizes, as three's pipeline cache tells geometries apart. */
const attributeSignature = (geometry: BufferGeometry): string => {
  return (
    Object.entries(geometry.attributes)
      .map(([name, value]) => `${name}${value.itemSize}${value.normalized ? 'n' : ''}`)
      .sort()
      .join(',') + (geometry.index === null ? '' : '|indexed')
  )
}

/**
 * The levels of detail per geometry (`levelsOfDetail`), checked: a flat array for a single geometry, or an array per
 * geometry. Errors state the fix.
 */
const resolveLevelsOfDetail = (
  levelsOfDetail: ScatterOptions['levelsOfDetail'],
  geometryCount: number,
): readonly (readonly ScatterLevelOfDetail[] | null)[] => {
  if (levelsOfDetail == null || levelsOfDetail.length === 0) return []

  const nested = levelsOfDetail.every(each => each === null || Array.isArray(each))

  if (!nested && levelsOfDetail.some(each => each === null || Array.isArray(each))) {
    throw new Error('Scatter: levelsOfDetail must be an array of levels, or an array with one per geometry (an array of levels, or null); not both.')
  }

  if (!nested && geometryCount > 1) {
    throw new Error(
      'Scatter: with several geometries, levelsOfDetail needs one array of levels per geometry (null for one without), not a flat array of levels.',
    )
  }

  const lists = (nested ? levelsOfDetail : [levelsOfDetail]) as readonly (readonly ScatterLevelOfDetail[] | null)[]

  if (lists.length !== geometryCount) {
    throw new Error(
      `Scatter: levelsOfDetail must have one entry per geometry (an array of levels, or null) when it is nested; got ${lists.length} for ${geometryCount} geometries.`,
    )
  }

  for (const list of lists) {
    let previous = 0

    for (const [at, level] of (list ?? []).entries()) {
      if (level?.impostor !== undefined) {
        if (level.geometry !== undefined) throw new Error('Scatter: a level of detail takes a geometry or an impostor, not both.')

        if (at !== list!.length - 1) throw new Error('Scatter: an impostor must be the last of levelsOfDetail: nothing is simpler.')
      } else if ((level?.geometry as Partial<BufferGeometry> | undefined)?.isBufferGeometry !== true) {
        throw new Error('Scatter: each of levelsOfDetail needs a geometry, a BufferGeometry standing on y = 0 with +y up, in metres, or an impostor.')
      }

      if (!(Number.isFinite(level.distanceMeters) && level.distanceMeters > previous)) {
        throw new Error(`Scatter: levelsOfDetail's distanceMeters must be above 0 and increasing, got ${level.distanceMeters} after ${previous}.`)
      }

      if (level.material !== undefined && (level.material as Partial<NodeMaterial>).isNodeMaterial !== true) {
        throw new Error("Scatter: a level of detail's material must be a node material (MeshStandardNodeMaterial from three/webgpu), not a classic one.")
      }

      previous = level.distanceMeters
    }
  }

  return lists
}

/** A level's distance band: switch distances as uniforms (so other distances build the same shader), and which it has. */
interface LevelBand {
  readonly start: FloatUniform | null
  readonly end: FloatUniform | null
}

/** The distances shared by every level's material. */
interface FadeUniforms {
  readonly fullDensityDistance: Node<'float'>
  readonly maximumDistance: Node<'float'>
  readonly thinningCompensation: Node<'float'>
  readonly crossfade: Node<'float'>
  readonly wind: WindUniforms
}

/** The wind sway's settings, as uniforms shared by a scatter's materials. */
interface WindUniforms {
  /** The largest lean, in radians (0: off). */
  readonly lean: Node<'float'>
  /** The direction the wind blows towards: its cosine (north) and sine (east). */
  readonly north: Node<'float'>
  readonly east: Node<'float'>
  /** Where the sway is in its cycle, in radians: advanced on the CPU each frame, so a change of frequency never jumps. */
  readonly phase: Node<'float'>
}

/** The sphere gusts are measured on, in metres. */
const EARTH_RADIUS_METERS = 6_371_000

/** How far apart gusts roll across the objects, in metres. */
const GUST_LENGTH_METERS = 45

/**
 * How far a vertex of an object moves in the wind, in the tile mesh's frame (zero while the lean is 0, behind a
 * uniform branch): along the wind's direction on the ground, by its height above the object's base times the lean,
 * which sways between 0.35 and 1 of the largest lean in gusts rolling downwind, each object a little out of step. With
 * `stillFrom` (where impostors take over), the lean fades out before it, impostors being drawn upright.
 */
const windOffset = (origin: Node<'vec3'>, base: Node<'vec3'>, uniforms: FadeUniforms, stillFrom: Node<'float'> | null): Node<'vec3'> => {
  const wind = uniforms.wind

  return Fn(() => {
    const offset = vec3(0, 0, 0).toVar()

    If(wind.lean.greaterThan(0), () => {
      // The ground's up, north and east at the object, in the world (the earth's centre at its origin); east from the
      // x axis at the poles, where the polar axis is up.
      const world = modelWorldMatrix.mul(vec4(origin, 1)).xyz
      const up = normalize(world)
      const pole = select(abs(up.z).greaterThan(0.9999), vec3(1, 0, 0), vec3(0, 0, 1))
      const east = normalize(cross(pole, up))
      const north = cross(up, east)
      const towardsWorld = north.mul(wind.north).add(east.mul(wind.east))
      // Directions into the mesh's frame: the transpose undoes its rotation (and, normalised, a uniform scale).
      const toMesh = modelWorldMatrix.transpose()
      const towards = normalize(toMesh.mul(vec4(towardsWorld, 0)).xyz)
      const upInMesh = normalize(toMesh.mul(vec4(up, 0)).xyz)
      const height = max(base.sub(origin).dot(upInMesh), 0)
      // Gusts: fronts square to the wind, GUST_LENGTH_METERS apart, measured on the globe from latitude and longitude.
      const latitude = asin(clamp(up.z, -1, 1))
      const longitude = atan(up.y, up.x)
      const alongWind = latitude
        .mul(wind.north)
        .add(longitude.mul(cos(latitude)).mul(wind.east))
        .mul(EARTH_RADIUS_METERS / GUST_LENGTH_METERS)
      const ownPhase = fract(origin.dot(vec3(0.0713, 0.0519, 0.0617)).mul(17.13))
      const phase = fract(alongWind)
        .add(ownPhase.mul(0.15))
        .mul(Math.PI * 2)
      const sway = sin(wind.phase.sub(phase))
      let lean: Node<'float'> = wind.lean

      if (stillFrom !== null) {
        const distance = modelViewMatrix.mul(vec4(origin, 1)).xyz.length()

        lean = lean.mul(float(1).sub(smoothstep(stillFrom.mul(0.6), stillFrom.mul(float(1).sub(uniforms.crossfade.mul(0.5))), distance))) as Node<'float'>
      }

      offset.assign(towards.mul(height.mul(lean).mul(sway.mul(0.325).add(0.675))))
    })

    return offset
  })() as Node<'vec3'>
}

/**
 * The size each object is drawn at, as a share of its own (0 hides it), and the mask of the pixels it shows on: it
 * shrinks to nothing past its own distance, `fullDensityDistance · 2^rank` capped at `maximumDistance`, over the last
 * quarter of it, and grows past the full density distance by `(distance / fullDensityDistance)^thinningCompensation`.
 *
 * As a level of detail drawn from its band's start to its end (not the whole range), each object shows only in that
 * band, crossfaded with the levels on either side by a dither: an object `t` of the way through a crossfade shows the
 * farther level on the pixels whose noise is below `t` and the nearer one on the others, so the two cover each pixel
 * once. Out of its band, an object is collapsed to a point in the vertex stage, so it costs no fragments.
 */
const objectFade = (
  origin: Node<'vec3'>,
  rank: Node<'float'>,
  uniforms: FadeUniforms,
  band: LevelBand | null,
): { size: Node<'float'>; mask: Node<'bool'> | null } => {
  const { fullDensityDistance, maximumDistance, thinningCompensation, crossfade } = uniforms
  const distance = modelViewMatrix.mul(vec4(origin, 1)).xyz.length()
  const reach = min(fullDensityDistance.mul(exp2(rank)), maximumDistance)
  let fade: Node<'float'> = float(1).sub(smoothstep(reach.mul(0.75), reach, distance))
  const growth = pow(max(distance.div(fullDensityDistance), 1), thinningCompensation)
  let mask: Node<'bool'> | null = null

  if (band !== null && (band.start !== null || band.end !== null)) {
    // How far each object is through the crossfade into this level (1: fully in) and out of it (1: fully out).
    const through = (switchDistance: Node<'float'>): Node<'float'> => {
      const width = max(crossfade.mul(switchDistance), 1e-3)

      return clamp(distance.sub(switchDistance.sub(width.mul(0.5))).div(width), 0, 1) as Node<'float'>
    }
    const into = band.start !== null ? through(band.start) : float(1)
    const outOf = band.end !== null ? through(band.end) : float(0)

    fade = fade.mul(select(into.greaterThan(0).and(outOf.lessThan(1)), float(1), float(0))) as Node<'float'>
    const blend = varying(vec2(into, outOf), 'scatterLevelBlend')
    // Per pixel, shifted per object (the same for its levels) so neighbours do not share one pattern.
    const hash = fract(origin.dot(vec3(0.1031, 0.103, 0.0973)).mul(43.7585))
    const noise = fract(interleavedGradientNoise().add(varying(hash, 'scatterLevelHash')))

    mask = noise.lessThan(blend.x).and(noise.greaterThanEqual(blend.y)) as Node<'bool'>
  }

  return { size: fade.mul(growth) as Node<'float'>, mask }
}

/** A clone of `source` (or a matte vertex-coloured material) drawn at its `objectFade`. */
const createFadingMaterial = (
  source: NodeMaterial | undefined,
  vertexColors: boolean,
  uniforms: FadeUniforms,
  band: LevelBand | null = null,
  stillFrom: Node<'float'> | null = null,
): NodeMaterial => {
  const material = source?.clone() ?? new MeshStandardNodeMaterial({ vertexColors, roughness: 0.9, metalness: 0 })
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const origin = instance.xyz
  // After instancing (three assigns `positionNode` past it): in the tile mesh's frame.
  const base = (material.positionNode ?? positionLocal) as Node<'vec3'>
  const { size, mask } = objectFade(origin, instance.w, uniforms, band)

  if (mask !== null) material.maskNode = material.maskNode === null ? mask : mask.and(material.maskNode as Node<'bool'>)

  const placed = origin.add(base.sub(origin).mul(size))

  material.positionNode = placed.add(windOffset(origin, placed, uniforms, stillFrom))

  return material
}

/**
 * The material of an impostor level: one quad per object facing the camera, its colour and normal blended from the
 * four baked views nearest the direction the object is seen from (in its own frame, so headings and tilts hold), each
 * view reprojected onto the quad, lit like the object (a `MeshStandardNodeMaterial` with the source's roughness and
 * metalness).
 */
const createImpostorMaterial = (impostor: ScatterImpostor, source: NodeMaterial | undefined, uniforms: FadeUniforms, band: LevelBand): NodeMaterial => {
  const standard = source as (NodeMaterial & { roughness?: number; metalness?: number }) | undefined
  const material = new MeshStandardNodeMaterial({ roughness: standard?.roughness ?? 0.9, metalness: standard?.metalness ?? 0, side: DoubleSide })
  const frames = impostor.framesPerSide
  const instance = attribute(INSTANCE_ATTRIBUTE, 'vec4')
  const origin = instance.xyz
  const upAndScale = attribute(IMPOSTOR_UP_ATTRIBUTE, 'vec4')
  const objectY = upAndScale.xyz
  const objectZ = attribute(IMPOSTOR_FORWARD_ATTRIBUTE, 'vec3')
  // Its own +x, not Y × Z: a mirrored surface mesh mirrors the object too.
  const objectX = attribute(IMPOSTOR_RIGHT_ATTRIBUTE, 'vec3')
  const { size, mask } = objectFade(origin, instance.w, uniforms, band)
  const scale = upAndScale.w.mul(size)
  const toTile = (local: Node<'vec3'>): Node<'vec3'> => objectX.mul(local.x).add(objectY.mul(local.y)).add(objectZ.mul(local.z)) as Node<'vec3'>
  const centerOffset = vec3(impostor.center.x, impostor.center.y, impostor.center.z)
  const center = origin.add(toTile(centerOffset).mul(scale))
  // Towards the camera in the tile mesh's frame, from the model-view matrix: Rᵀ applied to the centre's view position,
  // negated (the matrix is a rotation and a translation; only its rotation matters here).
  const centerInView = modelViewMatrix.mul(vec4(center, 1)).xyz
  const toCamera = normalize(modelViewMatrix.transpose().mul(vec4(centerInView.negate(), 0)).xyz)
  // The direction seen from in the object's own frame, never below its horizon (the views stop there).
  const seen = normalize(vec3(toCamera.dot(objectX), max(toCamera.dot(objectY), 0.001), toCamera.dot(objectZ)))
  const [quadRight, quadUp] = viewBasisNode(seen)
  const corner = positionGeometry.xy
  const offset = quadRight.mul(corner.x).add(quadUp.mul(corner.y)).mul(impostor.viewRadius)

  material.positionNode = center.add(toTile(offset).mul(scale))
  // The four views around the direction, and where this corner falls on each.
  const grid = gridPositionNode(seen, frames)
  const cell = clamp(floor(grid), 0, frames - 2)
  const weight = grid.sub(cell)
  const cells = [vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1)].map(step => cell.add(step))
  const local = cells.map(each => {
    const [right, up] = viewBasisNode(viewDirectionNode(each, frames))

    return vec2(offset.dot(right), offset.dot(up))
      .div(impostor.viewRadius * 2)
      .add(0.5)
  })
  const cellVarying = varying(vec4(cell, weight), 'scatterImpostorCell')
  const localFirst = varying(vec4(local[0]!, local[1]!), 'scatterImpostorLocalFirst')
  const localSecond = varying(vec4(local[2]!, local[3]!), 'scatterImpostorLocalSecond')
  const axisX = varying(objectX, 'scatterImpostorX')
  const axisY = varying(objectY, 'scatterImpostorY')
  const axisZ = varying(objectZ, 'scatterImpostorZ')
  const fragmentCell = cellVarying.xy
  const fx = cellVarying.z
  const fy = cellVarying.w
  const weights = [float(1).sub(fx).mul(float(1).sub(fy)), fx.mul(float(1).sub(fy)), float(1).sub(fx).mul(fy), fx.mul(fy)]
  const locals = [localFirst.xy, localFirst.zw, localSecond.xy, localSecond.zw].map(each => clamp(each, 0, 1))
  let color: Node<'vec4'> = vec4(0) as Node<'vec4'>
  let normal: Node<'vec4'> = vec4(0) as Node<'vec4'>

  for (let index = 0; index < 4; index++) {
    const at = fragmentCell.add(cells[index]!.sub(cell)) as Node<'vec2'>

    color = color.add(sampleView(impostor, impostor.colorTexture, at, locals[index]!).mul(weights[index]!)) as Node<'vec4'>
    normal = normal.add(sampleView(impostor, impostor.normalTexture, at, locals[index]!).mul(weights[index]!)) as Node<'vec4'>
  }

  // The atlases are premultiplied by coverage (cleared to transparent black): divide it out.
  const coverage = max(color.w, 1e-4)

  material.colorNode = color.xyz.div(coverage)
  const objectNormal = normalize(normal.xyz.div(max(normal.w, 1e-4)).mul(2).sub(1))

  material.normalNode = transformNormalToView(axisX.mul(objectNormal.x).add(axisY.mul(objectNormal.y)).add(axisZ.mul(objectNormal.z)))
  const covered = color.w.greaterThan(0.5)

  material.maskNode = mask === null ? covered : covered.and(mask)

  return material
}

/**
 * The visible meshes under a surface into `meshes`, leaving out instanced ones, the scatter's own (`own`) and terrain
 * tiles (which a surface holding the earth would reach: they are scattered on as terrain, without a surface).
 */
const collectSurfaceMeshes = (surface: Object3D, own: Object3D, meshes: Mesh[]): void => {
  meshes.length = 0
  const walk = (object: Object3D): void => {
    if (!object.visible || object === own) return

    const mesh = object as Mesh
    const geometry = mesh.isMesh ? mesh.geometry : undefined

    if (
      geometry !== undefined &&
      (mesh as Partial<InstancedMesh>).isInstancedMesh !== true &&
      (geometry.getAttribute('position')?.count ?? 0) >= 3 &&
      !geometry.hasAttribute(TERRAIN_SURFACE_ATTRIBUTE)
    ) {
      meshes.push(mesh)
    }

    for (const child of object.children) walk(child)
  }

  walk(surface)
}

const sameElements = (first: readonly number[], second: ArrayLike<number>): boolean => {
  for (let index = 0; index < 16; index++) if (first[index] !== second[index]) return false

  return true
}

/** A mesh's bounding sphere in the world, into `target`. */
const surfaceSphere = (mesh: Mesh, target: Sphere): Sphere => {
  const geometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  return target.copy(geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld)
}

const distanceToSphere = (target: Sphere, point: Vector3): number => {
  const centre = target.center.distanceTo(point)

  farthestMeters = centre + target.radius

  return Math.max(0, centre - target.radius)
}

/** A mesh's region, radians (west, south, east, north, lowest, highest height): about its bounding sphere. */
const surfaceRegion = (mesh: Mesh): number[] => {
  const geometry = mesh.geometry

  if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

  mesh.updateWorldMatrix(true, false)
  const bounds = geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld)
  const [longitude, latitude] = toGeodetic(bounds.center.x, bounds.center.y, bounds.center.z, [0, 0])
  // Over the smallest radius of curvature (the meridian's at the equator), so the region never falls short.
  const angle = bounds.radius / MERIDIAN_RADIUS_METERS + 1e-9
  const south = Math.max(-Math.PI / 2, latitude! - angle)
  const north = Math.min(Math.PI / 2, latitude! + angle)
  const cosine = Math.cos(Math.max(Math.abs(south), Math.abs(north)))
  const halfWidth = cosine * Math.PI < angle ? Math.PI : angle / cosine

  return [longitude! - halfWidth, south, longitude! + halfWidth, north, 0, 0]
}

const findMesh = (scene: Object3D): Mesh | null => {
  if ((scene as Mesh).isMesh) return scene as Mesh

  for (const child of scene.children) {
    const mesh = findMesh(child)

    if (mesh !== null) return mesh
  }

  return null
}

const worldSpheres = new WeakMap<Mesh, Sphere>()

/**
 * Distance from a point to a terrain mesh's bounding sphere, in metres; 0 inside it. The sphere bounds the mesh as
 * loaded; exaggeration lifts the ground by up to the tile's highest point (`maximumHeightMeters`) times its excess.
 */
const distanceToMesh = (mesh: Mesh, point: Vector3, maximumHeightMeters: number, exaggeration: number): number => {
  let sphere = worldSpheres.get(mesh)

  if (sphere === undefined) {
    const geometry = mesh.geometry

    if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

    mesh.updateWorldMatrix(true, false)
    sphere = geometry.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld)
    worldSpheres.set(mesh, sphere)
  }

  const lift = Math.abs(exaggeration - 1) * Math.max(0, maximumHeightMeters)
  const centre = sphere.center.distanceTo(point)

  farthestMeters = centre + sphere.radius + lift

  return Math.max(0, centre - sphere.radius - lift)
}

/** A copy of a vertex attribute's values as plain floats (unpacking normalised or interleaved ones), or null without it. */
const copyAttribute = (values: BufferAttribute | InterleavedBufferAttribute | undefined): Float32Array | null => {
  if (values === undefined) return null

  if (!(values as InterleavedBufferAttribute).isInterleavedBufferAttribute && !values.normalized && values.array instanceof Float32Array) {
    return values.array.slice()
  }

  const copy = new Float32Array(values.count * values.itemSize)

  for (let index = 0; index < values.count; index++) {
    for (let component = 0; component < values.itemSize; component++) copy[index * values.itemSize + component] = values.getComponent(index, component)
  }

  return copy
}

const sequence = (count: number): Uint32Array => {
  return Uint32Array.from({ length: count }, (_, index) => index)
}

/** Copies of a density map's numbers, which a request transfers (the tile is asked again if the worker fails). */
const copyGrids = (grids: Record<string, Float32Array> | null): Record<string, Float32Array> | null => {
  return grids === null ? null : Object.fromEntries(Object.entries(grids).map(([name, grid]) => [name, grid.slice()]))
}

const emptyResult = (exaggeration: number): PlacementResult => {
  return {
    id: -1,
    matrices: new Float32Array(0),
    instances: new Float32Array(0),
    lifts: new Float32Array(0),
    ranks: new Float32Array(0),
    grounds: new Float32Array(0),
    groundOffsets: new Float32Array(0),
    candidates: 0,
    maximumScale: 1,
    maximumHeightOffsetMeters: 0,
    variantCounts: new Uint32Array(0),
    attributes: new Float32Array(0),
    exaggeration,
  }
}

/** The farthest point of the sphere last measured (`distanceToMesh`, `distanceToSphere`) from the camera, in metres. */
let farthestMeters = 0

/** The ellipsoid's smallest radius of curvature, b² / a: the meridian's at the equator. */
const MERIDIAN_RADIUS_METERS = 6_335_439
const cameraPosition = new Vector3()
const sphere = new Sphere()
const frustum = new Frustum()
const projection = new Matrix4()
const cameraInverse = new Matrix4()
const groupInverse = new Matrix4()
const modelView = new Matrix4()
