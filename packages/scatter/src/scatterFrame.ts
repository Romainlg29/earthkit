import type { Terrain } from '@earthkit/globe'
import type { PluginFrame } from '@earthkit/globe/plugin'
import type { Camera, Mesh, Object3D } from 'three'

import { GpuCulling, supportsGpuCulling } from './gpuCulling.js'
import { visibleCount } from './placement/seededBlocks.js'
import {
  GROUND_ATTRIBUTE,
  GROUND_OFFSET_ATTRIBUTE,
  IMPOSTOR_FORWARD_ATTRIBUTE,
  IMPOSTOR_RIGHT_ATTRIBUTE,
  IMPOSTOR_UP_ATTRIBUTE,
  INSTANCE_ATTRIBUTE,
  NO_SWITCH_METERS,
  type FloatUniform,
} from './scatterMaterials.js'
import { ScatterMeshes } from './scatterMeshes.js'
import {
  cameraInverse,
  cameraPosition,
  collectSurfaceMeshes,
  distanceToMesh,
  distanceToSphere,
  findMesh,
  forgetDistance,
  frustum,
  groundVersion,
  groupInverse,
  measured,
  modelView,
  projection,
  sameElements,
  sphere,
  surfaceRegion,
  surfaceSphere,
} from './scatterSurface.js'
import type { ScatterDensitySampler, ScatterLevel, TerrainTile, TileEventDispatcher, TileScatter, VariantMesh } from './scatterTypes.js'

/** Tiles kept, out of view, with their objects placed, so panning back does not place them again. */
const MAXIMUM_HIDDEN_TILES = 64
/** Tiles each scatter has out in the worker at once: enough to keep it busy, few enough that the nearest go first. */
const REQUESTS_IN_FLIGHT = 2
/** Tiles each scatter may have reading its density map at once (fetching tiles), besides those in the worker. */
const SAMPLES_IN_FLIGHT = 4

/** A placed tile's distances this frame, as its levels of detail are shown (one, reused). */
interface TileView {
  distanceMeters: number
  inView: boolean
  nearestMeters: number
  farthestMeters: number
  halfCrossfade: number
}

/** The longest unseen first. */
const bySeenFrame = (first: TileScatter, second: TileScatter): number => first.seenFrame - second.seenFrame

/** The nearest first. */
const byDistance = (first: TileScatter, second: TileScatter): number => first.distanceMeters - second.distanceMeters

/**
 * Whether a level's band reaches a tile's distances; an impostor held off is drawn (collapsed) only to compile its shader, where it will take over.
 * @hot
 */
const levelReaches = (level: ScatterLevel, view: TileView): boolean => {
  const { farthestMeters, halfCrossfade } = view
  const startMeters = level.band.start?.value ?? 0
  const endMeters = level.band.end?.value ?? Infinity
  const compiling = level.impostorState !== null && !level.impostorState.compiled && farthestMeters >= level.startMeters * (1 - halfCrossfade)

  return compiling || (farthestMeters >= startMeters * (1 - halfCrossfade) && view.nearestMeters <= endMeters * (1 + halfCrossfade))
}

/**
 * Internal: a scatter's frames: the tiles (or a surface's meshes) walked, each drawn at its distance or queued to be
 * placed, and the GPU culling run over them.
 * @internal
 */
export abstract class ScatterFrame extends ScatterMeshes {
  /** The terrain's exaggeration this frame (1 on a surface). */
  protected frameExaggeration = 1
  /** The tiles seen this frame and waiting to be placed (reused). */
  protected waiting: TileScatter[] = []
  /** The tiles not seen this frame (reused). */
  protected hidden: TileScatter[] = []
  protected tileView: TileView = { distanceMeters: 0, inView: false, nearestMeters: 0, farthestMeters: 0, halfCrossfade: 0 }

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

  protected attachTerrain(terrain: Terrain | null): void {
    if (this.terrain === terrain) return

    this.clearTiles()
    ;(this.terrain?.tiles as unknown as TileEventDispatcher | undefined)?.removeEventListener('dispose-model', this.onDisposeModel)
    this.terrain = terrain
    ;(terrain?.tiles as unknown as TileEventDispatcher | undefined)?.addEventListener('dispose-model', this.onDisposeModel)
  }

  /** @hot */
  protected update({ earth, camera, morph, renderer, deltaSeconds }: PluginFrame): boolean {
    this.attachTerrain(earth.terrain)
    if (renderer !== undefined) this.bakeImpostors(renderer)

    const terrain = this.terrain
    const surface = this.surfaceValue

    this.resetStatistics()
    this.advanceSway(deltaSeconds ?? 0)
    // On the flat map the terrain is laid flat in its vertex shader; the objects are not (yet).
    this.group.visible = (surface !== null || terrain !== null) && morph === 0
    if (!this.group.visible) return false

    this.useCulling(this.settingsValue.gpuCulling && supportsGpuCulling(renderer))
    this.statistics.culling = this.culling === null ? 'tiles' : 'gpu'

    ++this.frame
    this.frameExaggeration = surface === null ? terrain!.exaggeration : 1

    this.measureFrame(camera)
    this.waiting.length = 0
    if (surface === null) this.visitTerrain(terrain!)
    else this.visitSurface(surface, camera)

    this.hideUnseen()
    if (this.waiting.length > 0) this.requestWaiting(this.waiting)

    this.culling?.run(renderer, camera)

    // Swaying objects move every frame.
    return this.statistics.tilesPending > 0 || (this.settingsValue.windSwayDegrees > 0 && this.swayingDrawn > 0)
  }

  /** Bakes the impostors once, in the background (their shaders compile first); the bake keeps the first. */
  protected bakeImpostors(renderer: NonNullable<PluginFrame['renderer']>): void {
    for (const levels of this.levels) for (const { impostor } of levels) impostor?.bake(renderer)
  }

  /**
   * The camera's and the group's frames this frame, and the GPU culling's bounds.
   * @hot
   */
  protected measureFrame(camera: Camera): void {
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    cameraInverse.copy(camera.matrixWorld).invert()
    this.group.updateWorldMatrix(true, false)
    groupInverse.copy(this.group.matrixWorld).invert()
    if (this.culling !== null) this.updateCullingBounds(this.culling)
  }

  /**
   * Starts this frame's counts.
   * @hot
   */
  protected resetStatistics(): void {
    const { statistics } = this

    statistics.tiles = this.tiles.size
    statistics.tilesDrawn = 0
    statistics.tilesPending = 0
    statistics.instances = 0
    statistics.instancesDrawn = 0
    statistics.drawCalls = 0
    statistics.impostorsBaking = 0
    statistics.placement = this.usesWorker() ? 'worker' : 'main thread'
    statistics.culling = this.culling === null ? 'tiles' : 'gpu'
    this.swayingDrawn = 0
  }

  /**
   * The sway's cycle, from this frame's time step (a pause after rendering on demand only skips ahead).
   * @hot
   */
  protected advanceSway(deltaSeconds: number): void {
    const phase = this.wind.phase as FloatUniform

    phase.value = (phase.value + this.settingsValue.windSwayFrequencyHertz * Math.PI * 2 * Math.min(deltaSeconds, 1)) % (Math.PI * 2)
  }

  /**
   * Room for the wind's lean and the contact shadows' discs around each object, for the GPU culling.
   * @hot
   */
  protected updateCullingBounds(culling: GpuCulling): void {
    const { contactShadowOpacity, contactShadowRadius, windSwayDegrees } = this.settingsValue
    // The shader shears each vertex by its height times the lean in radians.
    const radius = this.objectRadius * (1 + (windSwayDegrees * Math.PI) / 180)
    let lowest = 0

    for (const state of this.tiles.values()) lowest = Math.max(lowest, state.maximumHeightOffsetMeters)

    const shadowReach = contactShadowOpacity > 0 ? contactShadowRadius * this.objectRadius + lowest : 0
    const overlap = this.crossfadesOverlap() ? 1 : 0

    if (this.cullingRadius.value !== radius || this.cullingShadowReach.value !== shadowReach || this.cullingCrossfadesOverlap.value !== overlap) {
      this.cullingRadius.value = radius
      this.cullingShadowReach.value = shadowReach
      this.cullingCrossfadesOverlap.value = overlap
      culling.version++
    }
  }

  /**
   * Whether adjacent crossfades overlap: the next switch's starts before this one's ends.
   * @hot
   */
  protected crossfadesOverlap(): boolean {
    const half = this.settingsValue.levelOfDetailCrossfade / 2
    let overlap = false

    for (const levels of this.levels) {
      for (let index = 2; index < levels.length; index++) {
        const previous = levels[index - 1]!.band.start?.value ?? NO_SWITCH_METERS
        const next = levels[index]!.band.start?.value ?? NO_SWITCH_METERS

        if (next < NO_SWITCH_METERS && next * (1 - half) - 2e-3 <= previous * (1 + half) + 2e-3) overlap = true
      }
    }

    return overlap
  }

  /**
   * Visits the terrain's tiles in view: those whose ground terrain edits moved are placed again.
   * @hot
   */
  protected visitTerrain(terrain: Terrain): void {
    for (const tile of terrain.tiles.visibleTiles as Iterable<TerrainTile>) {
      const region = tile.boundingVolume?.region
      const scene = tile.engineData?.scene

      if (region === undefined || scene == null) continue

      const held = this.tiles.get(tile)
      const terrainMesh = held?.terrainMesh ?? findMesh(scene)

      if (held !== undefined && held.groundVersion !== groundVersion(held.terrainMesh)) {
        forgetDistance(held.terrainMesh)
        this.disposeTile(tile)
      }

      if (terrainMesh !== null) this.visit(tile, terrainMesh, region, false)
    }
  }

  /**
   * Visits a surface's meshes: those moved or given another geometry are placed again, those gone dropped.
   * @hot
   */
  protected visitSurface(surface: Object3D, camera: Camera): void {
    surface.updateWorldMatrix(true, true)
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, cameraInverse))
    collectSurfaceMeshes(surface, this.group, this.surfaceMeshes)
    this.walked.clear()
    for (const mesh of this.surfaceMeshes) {
      this.walked.add(mesh)
      const held = this.tiles.get(mesh)

      if (held !== undefined && (held.geometry !== mesh.geometry || !sameElements(held.matrixWorld, mesh.matrixWorld.elements))) this.disposeTile(mesh)

      this.visit(mesh, mesh, null, true)
    }

    // Meshes gone from the surface (unloaded, removed, hidden) are dropped at once: their owner may dispose them.
    // Deleting the entry at hand while iterating a Map is safe: `disposeTile` removes only that one.
    for (const state of this.tiles.values()) if (state.surface && !this.walked.has(state.tile)) this.disposeTile(state.tile)
  }

  /**
   * Hides the tiles not seen this frame, and lets the longest unseen go past `MAXIMUM_HIDDEN_TILES`.
   * @hot
   */
  protected hideUnseen(): void {
    const hidden = this.hidden
    let instances = 0

    hidden.length = 0
    for (const state of this.tiles.values()) {
      const { instanceCount } = state

      instances += instanceCount
      if (state.seenFrame === this.frame) continue

      if (state.meshes !== null) for (const { levels } of state.meshes) for (const { mesh } of levels) mesh.visible = false

      hidden[hidden.length] = state
    }

    this.statistics.instances += instances

    if (hidden.length > MAXIMUM_HIDDEN_TILES) {
      hidden.sort(bySeenFrame)
      for (let index = 0; index < hidden.length - MAXIMUM_HIDDEN_TILES; index++) this.disposeTile(hidden[index]!.tile)
    }

    hidden.length = 0
  }

  /**
   * Reads the density map for, or places, the waiting tiles: the nearest first, a few at once.
   * @hot
   */
  protected requestWaiting(waiting: TileScatter[]): void {
    // The main thread places one tile a frame, the worker keeps a few out.
    waiting.sort(byDistance)
    const densityMap = this.densityMapValue

    // With a density map, tiles read it first (a few at once, fetching its tiles), then wait their turn to be placed.
    if (densityMap !== null) this.readWaiting(waiting, densityMap)

    // Counted from what the worker still has, answered or dropped here, so stale requests hold their slot until done.
    let slots = this.usesWorker() ? REQUESTS_IN_FLIGHT - (this.worker?.outstanding(this) ?? 0) : 1

    for (let index = 0; index < waiting.length && slots > 0; index++) {
      const state = waiting[index]!

      if (densityMap !== null && state.densityGrid === null) continue

      this.requestPlacement(state, this.frameExaggeration)
      slots--
    }
  }

  /**
   * Starts reading the density map for the first waiting tiles not read yet, as many as may read at once.
   * @hot
   */
  protected readWaiting(waiting: TileScatter[], densityMap: ScatterDensitySampler): void {
    const now = performance.now()
    let reads = SAMPLES_IN_FLIGHT - this.sampling

    for (let index = 0; index < waiting.length && reads > 0; index++) {
      const state = waiting[index]!

      if (state.densityGrid !== null || state.samplingId !== null || now < state.densityRetryAt) continue

      this.readDensityMap(state, densityMap)
      reads--
    }
  }

  /**
   * Holds a terrain tile or a surface mesh seen this frame: draws its objects, or queues it to be placed.
   * @hot
   */
  protected visit(key: object, terrainMesh: Mesh, region: readonly number[] | null, surface: boolean): void {
    // A surface's mesh may move: its sphere is measured each frame (a terrain tile's once).
    const distanceMeters = surface
      ? distanceToSphere(surfaceSphere(terrainMesh, sphere), cameraPosition)
      : distanceToMesh(terrainMesh, cameraPosition, region?.[5] ?? 0, this.frameExaggeration)

    if (distanceMeters > this.settingsValue.maximumDistanceMeters) return

    let state = this.tiles.get(key)

    if (state === undefined) {
      state = this.createTileState(key, terrainMesh, region, surface)
      this.tiles.set(key, state)
    }

    state.seenFrame = this.frame
    state.distanceMeters = distanceMeters
    if (state.meshes === null) {
      this.statistics.tilesPending++
      if (state.requestId === null && state.samplingId === null && !this.waitsForAvoided(state)) this.waiting[this.waiting.length] = state

      return
    }

    if (state.exaggeration !== this.frameExaggeration) this.liftInstances(state, this.frameExaggeration)

    this.drawTile(state, state.meshes, distanceMeters)
  }

  /** A tile's entry, before it is placed. */
  protected createTileState(key: object, terrainMesh: Mesh, region: readonly number[] | null, surface: boolean): TileScatter {
    return {
      tile: key,
      terrainMesh,
      geometry: terrainMesh.geometry,
      groundVersion: groundVersion(terrainMesh),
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
      exaggeration: this.frameExaggeration,
      distanceMeters: 0,
      seenFrame: this.frame,
    }
  }

  /**
   * Shows a placed tile's levels of detail that reach its distances, and queues its candidates for the GPU culling.
   * @hot
   */
  protected drawTile(state: TileScatter, meshes: VariantMesh[], distanceMeters: number): void {
    const { fullDensityDistanceMeters, maximumDistanceMeters, thinningCompensation, levelOfDetailCrossfade } = this.settingsValue
    // A surface's mesh is walked in view or not: culled here with its sphere, grown by the objects at their largest.
    const growth = Math.max(1, distanceMeters / fullDensityDistanceMeters) ** thinningCompensation

    // The distances its objects stand at, as far as its levels of detail go: those a tile cannot reach are not drawn.
    const reach = this.objectRadius * state.maximumScale * growth + state.maximumHeightOffsetMeters
    const view = this.tileView

    if (state.surface) sphere.radius += reach

    view.distanceMeters = distanceMeters
    view.inView = !state.surface || frustum.intersectsSphere(sphere)
    view.nearestMeters = Math.max(0, distanceMeters - reach)
    view.farthestMeters = Math.min(measured.farthestMeters + reach, maximumDistanceMeters)
    view.halfCrossfade = levelOfDetailCrossfade / 2
    let drawn = 0

    for (const variantMesh of meshes) {
      const variantDrawn = this.drawVariant(variantMesh, view)

      drawn += variantDrawn
    }

    if (drawn > 0) {
      this.statistics.tilesDrawn++
      this.statistics.instancesDrawn += drawn
    }
  }

  /**
   * Shows a variant's levels that reach the tile's distances; returns the objects drawn.
   * @hot
   */
  protected drawVariant({ levels, ranks, culling }: VariantMesh, view: TileView): number {
    const count = visibleCount(ranks, ranks.length, view.distanceMeters, this.settingsValue.fullDensityDistanceMeters)
    let shown = false
    let swaying = 0

    for (const { mesh, level } of levels) {
      mesh.count = count
      if (level.contactShadow === true) {
        // Last of the variant's meshes: drawn only under objects drawn this frame.
        mesh.visible = shown && this.settingsValue.contactShadowOpacity > 0 && view.nearestMeters <= this.settingsValue.contactShadowDistanceMeters
        if (mesh.visible) this.statistics.drawCalls++

        continue
      }

      mesh.visible = count > 0 && view.inView && levelReaches(level, view)
      if (mesh.visible) {
        shown = true
        this.statistics.drawCalls++
        if (level.impostor === null) swaying = count
      }
    }

    this.swayingDrawn += swaying
    if (!shown) return 0

    // Its candidates, culled on the GPU this frame (seen through the tile's mesh).
    if (culling !== null) {
      modelView.multiplyMatrices(cameraInverse, this.group.matrixWorld).multiply(levels[0]!.mesh.matrix)
      culling.pool.queue(culling, count, modelView)
    }

    return count
  }
}
