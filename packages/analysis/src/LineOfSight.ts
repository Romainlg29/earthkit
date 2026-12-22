import { GeographicLines, type Earth } from '@earthkit/globe'
import { PLUGIN_API_VERSION, type PluginContext, type PluginFrame, type StatefulPlugin } from '@earthkit/globe/plugin'
import { Color, type ColorRepresentation } from 'three'

import { computeLineOfSight, type LineOfSightOptions, type LineOfSightResult, type SightPoint } from './computeLineOfSight.js'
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
  protected earth: Earth | null = null
  protected stale = true
  protected terrainVersion = -1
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
    // The terrain leaves the screen as the camera turns: what was found stays.
    const results = this.sights.map(({ observer, target }, index) => {
      const known = heightAt(observer.position[0], observer.position[1]) !== null && heightAt(target.position[0], target.position[1]) !== null

      return known ? computeLineOfSight(observer, target, heightAt, this.settings) : (this.previousResult(index) ?? null)
    })

    this.state = { results }
    this.lines.clear()
    for (const result of results) if (result !== null) this.drawResult(result, earth.terrain?.exaggeration ?? 1)

    for (const listener of this.listeners) listener(this.state)
  }

  /** The last result of a sight that has not moved since. */
  protected previousResult(index: number): LineOfSightResult | null | undefined {
    const result = this.state.results[index]
    const sight = this.sights[index]!
    const start = result?.samples[0]
    const end = result?.samples.at(-1)
    const near = (first: number, second: number): boolean => Math.abs(first - second) < 1e-9
    const same =
      start !== undefined &&
      end !== undefined &&
      near(start.longitudeDegrees, sight.observer.position[0]) &&
      near(start.latitudeDegrees, sight.observer.position[1]) &&
      near(end.longitudeDegrees, sight.target.position[0]) &&
      near(end.latitudeDegrees, sight.target.position[1])

    return same ? result : null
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
