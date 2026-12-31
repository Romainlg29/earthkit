import { compileInBackground } from '@earthkit/globe/rendering'
import type { PluginContext } from '@earthkit/globe/plugin'
import { Sphere, Vector3 } from 'three'
import { attribute } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { scatterAttributeName } from './attributeName.js'
import { ScatterFrame } from './scatterFrame.js'
import { NO_SWITCH_METERS } from './scatterMaterials.js'
import { PLACEMENT_KEYS, resolveScatterSettings } from './scatterSettings.js'
import type {
  ScatterAvoidance,
  ScatterDensitySampler,
  ScatterInspection,
  ScatterObject,
  ScatterOptions,
  ScatterSettings,
  ScatterTileEvent,
  TileScatter,
} from './scatterTypes.js'
import type { Object3D } from 'three'

export { resolveScatterSettings } from './scatterSettings.js'
export type {
  ScatterAvoidance,
  ScatterDensitySample,
  ScatterDensitySampler,
  ScatterInspection,
  ScatterLevelOfDetail,
  ScatterObject,
  ScatterOptions,
  ScatterSettings,
  ScatterTileEvent,
} from './scatterTypes.js'
export { scatterAttributeName }

/** A search of `objectsWithin`: its centre and radius, what it found, and scratch. */
interface ObjectQuery {
  center: Vector3
  radiusMeters: number
  found: ScatterObject[]
  point: Vector3
  tileSphere: Sphere
}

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
 * Every terrain tile near enough places its objects in a worker, from a seeded grid over the globe, so a place keeps the same
 * objects at every level of detail and across sessions. A tile is one draw call per variant, drawing as many objects as its
 * distance calls for; objects follow the terrain's exaggeration, and are hidden on the flat map.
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
export class Scatter extends ScatterFrame {
  constructor(options: ScatterOptions) {
    super(options, createScatterWorker)
    this.avoidList = this.resolveAvoid(options.avoid === undefined ? [] : options.avoid)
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

    const query: ObjectQuery = { center, radiusMeters, found: [], point: new Vector3(), tileSphere: new Sphere() }

    this.group.updateWorldMatrix(true, true)
    for (const state of this.tiles.values()) {
      // Only the tiles seen this frame: a tile hidden since (a parent the terrain refined) holds the same objects as the
      // tiles that replaced it, at its old exaggeration.
      if (state.meshes === null || state.meshes.length === 0 || state.seenFrame !== this.frame) continue

      if (this.tileReaches(state, query)) this.collectObjects(state, query)
    }

    const { found } = query

    found.sort((first, second) => first.distanceMeters - second.distanceMeters)
    if (found.length > limit) found.length = Math.max(0, Math.floor(limit))

    return found
  }

  /** Whether a tile may hold objects within the query's radius: its mesh's bounding sphere grown by its objects and the exaggeration's lift. */
  protected tileReaches(state: TileScatter, query: ObjectQuery): boolean {
    const { tileSphere } = query
    const geometry = state.terrainMesh.geometry

    if (geometry.boundingSphere === null) geometry.computeBoundingSphere()

    if (geometry.boundingSphere === null) return true

    tileSphere.copy(geometry.boundingSphere).applyMatrix4(state.terrainMesh.matrixWorld)
    const lift = Math.abs(state.exaggeration - 1) * Math.max(Math.abs(state.region[4] ?? 0), Math.abs(state.region[5] ?? 0))
    const reach = tileSphere.radius + query.radiusMeters + lift + state.maximumHeightOffsetMeters + this.objectRadius * state.maximumScale

    return !(tileSphere.center.distanceTo(query.center) > reach)
  }

  /** Adds a tile's objects within the query's radius to its `found`. */
  protected collectObjects(state: TileScatter, query: ObjectQuery): void {
    const { point, center, radiusMeters, found } = query

    for (const { levels, ranks, instances, axes, axesStride } of state.meshes!) {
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

        const scale = Math.hypot(axes[index * axesStride]!, axes[index * axesStride + 1]!, axes[index * axesStride + 2]!) * metersPerUnit

        found.push({ position: point.clone(), distanceMeters, variant, scale, tile: state.tile })
      }
    }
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
    // Checked as given: an app without types may pass anything.
    const given: unknown = avoid

    if (!Array.isArray(given)) {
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
      this.useCulling(null)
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
}
