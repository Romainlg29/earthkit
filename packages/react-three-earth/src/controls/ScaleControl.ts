import type { Earth } from '../core/Earth.js'
import { MapControl } from './Controls.js'
import { resolveLocale, type ControlsLocale } from './locale.js'
import { computeScaleBar, formatScaleBar, type ScaleBar, type ScaleUnit } from './scale.js'

/** How often the bar follows a moving camera: ten times a second reads as live, and its label changes in steps anyway. */
const MOVE_UPDATE_INTERVAL_MILLISECONDS = 100

/**
 * What a `ScaleControl` needs: the earth, and optionally the unit and the longest the bar may be.
 */
export interface ScaleControlOptions {
  earth: Earth
  /** The units of the bar. Default: 'metric'. */
  unit?: ScaleUnit
  /** The longest the bar may be, in CSS pixels. Default: 100. */
  maximumWidthPixels?: number
  locale?: Partial<ControlsLocale>
}

/**
 * What to draw for a scale bar: its width in pixels, its label and whether to show it.
 */
export interface ScaleControlState extends ScaleBar {
  /** False before the camera has a view or where no scale can be drawn: hide the bar. */
  visible: boolean
  /** The text of the bar, "5 km". */
  label: string
  /** The accessible name of the bar, "Map scale: 5 km" (give it `role="img"`). */
  accessibleLabel: string
}

/**
 * A scale bar at the centre of the screen, as MapLibre's `ScaleControl`, without any DOM: its width in pixels (rounded)
 * and its label, a round number (1, 2, 3 or 5 times a power of ten) of metres, kilometres, feet, miles or nautical
 * miles. It follows the zoom and the latitude.
 *
 * @example
 * ```ts
 * import { ScaleControl, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const bar: HTMLElement
 *
 * const scale = new ScaleControl({ earth, unit: 'imperial' })
 * scale.subscribe(state => {
 *   bar.hidden = !state.visible
 *   bar.style.width = `${state.widthPixels}px`
 *   bar.textContent = state.label
 * })
 * ```
 */
export class ScaleControl extends MapControl<ScaleControlState> {
  protected unit: ScaleUnit
  protected maximumWidthPixels: number
  protected readonly locale: ControlsLocale

  constructor({ earth, unit = 'metric', maximumWidthPixels = 100, locale }: ScaleControlOptions) {
    super(earth)
    this.unit = unit
    this.maximumWidthPixels = maximumWidthPixels
    this.locale = resolveLocale(locale)
    this.initializeState()
  }

  /** Changes the unit. */
  setUnit(unit: ScaleUnit): void {
    this.unit = unit
    this.update()
  }

  /** Changes the longest the bar may be. */
  setMaximumWidthPixels(maximumWidthPixels: number): void {
    this.maximumWidthPixels = maximumWidthPixels
    this.update()
  }

  /** When the bar was last read during a move, in `performance.now()` milliseconds. */
  protected lastMoveUpdateMilliseconds = Number.NEGATIVE_INFINITY

  protected attach(): void {
    this.earth.addEventListener('move', this.updateWhileMoving)
    this.earth.addEventListener('zoom', this.updateWhileMoving)
    this.earth.addEventListener('moveend', this.update)
    this.earth.addEventListener('zoomend', this.update)
  }

  protected detach(): void {
    this.earth.removeEventListener('move', this.updateWhileMoving)
    this.earth.removeEventListener('zoom', this.updateWhileMoving)
    this.earth.removeEventListener('moveend', this.update)
    this.earth.removeEventListener('zoomend', this.update)
  }

  /**
   * Reads the bar at most every `MOVE_UPDATE_INTERVAL_MILLISECONDS` while the camera moves: each read casts a ray at the terrain
   * (0.4 to 1.6 ms a frame on an M4 when it tested every triangle), and `moveend` reads the final one. @hot
   */
  protected readonly updateWhileMoving = (): void => {
    const now = performance.now()

    if (now - this.lastMoveUpdateMilliseconds < MOVE_UPDATE_INTERVAL_MILLISECONDS) return

    this.lastMoveUpdateMilliseconds = now
    this.update()
  }

  protected computeState(): ScaleControlState {
    const camera = this.earth.camera
    const bar = camera.ready
      ? computeScaleBar(camera.getGroundResolutionMetersPerPixel(), this.maximumWidthPixels, this.unit)
      : computeScaleBar(0, 0, this.unit)
    const visible = bar.widthPixels > 0
    const label = visible ? formatScaleBar(bar, this.locale) : ''

    return { ...bar, widthPixels: Math.round(bar.widthPixels), visible, label, accessibleLabel: `${this.locale.scale}: ${label}` }
  }
}
