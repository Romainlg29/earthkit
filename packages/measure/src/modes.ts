import { LineStringMode, PolygonMode, type DrawModeContext, type LongitudeLatitude, type PlacementModeOptions } from '@earthkit/draw'

/**
 * A mode that draws a measurement: it shows what is being drawn, through the pointer, as it moves.
 *
 * @example
 * ```ts
 * import { DrawMode } from '@earthkit/draw'
 * import { isMeasureDrawMode } from '@earthkit/measure'
 * const draws = (mode: DrawMode): string => (isMeasureDrawMode(mode) ? `${mode.livePositions().length} live positions` : 'not a measure mode')
 * ```
 */
export interface MeasureDrawMode {
  /** The vertices placed so far, then the pointer's position when it is over the map. Empty when nothing is being drawn. */
  livePositions(): LongitudeLatitude[]
  /** Called whenever the vertices or the pointer's position change. Set by `Measure`. */
  onLiveChange: (() => void) | null
}

/**
 * True for the measure package's drawing modes (and subclasses).
 *
 * @example
 * ```ts
 * import { DistanceMode, isMeasureDrawMode } from '@earthkit/measure'
 * const mode: unknown = new DistanceMode()
 * if (isMeasureDrawMode(mode)) mode.onLiveChange = () => console.log(mode.livePositions())
 * ```
 */
export const isMeasureDrawMode = (mode: unknown): mode is MeasureDrawMode => {
  return typeof mode === 'object' && mode !== null && typeof (mode as Partial<MeasureDrawMode>).livePositions === 'function' && 'onLiveChange' in mode
}

/** The context with `changed` also telling the mode's listener; everything else read through, lazily. */
const relayChanges = (context: DrawModeContext, mode: MeasureDrawMode): DrawModeContext => {
  const relayed = Object.create(context) as DrawModeContext & { changed: () => void }

  Object.defineProperty(relayed, 'changed', {
    value: () => {
      context.changed()
      mode.onLiveChange?.()
    },
  })

  return relayed
}

/** The placed vertices and, while the pointer hovers, the one it would place. */
const withHover = (vertices: readonly LongitudeLatitude[], hover: LongitudeLatitude | null): LongitudeLatitude[] =>
  vertices.length === 0 ? [] : hover === null ? [...vertices] : [...vertices, hover]

/**
 * Measures a path: a tap per vertex, a tap on the last vertex (or Enter, a double click, `finish()`) completes it as a
 * line string. Its length shows live, through the pointer, while drawing.
 *
 * @example
 * ```ts
 * import { Measure, DistanceMode, AreaMode } from '@earthkit/measure'
 * import { StaticMode } from '@earthkit/draw'
 * const measure = new Measure({ modes: [new StaticMode(), new DistanceMode(), new AreaMode()] })
 * measure.setMode('distance')
 * ```
 */
export class DistanceMode extends LineStringMode implements MeasureDrawMode {
  override readonly name: string = 'distance'
  onLiveChange: (() => void) | null = null

  constructor(options: Omit<PlacementModeOptions, 'heightMeters'> = {}) {
    super(options)
  }

  override enter(context: DrawModeContext): void {
    super.enter(relayChanges(context, this))
  }

  livePositions(): LongitudeLatitude[] {
    return withHover(this.vertices, this.hoverPosition)
  }
}

/**
 * Measures an area: a tap per vertex, a tap on the first or last vertex (or Enter, a double click, `finish()`) closes
 * it as a polygon. Its area and perimeter show live, through the pointer, while drawing.
 *
 * @example
 * ```ts
 * import { Measure, AreaMode } from '@earthkit/measure'
 * import { StaticMode } from '@earthkit/draw'
 * const measure = new Measure({ modes: [new StaticMode(), new AreaMode()] })
 * measure.setMode('area')
 * ```
 */
export class AreaMode extends PolygonMode implements MeasureDrawMode {
  override readonly name: string = 'area'
  onLiveChange: (() => void) | null = null

  constructor(options: Omit<PlacementModeOptions, 'heightMeters'> = {}) {
    super(options)
  }

  override enter(context: DrawModeContext): void {
    super.enter(relayChanges(context, this))
  }

  livePositions(): LongitudeLatitude[] {
    return withHover(this.vertices, this.hoverPosition)
  }
}
