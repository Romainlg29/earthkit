import type { Earth, Terrain } from '@earthkit/globe'
import type { BackgroundCompilationGroup } from '@earthkit/globe/rendering'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '@earthkit/globe/plugin'
import { Group, type BufferGeometry, type Material, type Mesh, type Object3D } from 'three'
import { uniform } from 'three/tsl'
import type { NodeMaterial } from 'three/webgpu'

import type { GpuCulling } from './gpuCulling.js'
import { createGroundTintShading, createGroundTintUniforms, PATCH_SEED_SALT } from './groundTint.js'
import type { ScatterImpostor } from './impostor.js'
import type { SharedPlacementWorker } from './placementWorkerPool.js'
import type { Scatter } from './Scatter.js'
import { buildLevels, buildShadowLevels, compileLevels, horizontalRadius, objectRadiusOf } from './scatterLevels.js'
import type { FadeUniforms, FloatUniform, WindUniforms } from './scatterMaterials.js'
import { resolveLevelsOfDetail, resolveScatterSettings } from './scatterSettings.js'
import type {
  ScatterAvoidance,
  ScatterDensitySampler,
  ScatterInspection,
  ScatterLevel,
  ScatterOptions,
  ScatterSettings,
  ScatterTileEvent,
  TerrainTile,
  TileScatter,
} from './scatterTypes.js'

let defaultNameCount = 0

/** The geometries passed, checked: an error states the fix. */
const checkedGeometries = (geometry: ScatterOptions['geometry']): readonly BufferGeometry[] => {
  const geometries: readonly BufferGeometry[] = Array.isArray(geometry) ? geometry : [geometry as BufferGeometry]

  if (geometries.length === 0 || geometries.some(each => (each as Partial<BufferGeometry> | undefined)?.isBufferGeometry !== true)) {
    throw new Error(
      'Scatter: geometry is required: pass the object to scatter, a BufferGeometry standing on y = 0 with +y up, in metres (the package ships none), or an array of them.',
    )
  }

  return geometries
}

/** The materials passed, one per geometry, checked: an error states the fix. */
const checkedMaterials = (material: ScatterOptions['material'], geometries: readonly BufferGeometry[]): readonly (Material | undefined)[] => {
  const materials: readonly (Material | undefined)[] = Array.isArray(material) ? material : geometries.map(() => material as Material | undefined)

  if (materials.length !== geometries.length) {
    throw new Error(
      `Scatter: material must be one material, or an array with one per geometry; got ${materials.length} materials for ${geometries.length} geometries.`,
    )
  }

  if (materials.some(each => each !== undefined && (each as Partial<NodeMaterial>).isNodeMaterial !== true)) {
    throw new Error('Scatter: material must be a node material (MeshStandardNodeMaterial from three/webgpu), not a classic one such as MeshStandardMaterial.')
  }

  return materials
}

/**
 * Internal: what a `Scatter` holds, and how it is made from its options (`Scatter` documents them); its behaviour is built on
 * it in layers, each in a file of its own: placing (`scatterPlacing.ts`), meshes (`scatterMeshes.ts`), frames (`scatterFrame.ts`).
 * @internal
 */
export abstract class ScatterState implements EarthPlugin {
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

  constructor(options: ScatterOptions, defaultCreateWorker: () => Worker) {
    const {
      name,
      geometry,
      material,
      maximumInstancesPerTile = 16_384,
      createWorker = defaultCreateWorker,
      densityMap = null,
      surface = null,
      levelsOfDetail = null,
      avoid: _avoid,
      ...settings
    } = options
    const geometries = checkedGeometries(geometry)

    if (!(maximumInstancesPerTile >= 1)) throw new Error(`Scatter: maximumInstancesPerTile must be 1 or more, got ${maximumInstancesPerTile}.`)

    const materials = checkedMaterials(material, geometries)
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

    this.levels = buildLevels({ geometries, materials, levelLists, uniforms, ownedImpostors: this.ownedImpostors })
    this.materials = this.levels.map(levels => levels[0]!.material)
    this.footprintRadii = geometries.map(each => horizontalRadius(each))
    this.shadowLevels = buildShadowLevels(this.footprintRadii, uniforms, {
      opacity: this.contactShadowOpacity,
      radius: this.contactShadowRadius,
      distance: this.contactShadowDistance,
    })
    compileLevels(this.levels, { levelLists, materials }, this.compilationGroups)
    this.material = this.materials[0]!
    this.maximumInstancesPerTile = Math.floor(maximumInstancesPerTile)
    this.createWorker = createWorker
    this.densityMapValue = densityMap
    this.surfaceValue = surface
    this.objectRadius = objectRadiusOf(this.levels)
    this.settingsValue = resolveScatterSettings(settings)
    this.applyDistances()
    this.group.name = this.name
  }

  abstract install(context: PluginContext): void

  abstract uninstall(): void

  /** Drops a tile's objects (and its request out, if any). */
  protected abstract disposeTile(tile: object): void

  protected clearTiles(): void {
    for (const tile of [...this.tiles.keys()]) this.disposeTile(tile)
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
}
