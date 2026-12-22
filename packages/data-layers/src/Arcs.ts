import type { GeographicLineVertex } from '@earthkit/globe'
import { EARTH_MEAN_RADIUS_METERS } from '@earthkit/globe/geodesy'
import { Color, type ColorRepresentation } from 'three'

import { defined } from './defined.js'
import { createGreatCircle, readGreatCircle } from './greatCircle.js'
import { LineLayer, type LayerPosition } from './LineLayer.js'

/** One arc. */
export interface Arc {
  from: LayerPosition
  to: LayerPosition
  /** Colour at the start. Default: the settings' `color`. */
  color?: ColorRepresentation
  /** Colour at the end, blended to along the way. Default: `color`. */
  toColor?: ColorRepresentation
  /** Default: the settings' `widthPixels`. */
  widthPixels?: number
  /** How high it rises above the straight way between its ends. Default: the distance times the settings' `heightRatio`. */
  apexHeightMeters?: number
}

/** Pulses running from the start of each line to its end. */
export interface ArcFlow {
  /** Pulses on an arc at once. Default: 1. */
  count?: number
  /** The share of the way between two pulses that a pulse covers. Default: 0.4. */
  length?: number
  /** Pulses that arrive each second. Default: 0.4. */
  perSecond?: number
  /** How much of the arc shows between pulses, 0 to 1. Default: 0.35. */
  baseOpacity?: number
}

/** The settings of `Arcs`, all of which can change while it runs. */
export interface ArcsSettings {
  /** Default: `'#4dabf7'`. */
  color?: ColorRepresentation
  /** Default: 2. */
  widthPixels?: number
  /** Default: 1. */
  opacity?: number
  /** How high arcs rise, as a share of the distance they cover. Default: 0.15. */
  heightRatio?: number
  /** Pulses from start to end. Null: still arcs. Default: null. */
  flow?: ArcFlow | null
  /** Straight pieces per arc. Default: 64. */
  segments?: number
}

const fromColor = new Color()
const toColor = new Color()
const point = { longitudeDegrees: 0, latitudeDegrees: 0 }

/** @internal */
export const ARCS_DEFAULTS: Required<ArcsSettings> = { color: '#4dabf7', widthPixels: 2, opacity: 1, heightRatio: 0.15, flow: null, segments: 64 }

/**
 * Arcs over the Earth between pairs of places: flights, trade, migration, network traffic. Each follows the great circle
 * and rises with its length; pulses can run along it from start to end. Thousands draw in one call. A plugin: install it
 * with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Arcs } from '@earthkit/data-layers'
 *
 * declare const earth: Earth
 *
 * const arcs = new Arcs({ flow: { count: 2 } })
 *
 * arcs.setArcs([
 *   { from: [2.35, 48.86], to: [-74.01, 40.71], color: '#ffd43b', toColor: '#ff6b6b' },
 *   { from: [2.35, 48.86], to: [139.69, 35.69], widthPixels: 4 },
 * ])
 * earth.addPlugin(arcs)
 * ```
 */
export class Arcs extends LineLayer<Arc> {
  readonly settings: Required<ArcsSettings>

  constructor({ name = 'arcs', arcs = [], ...settings }: ArcsSettings & { name?: string; arcs?: Iterable<Arc> } = {}) {
    super(name, {})
    this.settings = { ...ARCS_DEFAULTS }
    this.setSettings(settings)
    this.setArcs(arcs)
  }

  /** The arcs drawn. `pick` returns an index into them. */
  get arcs(): readonly Arc[] {
    return this.items
  }

  /** Replaces the arcs. */
  setArcs(arcs: Iterable<Arc>): void {
    this.setItems(arcs)
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: ArcsSettings): void {
    const { segments = this.settings.segments } = settings

    if (!Number.isInteger(segments) || segments < 1) throw new Error(`Arcs: segments must be a whole number of 1 or more, got ${segments}.`)

    Object.assign(this.settings, defined(settings))
    const { opacity, flow } = this.settings

    this.lines.setOptions({
      opacity,
      pulses:
        flow === null
          ? null
          : {
              period: 1 / Math.max(flow.count ?? 1, 1e-3),
              length: flow.length ?? 0.4,
              perSecond: flow.perSecond ?? 0.4,
              baseOpacity: flow.baseOpacity ?? 0.35,
            },
    })
    this.redraw()
  }

  protected get followsGround(): boolean {
    return false
  }

  protected vertices(arc: Arc): GeographicLineVertex[] {
    const { segments, heightRatio } = this.settings
    const { from, to } = arc
    const circle = createGreatCircle(from, to)
    const apexHeightMeters = arc.apexHeightMeters ?? circle.angle * EARTH_MEAN_RADIUS_METERS * heightRatio
    const vertices: GeographicLineVertex[] = []

    for (let index = 0; index <= segments; index++) {
      const share = index / segments
      const heightMeters = (from[2] ?? 0) * (1 - share) + (to[2] ?? 0) * share + apexHeightMeters * 4 * share * (1 - share)

      vertices.push({ ...readGreatCircle(circle, share, point), heightMeters, value: share })
    }

    return vertices
  }

  protected drawItem(arc: Arc, index: number, vertices: readonly GeographicLineVertex[]): void {
    const line = this.lines.addLine(vertices.length - 1)

    fromColor.set(arc.color ?? this.settings.color)
    toColor.set(arc.toColor ?? arc.color ?? this.settings.color)
    line.pen.widthPixels = arc.widthPixels ?? this.settings.widthPixels
    // The golden ratio spreads the arcs' pulses evenly, however many there are.
    line.pen.pulseOffset = (index * 0.618_034) % 1
    for (const vertex of vertices) {
      const share = vertex.value

      line.pen.color = [
        fromColor.r + (toColor.r - fromColor.r) * share,
        fromColor.g + (toColor.g - fromColor.g) * share,
        fromColor.b + (toColor.b - fromColor.b) * share,
      ]
      this.lines.append(line, vertex)
    }
  }
}
