import type { GeographicLineVertex } from '@earthkit/globe'
import { EARTH_MEAN_RADIUS_METERS } from '@earthkit/globe/geodesy'
import { Color, type ColorRepresentation } from 'three'

import { defined } from './defined.js'
import { createGreatCircle, readGreatCircle } from './greatCircle.js'
import { readGround } from './GroundWatch.js'
import { LineLayer, type LayerPosition } from './LineLayer.js'

/** One line things flow along, from its first position to its last. */
export interface FlowLine {
  coordinates: readonly LayerPosition[]
  /** Default: the settings' `color`. */
  color?: ColorRepresentation
  /** Default: the settings' `widthPixels`. Widen lines that carry more. */
  widthPixels?: number
}

/** The settings of `FlowLines`, all of which can change while it runs. */
export interface FlowLinesSettings {
  /** Default: `'#4dabf7'`. */
  color?: ColorRepresentation
  /** Default: 3. */
  widthPixels?: number
  /** Default: 1. */
  opacity?: number
  /** Metres between two pulses. Default: 1000. */
  spacingMeters?: number
  /** How fast the pulses go; negative runs them backwards. Default: 300. */
  speedMetersPerSecond?: number
  /** The share of the spacing a pulse covers. Default: 0.5. */
  pulseLength?: number
  /** How much of the line shows between pulses, 0 to 1. Default: 0.25. */
  baseOpacity?: number
  /** What heights are above: `'ground'`, the terrain as it is loaded, or `'ellipsoid'`. Default: `'ground'`. */
  heightReference?: 'ellipsoid' | 'ground'
  /** Added to every height: keeps lines on the ground clear of it. Default: 5. */
  heightOffsetMeters?: number
  /** Long pieces are cut at this length, to follow the globe and the ground. Default: 5000. */
  maximumSegmentMeters?: number
}

/** The most pieces one side of a line is cut into. */
const MAXIMUM_PIECES = 512
const point = { longitudeDegrees: 0, latitudeDegrees: 0 }
const color = new Color()

/** @internal */
export const FLOW_LINES_DEFAULTS: Required<FlowLinesSettings> = {
  color: '#4dabf7',
  widthPixels: 3,
  opacity: 1,
  spacingMeters: 1000,
  speedMetersPerSecond: 300,
  pulseLength: 0.5,
  baseOpacity: 0.25,
  heightReference: 'ground',
  heightOffsetMeters: 5,
  maximumSegmentMeters: 5000,
}

/**
 * Lines with pulses running along them: traffic on roads, water in rivers, current in cables, goods on a route. A plugin:
 * install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { FlowLines } from '@earthkit/data-layers'
 *
 * declare const earth: Earth
 *
 * const pipelines = new FlowLines({ name: 'pipelines', spacingMeters: 400, speedMetersPerSecond: 120, color: '#ffa94d' })
 *
 * pipelines.setLines([{ coordinates: [[5.72, 45.18], [5.86, 45.25], [6.02, 45.31]], widthPixels: 5 }])
 * earth.addPlugin(pipelines)
 * ```
 */
export class FlowLines extends LineLayer<FlowLine> {
  readonly settings: Required<FlowLinesSettings>
  /** The ground last seen under each line's vertices: it is not known off the screen. */
  protected groundOfLines = new WeakMap<FlowLine, number[]>()

  constructor({ name = 'flow-lines', lines = [], ...settings }: FlowLinesSettings & { name?: string; lines?: Iterable<FlowLine> } = {}) {
    super(name, {})
    this.settings = { ...FLOW_LINES_DEFAULTS }
    this.setSettings(settings)
    this.setLines(lines)
  }

  /** The lines drawn. `pick` returns an index into them. */
  get flowLines(): readonly FlowLine[] {
    return this.items
  }

  /** Replaces the lines. */
  setLines(lines: Iterable<FlowLine>): void {
    this.setItems(lines)
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: FlowLinesSettings): void {
    const { spacingMeters = 1, maximumSegmentMeters = 1 } = settings

    if (!(spacingMeters > 0)) throw new Error(`FlowLines: spacingMeters must be more than 0, got ${spacingMeters}.`)

    if (!(maximumSegmentMeters > 0)) throw new Error(`FlowLines: maximumSegmentMeters must be more than 0, got ${maximumSegmentMeters}.`)

    Object.assign(this.settings, defined(settings))
    const { opacity, spacingMeters: period, speedMetersPerSecond, pulseLength, baseOpacity } = this.settings

    if (settings.maximumSegmentMeters !== undefined) this.groundOfLines = new WeakMap()

    this.lines.setOptions({ opacity, pulses: { period, length: pulseLength, perSecond: speedMetersPerSecond / period, baseOpacity } })
    this.redraw()
  }

  protected get followsGround(): boolean {
    return this.settings.heightReference === 'ground'
  }

  protected vertices(line: FlowLine): GeographicLineVertex[] {
    const { coordinates } = line
    const vertices: GeographicLineVertex[] = []
    const ground = this.groundOfLines.get(line) ?? []

    if (this.followsGround) this.groundOfLines.set(line, ground)

    let distanceMeters = 0

    for (let index = 0; index + 1 < coordinates.length; index++) {
      const from = coordinates[index]!
      const to = coordinates[index + 1]!
      const circle = createGreatCircle(from, to)
      const lengthMeters = circle.angle * EARTH_MEAN_RADIUS_METERS
      const pieces = Math.min(Math.max(Math.ceil(lengthMeters / this.settings.maximumSegmentMeters), 1), MAXIMUM_PIECES)

      for (let piece = index === 0 ? 0 : 1; piece <= pieces; piece++) {
        const share = piece / pieces

        readGreatCircle(circle, share, point)
        const heightMeters = (from[2] ?? 0) * (1 - share) + (to[2] ?? 0) * share

        vertices.push({ ...point, heightMeters: heightMeters + this.offsetAt(ground, vertices.length), value: distanceMeters + lengthMeters * share })
      }

      distanceMeters += lengthMeters
    }

    return vertices
  }

  /** What is added to the height of the vertex at `point`: with the ground, the last seen there. */
  protected offsetAt(ground: number[], vertex: number): number {
    if (!this.followsGround) return this.settings.heightOffsetMeters

    ground[vertex] = readGround(this.earth, point.longitudeDegrees, point.latitudeDegrees) ?? ground[vertex] ?? 0

    return ground[vertex] + this.settings.heightOffsetMeters
  }

  protected drawItem(item: FlowLine, index: number, vertices: readonly GeographicLineVertex[]): void {
    const line = this.lines.addLine(vertices.length - 1)

    color.set(item.color ?? this.settings.color)
    line.pen.color = [color.r, color.g, color.b]
    line.pen.widthPixels = item.widthPixels ?? this.settings.widthPixels
    line.pen.pulseOffset = (index * 0.618_034) % 1
    for (const vertex of vertices) this.lines.append(line, vertex)
  }
}
