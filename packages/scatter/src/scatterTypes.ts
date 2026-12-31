import type { BufferGeometry, InstancedMesh, Material, Mesh, Object3D, Vector3 } from 'three'
import type { NodeMaterial } from 'three/webgpu'

import type { ScatterExpression } from './expression.js'
import type { CullingHandle } from './gpuCulling.js'
import type { ScatterImpostor, ScatterImpostorOptions } from './impostor.js'
import type { Scatter } from './Scatter.js'
import type { LevelBand } from './scatterMaterials.js'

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
export interface TileScatter {
  /** The terrain tile, or the surface's mesh itself. */
  readonly tile: object
  readonly terrainMesh: Mesh
  /** The geometry it was placed on: a surface mesh given another is placed again. */
  readonly geometry: BufferGeometry
  /** The version of the ground's positions it was placed on: terrain edits move them in place. */
  readonly groundVersion: number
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
  avoided: Map<object, number> | null
}

/** What the scatter reads of a 3DTilesRenderer tile. */
export interface TerrainTile {
  boundingVolume?: { region?: number[] }
  engineData?: { scene?: Object3D | null }
}

/** The terrain's tiles, which tell when a tile's model goes. */
export interface TileEventDispatcher {
  addEventListener(type: 'dispose-model', listener: (event: { tile: TerrainTile }) => void): void
  removeEventListener(type: 'dispose-model', listener: (event: { tile: TerrainTile }) => void): void
}

/** A tile's objects of one variant: one instance per object, sorted by rank from high to low. */
export interface VariantMesh {
  /** One instanced mesh per level of detail, sharing the per-object attributes. */
  levels: { mesh: InstancedMesh; level: ScatterLevel }[]
  /** Per object: its height as a vector, which exaggeration scales. */
  lifts: Float32Array
  ranks: Float32Array
  /** Per object: its origin and rank (4), in the tile mesh's frame, as drawn (lifted). With GPU culling, a view of the pool's. */
  instances: Float32Array
  /** Per object, `axesStride` numbers: its matrix, or with GPU culling a view of the pool's axes. Both start with its +x axis. */
  axes: Float32Array
  axesStride: number
  /** Its range in the variant's pool, with GPU culling. */
  culling: CullingHandle | null
}

/** One level of detail of one variant: drawn for the objects from `startMeters` to `endMeters` from the camera. */
export interface ScatterLevel {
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
