import { Vector3, type Camera } from 'three'

import type { GeographicBounds } from '../camera.js'
import { DEFAULT_FIT_MAXIMUM_ZOOM, fitBoundsOnMap, toViewPadding, type FitBoundsOptions, type ViewPadding } from '../cameraAnimation.js'
import type { EarthCamera, MapViewChange } from '../EarthCamera.js'
import type { GeographicTuple } from '../geographicTuple.js'
import { isOccludedByEllipsoid } from '../horizon.js'
import { wrapLongitudeDegrees } from '../projection.js'
import type { CameraRays } from './CameraRays.js'

/** Steps that refine a fit on screen. */
const FIT_REFINEMENT_STEPS = 6
/** Zoom levels a fit zooms out at most to bring a box over the horizon into view. */
const FIT_ZOOM_OUT_STEPS = 8
/** Points along each edge of a box when fitting it. */
const FIT_SAMPLES_PER_EDGE = 16

const cameraPosition = new Vector3()
const scenePoint = new Vector3()
const screenPoint = { xPixels: 0, yPixels: 0 }

/** The view a fit settles on. */
interface FitChange {
  center: GeographicTuple
  zoom: number
  headingDegrees: number
  pitchDegrees: number
}

/** A box's extent on screen, in CSS pixels. */
interface ScreenExtent {
  minimumX: number
  maximumX: number
  minimumY: number
  maximumY: number
}

/** The parts of an `EarthCamera` its fits read and move. */
export interface CameraFitterOptions {
  camera: EarthCamera
  rays: CameraRays
  requireCamera: () => Camera
  requireViewport: () => { width: number; height: number }
  /** The camera's `placeView`, so a subclass override places every view a fit measures. */
  placeView: (change: MapViewChange) => void
  paddingOffset: () => { rightPixels: number; downPixels: number }
}

/** The point on one of a box's four edges at `amount` along it: south, north, west, then east. */
const edgePosition = (side: number, bounds: GeographicBounds, eastDegrees: number, amount: number): GeographicTuple => {
  const { westDegrees, southDegrees, northDegrees } = bounds

  if (side < 2) return [westDegrees + (eastDegrees - westDegrees) * amount, side === 0 ? southDegrees : northDegrees]

  return [side === 2 ? westDegrees : eastDegrees, southDegrees + (northDegrees - southDegrees) * amount]
}

/**
 * Fits a longitude-latitude box on an `EarthCamera`'s screen: the map's fit, refined through a copy of the camera.
 *
 * @internal
 */
export class CameraFitter {
  /** A copy of the camera that fits are measured with. */
  protected fitCamera: Camera | null = null

  constructor(protected readonly options: CameraFitterOptions) {}

  /** `EarthCamera.cameraForBounds` for a box, once the camera is ready. */
  fit(bounds: GeographicBounds, options: FitBoundsOptions): MapViewChange | null {
    const { camera } = this.options
    const view = camera.getView()
    const extra = toViewPadding(options.paddingPixels)
    const padding = {
      topPixels: camera.padding.topPixels + extra.topPixels,
      rightPixels: camera.padding.rightPixels + extra.rightPixels,
      bottomPixels: camera.padding.bottomPixels + extra.bottomPixels,
      leftPixels: camera.padding.leftPixels + extra.leftPixels,
    }
    const headingDegrees = options.headingDegrees ?? view.headingDegrees
    const fit = fitBoundsOnMap(bounds, {
      widthPixels: camera.viewportWidthPixels,
      heightPixels: camera.viewportHeightPixels,
      padding,
      viewPadding: camera.padding,
      headingDegrees,
      maximumZoom: options.maximumZoom,
    })

    if (fit === null) {
      console.warn('EarthCamera.cameraForBounds: the padding leaves no room on the screen. Use smaller paddingPixels or earth.camera.padding.')

      return null
    }

    // The map's fit is exact on the flat map seen from above; refine it on screen for the globe's curvature
    // and for tilted views.
    const change = { ...fit, headingDegrees, pitchDegrees: options.pitchDegrees ?? view.pitchDegrees }

    return this.refine(bounds, change, padding, options.maximumZoom ?? DEFAULT_FIT_MAXIMUM_ZOOM)
  }

  /**
   * Moves a fit's centre and zoom until the box, projected through a copy of the camera, fills the padded
   * area: a few steps of measuring the box on screen and correcting. Keeps the last good step when the box
   * reaches past the horizon or behind the camera.
   */
  protected refine(bounds: GeographicBounds, change: FitChange, padding: ViewPadding, maximumZoom: number): MapViewChange {
    const earthCamera = this.options.camera
    const camera = this.options.requireCamera()
    // Camera.clone ignores its recursive flag, so build the scratch empty and copy without children.
    const scratch = (this.fitCamera ??= new (camera.constructor as new () => Camera)())

    scratch.copy(camera as never, false)
    earthCamera.camera = scratch
    try {
      return this.refineOnScratch(bounds, change, padding, maximumZoom)
    } finally {
      earthCamera.camera = camera
    }
  }

  protected refineOnScratch(bounds: GeographicBounds, change: FitChange, padding: ViewPadding, maximumZoom: number): MapViewChange {
    const { width, height } = this.options.requireViewport()
    const availableWidth = width - padding.leftPixels - padding.rightPixels
    const availableHeight = height - padding.topPixels - padding.bottomPixels
    const targetX = padding.leftPixels + availableWidth / 2
    const targetY = padding.topPixels + availableHeight / 2
    const { rightPixels, downPixels } = this.options.paddingOffset()
    // Only a measured step counts; without one, the map's fit stands.
    let best = change
    const longitudeSpan = (bounds.eastDegrees < bounds.westDegrees ? bounds.eastDegrees + 360 : bounds.eastDegrees) - bounds.westDegrees
    const canShowWhole = this.options.camera.onFlatMap || (longitudeSpan < 180 && bounds.northDegrees - bounds.southDegrees < 180)
    // At most a few steps per fit, never per frame
    // oxlint-disable oxc/no-accumulating-spread
    let current = change
    let measured = false

    for (let step = 0; step < FIT_REFINEMENT_STEPS + FIT_ZOOM_OUT_STEPS; step++) {
      this.options.placeView({ ...current, center: [current.center[0], current.center[1], 0] })
      const extent = this.measureBoundsOnScreen(bounds)

      if (extent === null) {
        // Part of the box is past the horizon or behind the camera: before any good step, zoom out until all of it
        // shows. After one, keep it. A box wider than a hemisphere never shows whole on the globe: the map's fit stays.
        if (measured || step >= FIT_ZOOM_OUT_STEPS || !canShowWhole) break

        current = { ...current, zoom: current.zoom - 1 }
        continue
      }

      measured = true
      best = current
      const scale = Math.max((extent.maximumX - extent.minimumX) / availableWidth, (extent.maximumY - extent.minimumY) / availableHeight)
      const offsetX = (extent.minimumX + extent.maximumX) / 2 - targetX
      const offsetY = (extent.minimumY + extent.maximumY) / 2 - targetY
      const zoom = Math.min(maximumZoom, current.zoom - Math.log2(scale))

      if (Math.abs(zoom - current.zoom) < 1e-5 && Math.hypot(offsetX, offsetY) < 0.01) break

      // The point now at the camera's centre plus the box's offset becomes the centre.
      const center = this.options.rays.unprojectOnSurface(width / 2 + rightPixels + offsetX, height / 2 + downPixels + offsetY)

      if (center === null) break

      current = { ...current, center: [wrapLongitudeDegrees(center[0]), center[1]], zoom }
    }
    // oxlint-enable oxc/no-accumulating-spread

    return best
  }

  /** Screen extent of a box's edges for the current camera, or null when part of it is hidden or behind. */
  protected measureBoundsOnScreen(bounds: GeographicBounds): ScreenExtent | null {
    const { camera, rays } = this.options
    const east = bounds.eastDegrees < bounds.westDegrees ? bounds.eastDegrees + 360 : bounds.eastDegrees
    const extent: ScreenExtent = { minimumX: Infinity, maximumX: -Infinity, minimumY: Infinity, maximumY: -Infinity }
    const onGlobe = !camera.onFlatMap

    cameraPosition.setFromMatrixPosition(this.options.requireCamera().matrixWorld)
    for (let index = 0; index <= FIT_SAMPLES_PER_EDGE; index++) {
      const amount = index / FIT_SAMPLES_PER_EDGE

      for (let side = 0; side < 4; side++) {
        const point = camera.toScenePosition(edgePosition(side, bounds, east, amount), scenePoint)

        if (!rays.toScreen(point, screenPoint).inFront || (onGlobe && isOccludedByEllipsoid(cameraPosition, point))) return null

        extent.minimumX = Math.min(extent.minimumX, screenPoint.xPixels)
        extent.maximumX = Math.max(extent.maximumX, screenPoint.xPixels)
        extent.minimumY = Math.min(extent.minimumY, screenPoint.yPixels)
        extent.maximumY = Math.max(extent.maximumY, screenPoint.yPixels)
      }
    }

    return extent
  }
}
