import { GeographicLines, type Earth } from '@earthkit/globe'
import { PLUGIN_API_VERSION, type PluginContext, type PluginFrame, type StatefulPlugin } from '@earthkit/globe/plugin'
import { Color, type ColorRepresentation } from 'three'

import { computeLineOfSight, type LineOfSightOptions, type LineOfSightResult, type SightPoint } from './computeLineOfSight.js'
import type { HeightQuery } from './ElevationGrid.js'
import { createTerrainHeightQuery } from './terrainHeightQuery.js'

/** One line to look along. */
export interface Sight {
  observer: SightPoint
  target: SightPoint
}

/** The settings of `LineOfSight`, all of which can change while it runs. */
export interface LineOfSightSettings extends LineOfSightOptions {
  /** The line up to where the ground gets in the way. Default: `'#51cf66'`. */
  visibleColor?: ColorRepresentation
  /** The line from there on. Default: `'#ff6b6b'`. */
  blockedColor?: ColorRepresentation
  /** Default: 3. */
  widthPixels?: number
}

/** What `LineOfSight` found. */
export interface LineOfSightState {
  /** One per sight, in their order; null while the ground at an end is not loaded. */
  readonly results: ReadonlyArray<LineOfSightResult | null>
}

/** @internal */
export const LINE_OF_SIGHT_DEFAULTS: Required<LineOfSightSettings> = {
  visibleColor: '#51cf66',
  blockedColor: '#ff6b6b',
  widthPixels: 3,
  sampleCount: 256,
  refraction: 0.13,
}

/** A result, and the sight and settings it answers. */
interface Finding {
  key: string
  result: LineOfSightResult
}

/** Ends remembered while sights are dragged about. */
const MAXIMUM_END_HEIGHTS = 1000
/** Seconds between two looks at the terrain while it loads. */
const CHECK_SECONDS = 0.5
const color = new Color()

const linear = (value: ColorRepresentation): [number, number, number] => {
  color.set(value)

  return [color.r, color.g, color.b]
}

/**
 * Lines of sight between places, drawn in the air: one colour as far as the observer sees, another beyond the ground in the
 * way. They are worked out again as terrain loads. A plugin: install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { LineOfSight } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const lineOfSight = new LineOfSight()
 *
 * lineOfSight.setSights([{ observer: { position: [6.63, 46.52], heightAboveGroundMeters: 30 }, target: { position: [6.86, 45.83] } }])
 * earth.addPlugin(lineOfSight)
 * lineOfSight.subscribe(({ results }) => console.log(results[0]?.visible))
 * ```
 */
export class LineOfSight implements StatefulPlugin<LineOfSightState> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly settings: Required<LineOfSightSettings> = { ...LINE_OF_SIGHT_DEFAULTS }
  protected state: LineOfSightState = { results: [] }
  protected readonly listeners = new Set<(state: LineOfSightState) => void>()
  protected readonly lines = new GeographicLines()
  protected sights: readonly Sight[] = []
  /** What was found for each sight. */
  protected findings: Array<Finding | null> = []
  /** The ground last seen under the ends, by position. */
  protected readonly endHeights = new Map<string, number>()
  protected earth: Earth | null = null
  protected stale = true
  protected terrainVersion = -1
  protected lastEdits: unknown = null
  protected elapsedSeconds = 0

  constructor({ name = 'line-of-sight', sights = [], ...settings }: LineOfSightSettings & { name?: string; sights?: Iterable<Sight> } = {}) {
    this.name = name
    this.setSettings(settings)
    this.setSights(sights)
  }

  getState = (): LineOfSightState => this.state

  subscribe = (listener: (state: LineOfSightState) => void): (() => void) => {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    this.stale = true
    context.addObject(this.lines.mesh)
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.lines.dispose()
      this.earth = null
    })
  }

  /** Replaces the lines. */
  setSights(sights: Iterable<Sight>): void {
    this.sights = [...sights]
    if (this.endHeights.size > MAXIMUM_END_HEIGHTS) this.endHeights.clear()

    this.redraw()
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: LineOfSightSettings): void {
    Object.assign(this.settings, Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)))
    this.redraw()
  }

  protected redraw(): void {
    this.stale = true
    this.earth?.requestFrame()
  }

  protected update(frame: PluginFrame): boolean {
    const version = frame.earth.terrain?.visibleTilesVersion ?? -1
    const terrainChanged = version !== this.terrainVersion

    this.elapsedSeconds += frame.deltaSeconds
    if (this.stale || (terrainChanged && this.elapsedSeconds >= CHECK_SECONDS)) {
      this.stale = false
      this.terrainVersion = version
      this.elapsedSeconds = 0
      this.lookAlong(frame.earth)
    }

    this.lines.update(frame)

    return this.sights.length > 0 && version !== this.terrainVersion
  }

  protected lookAlong(earth: Earth): void {
    const heightAt = createTerrainHeightQuery(earth)
    const edits = earth.terrain?.terrainEdits ?? this.lastEdits

    // The ground itself changed: nothing found before holds.
    if (edits !== this.lastEdits) {
      this.lastEdits = edits
      this.findings = []
      this.endHeights.clear()
    }

    this.findings = this.sights.map((sight, index) => this.look(sight, this.findings[index], heightAt))
    const results = this.findings.map(finding => finding?.result ?? null)

    this.state = { results }
    this.lines.clear()
    for (const result of results) if (result !== null) this.drawResult(result, earth.terrain?.exaggeration ?? 1)

    for (const listener of this.listeners) listener(this.state)
  }

  /** Looks along one line. The terrain leaves the screen as the camera turns: what was found with more of it stays. */
  protected look(sight: Sight, held: Finding | null | undefined, heightAt: HeightQuery): Finding | null {
    const { sampleCount, refraction } = this.settings
    const key = JSON.stringify([sight, sampleCount, refraction])
    const last = held?.key === key ? held : null
    const observerMeters = this.endHeight(sight.observer, heightAt)
    const targetMeters = this.endHeight(sight.target, heightAt)

    if (observerMeters === null || targetMeters === null) return last

    const [longitudeDegrees, latitudeDegrees] = sight.observer.position
    const result = computeLineOfSight(
      sight.observer,
      sight.target,
      (longitude, latitude) => {
        const height = heightAt(longitude, latitude)

        if (height !== null) return height

        if (longitude === longitudeDegrees && latitude === latitudeDegrees) return observerMeters

        return longitude === sight.target.position[0] && latitude === sight.target.position[1] ? targetMeters : null
      },
      this.settings,
    )

    return last?.result.complete === true && !result.complete ? last : { key, result }
  }

  /** The ground under an end, or the last seen there. */
  protected endHeight({ position }: SightPoint, heightAt: HeightQuery): number | null {
    const key = `${position[0]},${position[1]}`
    const height = heightAt(position[0], position[1]) ?? this.endHeights.get(key) ?? null

    if (height !== null) this.endHeights.set(key, height)

    return height
  }

  protected drawResult({ samples, obstruction }: LineOfSightResult, exaggeration: number): void {
    const line = this.lines.addLine(samples.length)
    const visible = linear(this.settings.visibleColor)
    const blocked = linear(this.settings.blockedColor)

    line.pen.widthPixels = this.settings.widthPixels
    for (const { longitudeDegrees, latitudeDegrees, distanceMeters, lineHeightMeters } of samples) {
      const vertex = { longitudeDegrees, latitudeDegrees, heightMeters: lineHeightMeters * exaggeration, value: distanceMeters }

      line.pen.color = obstruction !== null && distanceMeters > obstruction.distanceMeters ? blocked : visible
      this.lines.append(line, vertex)
      if (distanceMeters !== obstruction?.distanceMeters) continue

      // The same place again in the other colour, so the change is sharp.
      line.pen.color = blocked
      this.lines.append(line, vertex)
    }
  }
}
