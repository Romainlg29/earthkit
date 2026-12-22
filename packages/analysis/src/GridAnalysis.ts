import type { Earth } from '@earthkit/globe'
import { PLUGIN_API_VERSION, type DrapedLayerHandle, type PluginContext, type PluginFrame, type StatefulPlugin } from '@earthkit/globe/plugin'
import { Vector3 } from 'three'

import { DrapedRaster } from './DrapedRaster.js'
import { boundsAround, ElevationGrid } from './ElevationGrid.js'
import { createTerrainHeightQuery } from './terrainHeightQuery.js'

/** What an analysis over an area shows now. */
export interface AnalysisState<Result> {
  /** `'waiting'`: for terrain to load where it is needed. */
  readonly status: 'idle' | 'waiting' | 'computing' | 'ready'
  /** From 0 to 1 while computing. */
  readonly progress: number
  /** The last result; it stays while a new one is worked out. */
  readonly result: Result | null
  /** The heights the result was worked out from. */
  readonly grid: ElevationGrid | null
}

/** A square to analyse. */
export interface AnalysisArea {
  center: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]]
  radiusMeters: number
  resolution: number
}

/** Time spent per frame, so the map stays smooth while an analysis runs. */
const FRAME_BUDGET_MILLISECONDS = 4
/** On frames that are slow anyway, this share of them, up to `LONGEST_BUDGET_MILLISECONDS`: the result would take minutes otherwise. */
const FRAME_BUDGET_SHARE = 0.2
const LONGEST_BUDGET_MILLISECONDS = 50
/** Terrain keeps loading for a while: seconds without a change before its heights are read again. */
const QUIET_SECONDS = 0.6
/** The heights are not read again from this many times further than the last time: coarser terrain is there. */
const FARTHER = 1.2

const cameraPosition = new Vector3()
const areaPosition = new Vector3()

/** What tells two values of a setting apart: arrays and dates are new objects in every render. */
const settingKey = (value: unknown): unknown => (value instanceof Date ? value.getTime() : Array.isArray(value) ? value.join() : value)

/**
 * What `Viewshed` and `SunHours` share: heights read from the terrain in view, an analysis spread over frames, and its
 * picture on the terrain. It runs again when the settings change, and as finer terrain loads.
 *
 * @internal
 */
export abstract class GridAnalysis<Result> implements StatefulPlugin<AnalysisState<Result>> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected state: AnalysisState<Result> = { status: 'idle', progress: 0, result: null, grid: null }
  protected readonly listeners = new Set<(state: AnalysisState<Result>) => void>()
  protected readonly raster = new DrapedRaster()
  protected handle: DrapedLayerHandle | null = null
  protected earth: Earth | null = null
  protected grid: ElevationGrid | null = null
  protected steps: Generator<number, Result> | null = null
  /** The next row of heights to read, or null when they are all read. */
  protected row: number | null = null
  protected heightsChanged = false
  protected terrainVersion = -1
  protected quietSeconds = 0
  protected sampledDistanceMeters = Infinity
  protected lastEdits: unknown = null

  constructor(name: string) {
    this.name = name
  }

  getState = (): AnalysisState<Result> => this.state

  subscribe = (listener: (state: AnalysisState<Result>) => void): (() => void) => {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    this.handle = context.registerDrapedLayer({
      id: this.name,
      premultipliedAlpha: true,
      bounds: () => this.raster.bounds,
      draw: inputs => this.raster.draw(inputs),
    })
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.raster.dispose()
      this.handle = null
      this.earth = null
    })
    this.terrainVersion = -1
    this.restart()
  }

  /** Reads the terrain and works everything out again. It happens by itself as terrain loads. */
  refresh(): void {
    if (this.grid === null) return this.restart()

    this.row = 0
    this.heightsChanged = true
    this.steps = null
    this.earth?.requestFrame()
  }

  /** Takes the settings whose value changed. Those in `look` change the picture only: nothing is worked out again. */
  protected applySettings<Settings extends { opacity: number }>(settings: Settings, change: Partial<Settings>, look: ReadonlySet<string>): void {
    const changed = Object.entries(change).filter(([key, value]) => value !== undefined && settingKey(value) !== settingKey(settings[key as keyof Settings]))

    if (changed.length === 0) return

    Object.assign(settings, Object.fromEntries(changed))
    this.raster.opacity.value = settings.opacity
    if (changed.every(([key]) => look.has(key))) this.repaint()
    else this.restart()
  }

  /** The square to analyse, or null for none. */
  protected abstract readArea(): AnalysisArea | null
  /** The analysis of a grid: yields its progress. Null while the grid lacks what it needs. */
  protected abstract analyse(grid: ElevationGrid): Generator<number, Result> | null
  /** The picture of a result: sRGB red, green, blue and alpha per point. */
  protected abstract paint(grid: ElevationGrid, result: Result, pixels: Uint8Array): void

  /** Starts over with a new grid, after the settings changed. */
  protected restart(): void {
    const area = this.readArea()
    const bounds = area === null ? null : boundsAround(area.center, area.radiusMeters)

    this.steps = null
    this.sampledDistanceMeters = Infinity
    this.quietSeconds = 0
    // Near the poles the map, and the terrain with it, ends.
    if (area === null || bounds === null || !(bounds[3] > bounds[1])) {
      this.grid = null
      this.row = null
      this.clearRaster()
      this.setState({ status: 'idle', progress: 0, result: null, grid: null })

      return
    }

    const { resolution } = area

    this.grid = new ElevationGrid({ bounds, columns: resolution, rows: resolution })
    this.refresh()
  }

  /** Paints the result held again: a colour changed. */
  protected repaint(): void {
    const { grid, result } = this.state

    if (grid === null || result === null) return

    const pixels = new Uint8Array(grid.columns * grid.rows * 4)
    const before = this.raster.bounds

    this.paint(grid, result, pixels)
    this.raster.setPicture(pixels, grid.columns, grid.rows, grid.bounds)
    if (before !== null) this.handle?.invalidate(before)

    this.handle?.invalidate(this.raster.bounds!)
    this.earth?.requestFrame()
  }

  protected clearRaster(): void {
    const { bounds } = this.raster

    this.raster.clear()
    if (bounds !== null) this.handle?.invalidate(bounds)

    this.earth?.requestFrame()
  }

  protected setState(change: Partial<AnalysisState<Result>>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener(this.state)
  }

  /** True while there is work left. */
  protected update(frame: PluginFrame): boolean {
    this.raster.startFrame()
    if (this.grid === null) return false

    const watching = this.watchTerrain(frame, this.grid)
    const working = this.row !== null || this.steps !== null

    if (working) {
      this.work(
        frame.earth,
        this.grid,
        Math.min(Math.max(FRAME_BUDGET_MILLISECONDS, frame.deltaSeconds * 1000 * FRAME_BUDGET_SHARE), LONGEST_BUDGET_MILLISECONDS),
      )
    }

    return watching || working
  }

  /** Has the heights read again when other terrain, finer or missing before, has come in: the analysis follows if they changed. True while it waits for quiet. */
  protected watchTerrain({ earth, camera, deltaSeconds }: PluginFrame, grid: ElevationGrid): boolean {
    const version = earth.terrain?.visibleTilesVersion ?? -1

    if (earth.terrain !== null && earth.terrain.terrainEdits !== this.lastEdits) {
      this.lastEdits = earth.terrain.terrainEdits
      // The ground itself changed: from any distance, what was read is out of date.
      this.sampledDistanceMeters = Infinity
    }

    if (version !== this.terrainVersion) {
      this.terrainVersion = version
      this.quietSeconds = 0

      return true
    }

    if (this.quietSeconds >= QUIET_SECONDS) return false

    this.quietSeconds += deltaSeconds
    if (this.quietSeconds < QUIET_SECONDS) return true

    const { bounds } = grid
    const middle = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] as [number, number]
    const distance = cameraPosition.setFromMatrixPosition(camera.matrixWorld).distanceTo(earth.camera.toScenePosition(middle, areaPosition))

    if (distance > this.sampledDistanceMeters * FARTHER && grid.missingShare === 0) return false

    this.sampledDistanceMeters = Math.min(distance, this.sampledDistanceMeters)
    this.row = 0

    return true
  }

  /** A frame's share of the work: heights first, then the analysis. */
  protected work(earth: Earth, grid: ElevationGrid, budgetMilliseconds: number): void {
    const end = performance.now() + budgetMilliseconds

    if (this.row === null) this.compute(grid, end)
    else this.readHeights(earth, grid, end)
  }

  protected readHeights(earth: Earth, grid: ElevationGrid, end: number): void {
    const heightAt = createTerrainHeightQuery(earth)
    let row = this.row ?? 0

    for (; row < grid.rows && performance.now() < end; row++) if (grid.sampleRows(heightAt, row, row + 1)) this.heightsChanged = true

    this.row = row < grid.rows ? row : null
    if (this.row !== null || !this.heightsChanged) return

    this.heightsChanged = false
    this.steps = this.analyse(grid)
    this.setState({ status: this.steps === null ? 'waiting' : 'computing', progress: 0 })
  }

  protected compute(grid: ElevationGrid, end: number): void {
    while (this.steps !== null && performance.now() < end) {
      const step = this.steps.next()

      if (step.done === true) {
        this.steps = null
        this.setState({ status: 'ready', progress: 1, result: step.value, grid })
        this.repaint()
      } else if (step.value - this.state.progress >= 0.1) this.setState({ progress: step.value })
    }
  }
}
