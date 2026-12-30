import type { Earth } from '../core/Earth.js'
import { MapControl } from './Controls.js'
import { resolveLocale, type ControlsLocale } from './locale.js'
import { compassIsReset, compassRotation, compassTransform } from './navigation.js'

/** Past this latitude the compass reads the view on the terrain while turning too. */
const POLAR_LATITUDE_DEGREES = 85

/**
 * What a `NavigationControl` needs: the earth, and optionally the zoom step and whether the compass shows the pitch.
 */
export interface NavigationControlOptions {
  earth: Earth
  /** Tilt the compass needle with the camera, and make the compass reset the pitch too. Default: false. */
  visualizePitch?: boolean
  /** Zoom levels `zoomIn` and `zoomOut` change. Default: 1. */
  zoomStep?: number
  /** Length of the animation of a press. Default: 0.3. */
  durationSeconds?: number
  locale?: Partial<ControlsLocale>
}

/**
 * What to draw for zoom and compass buttons: the heading, a ready-made needle transform and the accessible names.
 */
export interface NavigationControlState {
  /** False until the camera has a view: the buttons do nothing yet. */
  ready: boolean
  headingDegrees: number
  pitchDegrees: number
  /** Turn the compass needle by this, clockwise, so it points north. */
  compassRotateDegrees: number
  /** Tilt the needle back by this (only with `visualizePitch`, otherwise 0). */
  compassTiltDegrees: number
  /** A CSS `transform` for the needle that applies both. */
  compassTransform: string
  /** True when the map already faces north (and looks straight down, with `visualizePitch`): the compass has nothing to reset. */
  north: boolean
  /** Accessible names of the zoom in, zoom out and compass buttons, and of their group. */
  zoomInLabel: string
  zoomOutLabel: string
  compassLabel: string
  groupLabel: string
}

/**
 * Zoom in, zoom out and compass, as MapLibre's `NavigationControl`, without any DOM: the state a compass needs (the
 * heading, a ready-made needle transform, whether it faces north), the accessible names, and the actions. Draw the
 * buttons yourself and call `zoomIn`, `zoomOut` and `resetNorth` from them.
 *
 * Repeated zooms add up while the camera is still easing to the last one.
 *
 * @example
 * ```ts
 * import { NavigationControl, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const zoomInButton: HTMLButtonElement
 * declare const needle: HTMLElement
 *
 * const navigation = new NavigationControl({ earth, visualizePitch: true })
 * zoomInButton.onclick = () => navigation.zoomIn()
 * navigation.subscribe(state => (needle.style.transform = state.compassTransform))
 * ```
 */
export class NavigationControl extends MapControl<NavigationControlState> {
  protected readonly visualizePitch: boolean
  protected readonly zoomStep: number
  protected readonly durationSeconds: number
  protected readonly locale: ControlsLocale
  protected pendingZoom: number | null = null

  constructor({ earth, visualizePitch = false, zoomStep = 1, durationSeconds = 0.3, locale }: NavigationControlOptions) {
    super(earth)
    this.visualizePitch = visualizePitch
    this.zoomStep = zoomStep
    this.durationSeconds = durationSeconds
    this.locale = resolveLocale(locale)
    this.initializeState()
  }

  protected attach(): void {
    // `rotate` and `pitch` fire every frame while the heading or pitch changes, and never otherwise
    this.earth.addEventListener('rotate', this.updateWhileMoving)
    this.earth.addEventListener('pitch', this.updateWhileMoving)
    this.earth.addEventListener('moveend', this.update)
  }

  protected detach(): void {
    this.earth.removeEventListener('rotate', this.updateWhileMoving)
    this.earth.removeEventListener('pitch', this.updateWhileMoving)
    this.earth.removeEventListener('moveend', this.update)
    this.pendingZoom = null
  }

  /** Eases the zoom in by `zoomStep`. */
  zoomIn = (): void => this.zoomBy(this.zoomStep)

  /** Eases the zoom out by `zoomStep`. */
  zoomOut = (): void => this.zoomBy(-this.zoomStep)

  /** Eases the zoom by `levels` (negative zooms out). Calls made during the ease add to its target. */
  zoomBy = (levels: number): void => {
    const earth = this.earth

    if (!earth.camera.ready) return

    const camera = earth.camera
    const base = camera.animating && this.pendingZoom !== null ? this.pendingZoom : camera.getView().zoom
    const target = base + levels

    this.pendingZoom = target
    void camera.zoomTo(target, { durationSeconds: this.durationSeconds }).then(() => {
      if (this.pendingZoom === target) this.pendingZoom = null
    })
    earth.requestFrame()
  }

  /** What pressing the compass does: north, and straight down with `visualizePitch`. */
  resetNorth = (): void => {
    const earth = this.earth

    if (!earth.camera.ready) return

    const options = { durationSeconds: this.durationSeconds }

    void (this.visualizePitch ? earth.camera.resetNorthPitch(options) : earth.camera.resetNorth(options))
    earth.requestFrame()
  }

  /** True while a turn or a tilt is being followed: the view is read on the ellipsoid then, without a ray at the terrain. */
  protected moving = false

  /**
   * Follows a turn or a tilt every frame from the view on the ellipsoid, which differs from the terrain's by a hair in the
   * heading: casting a ray at the terrain cost 0.2 ms a frame in the weather example. `moveend` reads the exact one. @hot
   */
  protected readonly updateWhileMoving = (): void => {
    this.moving = true

    try {
      this.update()
    } finally {
      this.moving = false
    }
  }

  protected computeState(): NavigationControlState {
    const { locale, visualizePitch } = this
    const camera = this.earth.camera
    const ready = camera.ready
    const quick = ready && this.moving ? camera.readEllipsoidView() : null
    // Near a pole the ellipsoid's centre and the terrain's can sit on either side of it, headings half a turn apart.
    const view = ready ? (quick !== null && Math.abs(quick.center[1]) < POLAR_LATITUDE_DEGREES ? quick : camera.getView()) : null
    const headingDegrees = view?.headingDegrees ?? 0
    const pitchDegrees = view?.pitchDegrees ?? -90
    const { rotateDegrees, tiltDegrees } = compassRotation(headingDegrees, pitchDegrees, visualizePitch)

    return {
      ready,
      // Rounded so a heading that drifts in the last digits does not count as a change
      headingDegrees: Math.round(headingDegrees * 10) / 10,
      pitchDegrees: Math.round(pitchDegrees * 10) / 10,
      compassRotateDegrees: Math.round(rotateDegrees * 10) / 10,
      compassTiltDegrees: Math.round(tiltDegrees * 10) / 10,
      compassTransform: compassTransform(headingDegrees, pitchDegrees, visualizePitch),
      north: compassIsReset(headingDegrees, pitchDegrees, visualizePitch),
      zoomInLabel: locale.zoomIn,
      zoomOutLabel: locale.zoomOut,
      compassLabel: visualizePitch ? locale.resetNorthAndPitch : locale.resetNorth,
      groupLabel: locale.navigation,
    }
  }
}
