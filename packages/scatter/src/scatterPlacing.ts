import { HEIGHT_OFFSET_ATTRIBUTE } from '@earthkit/globe/tiles'
import { TERRAIN_SURFACE_ATTRIBUTE } from '@earthkit/globe/nodes'

import { runPlacement, type PlacementRequest, type PlacementResponse, type PlacementResult } from './placementTask.js'
import { nextRequestId, SharedPlacementWorker } from './placementWorkerPool.js'
import type { Scatter } from './Scatter.js'
import { ScatterState } from './scatterState.js'
import { copyAttribute, copyGrids, emptyResult, sequence } from './scatterSurface.js'
import type { ScatterDensitySampler, TileScatter } from './scatterTypes.js'

/** The density map's grid over a terrain tile, per side: about 20 m cells on the nearest tiles. */
const DENSITY_GRID_SIZE = 128
/** How long a tile waits before reading its density map again after a failed reading, in milliseconds. */
const DENSITY_RETRY_MILLISECONDS = 3000

/**
 * Internal: a scatter's placing: its tiles' requests to the worker (or the main thread), the density map read for them
 * first, and the other scatters' objects they keep clear of (`avoid`).
 * @internal
 */
export abstract class ScatterPlacing extends ScatterState {
  /** Makes a placed tile's meshes from the worker's arrays. */
  protected abstract receive(result: PlacementResult, state: TileScatter): void

  protected usesWorker(): boolean {
    return this.createWorker !== null && !this.workerFailed
  }

  /** Reads the density map over a tile's region, for its placement in a later frame. */
  protected readDensityMap(state: TileScatter, densityMap: ScatterDensitySampler): void {
    const id = nextRequestId()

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
      id: nextRequestId(),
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

    for (const { levels, lifts, ranks, instances, axes, axesStride } of state.meshes!) {
      const variant = this.levels.findIndex(each => each[0] === levels[0]!.level)
      const radius = this.footprintRadii[Math.max(0, variant)]!

      for (let index = 0; index < ranks.length; index++) {
        // Its scale in mesh units: the length of its matrix's first axis.
        const scale = Math.hypot(axes[index * axesStride]!, axes[index * axesStride + 1]!, axes[index * axesStride + 2]!)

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
  protected avoidedRemoved(scatter: object): void {
    let changed = false

    for (const [tile, state] of [...this.tiles]) {
      if ((state.avoided?.get(scatter) ?? -1) < 0) continue

      this.disposeTile(tile)
      changed = true
    }

    if (changed) this.earth?.requestFrame()
  }

  /** Told by a scatter this one avoids that it placed a tile: a tile of this one placed without it is placed again. */
  protected avoidedTilePlaced(scatter: object, tile: object, placement: number): void {
    const state = this.tiles.get(tile)

    // Not `state?.avoided === null`: with no state that is false, and the method must return
    // oxlint-disable-next-line typescript/prefer-optional-chain
    if (state === undefined || state.avoided === null) return

    if (state.avoided.get(scatter) === placement) return

    this.disposeTile(tile)
    this.earth?.requestFrame()
  }
}
