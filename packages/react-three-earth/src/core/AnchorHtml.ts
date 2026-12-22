import { Vector3 } from 'three'

import {
  anchorRotation,
  anchorTransformOrigin,
  anchoredTransform,
  type AnchorAlignment,
  type AnchoredPlacement,
  type AnchorRotationOptions,
  type ScreenAnchor,
  type ScreenOffset,
} from './anchorLayout.js'
import type { Earth } from './Earth.js'
import type { ElevatedTuple, GroundedTuple } from './geographicTuple.js'
import {
  acquireScreenLayer,
  isBehindHorizon,
  isBehindTerrain,
  localHeadingAndPitch,
  releaseScreenLayer,
  sceneToScreen,
  ScreenOverlay,
  staleTerrainCheck,
  startTerrainCheck,
  TERRAIN_CHECK_INTERVAL_MILLISECONDS,
  type ScreenOverlayFrame,
  type ScreenOverlayItem,
  type ScreenVisibility,
} from './ScreenOverlay.js'

/**
 * What an `AnchorHtml` pins: the element, the place, and how the element sits and turns on the map.
 */
export interface AnchorHtmlOptions {
  /** The element to place. It is moved to the earth's overlay layer, given an absolute position and a transform, and nothing else: no class, no style of your own. */
  element: HTMLElement
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`; the height may be `'terrain'`. Default height: 'terrain'. */
  position: GroundedTuple
  /** The point of the element on the position. Default: 'center'. */
  anchor?: ScreenAnchor
  /** Shift on the screen after anchoring, in CSS pixels. Default: none. */
  offsetPixels?: ScreenOffset
  /** Clockwise turn, in degrees. Default: 0. */
  rotationDegrees?: number
  /** `'map'` turns the element with the map's heading. Default: 'viewport'. */
  rotationAlignment?: AnchorAlignment
  /** `'map'` lays the element on the ground as the camera tilts. Default: 'viewport'. */
  pitchAlignment?: AnchorAlignment
  /** Opacity while terrain hides the element; 0 hides it. Behind the globe's horizon it is always hidden. Default: 0.2. */
  occludedOpacity?: number
}

const scenePoint = new Vector3()
const alignment: AnchorRotationOptions = { rotationDegrees: 0, rotationAlignment: 'viewport', pitchAlignment: 'viewport' }
const placement: AnchoredPlacement = { anchor: 'center', offset: { xPixels: 0, yPixels: 0 }, rotationDegrees: 0, tiltDegrees: 0 }

/**
 * An HTML element pinned to a place on the earth, with no look of its own: the app brings the element, its
 * content and its styles. It follows the map in the frame that draws it, hides behind the globe's horizon (inline
 * `visibility: hidden`), fades behind terrain (`occludedOpacity`), can sit on the terrain, and turns and tilts with
 * the map. `element.dataset.visibility` is `'visible'`, `'occluded'` or `'hidden'` for your own styles.
 *
 * Elements are DOM, fine for tens to a few hundred places; draw thousands as map symbols instead.
 * @example
 * ```ts
 * import { AnchorHtml, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const canvas: HTMLCanvasElement
 *
 * const label = document.createElement('div')
 * label.textContent = 'Mount Fuji'
 * const anchor = new AnchorHtml({ element: label, position: [138.73, 35.36], anchor: 'bottom' })
 * anchor.addTo(earth, canvas.parentElement!)
 * ```
 */
export class AnchorHtml implements ScreenOverlayItem {
  /** The element placed. */
  readonly element: HTMLElement
  /** Whether the element shows, as of the last frame. */
  visibility: ScreenVisibility = 'hidden'
  /** Where the anchor sits on the screen, in CSS pixels from the container's top-left corner, as of the last frame. */
  readonly screenPosition = { xPixels: 0, yPixels: 0 }
  /** Milliseconds between two reads of the terrain under the element, and between two terrain occlusion tests. */
  terrainCheckIntervalMilliseconds = TERRAIN_CHECK_INTERVAL_MILLISECONDS

  protected earth: Earth | null = null
  protected container: HTMLElement | null = null
  protected longitudeDegrees: number
  protected latitudeDegrees: number
  protected heightOption: number | 'terrain'
  /** The terrain's height under the element, last read; null before the first read. */
  protected terrainHeightMeters: number | null = null
  protected anchor: ScreenAnchor
  protected offset: ScreenOffset
  protected rotationDegrees: number
  protected rotationAlignment: AnchorAlignment
  protected pitchAlignment: AnchorAlignment
  protected occludedOpacity: number
  protected occludedByTerrain = false
  protected terrainHeightCheck = staleTerrainCheck()
  protected occlusionCheck = staleTerrainCheck()
  protected lastTransform = ''
  protected lastOpacity = ''
  protected readonly resolvedPosition: ElevatedTuple = [0, 0, 0]

  constructor(options: AnchorHtmlOptions) {
    const [longitudeDegrees, latitudeDegrees, heightMeters = 'terrain'] = options.position

    this.longitudeDegrees = longitudeDegrees
    this.latitudeDegrees = latitudeDegrees
    this.heightOption = heightMeters
    this.anchor = options.anchor ?? 'center'
    this.offset = options.offsetPixels ?? { xPixels: 0, yPixels: 0 }
    this.rotationDegrees = options.rotationDegrees ?? 0
    this.rotationAlignment = options.rotationAlignment ?? 'viewport'
    this.pitchAlignment = options.pitchAlignment ?? 'viewport'
    this.occludedOpacity = options.occludedOpacity ?? 0.2
    this.element = options.element
    this.element.setAttribute('data-earthkit-anchor', '')
    this.element.dataset.visibility = 'hidden'
    Object.assign(this.element.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      pointerEvents: 'auto',
      willChange: 'transform',
      transformOrigin: anchorTransformOrigin(this.anchor),
      visibility: 'hidden',
    })
  }

  /**
   * Shows the element over an earth's canvas. `container` is the element the canvas fills (its parent in a
   * React Three Fiber `<Canvas>`): positions are measured from its top-left corner. Moving it to another
   * earth or container takes it off the first.
   */
  addTo(earth: Earth, container: HTMLElement): this {
    if (this.earth !== null) this.remove()

    this.earth = earth
    this.container = container
    acquireScreenLayer(container).append(this.element)
    ScreenOverlay.of(earth).add(this)

    return this
  }

  /** Takes the element off the map. It can be added again. */
  remove(): this {
    const earth = this.earth
    const container = this.container

    this.earth = null
    this.container = null
    if (earth === null || container === null) return this

    ScreenOverlay.of(earth).delete(this)
    this.element.remove()
    releaseScreenLayer(container)
    this.visibility = 'hidden'
    this.element.dataset.visibility = 'hidden'
    this.element.style.visibility = 'hidden'
    this.lastTransform = ''

    return this
  }

  /** Takes the element off the map for good. */
  dispose(): void {
    this.remove()
  }

  /** The earth the element is on, or null. */
  getEarth(): Earth | null {
    return this.earth
  }

  /** The container the element is in, or null. */
  getContainer(): HTMLElement | null {
    return this.container
  }

  /** The place, with the terrain's last read height when the height follows the terrain (0 before the first read). */
  getPosition(): [longitudeDegrees: number, latitudeDegrees: number, heightMeters: number] {
    return [this.longitudeDegrees, this.latitudeDegrees, this.resolvedHeightMeters]
  }

  /**
   * The place as a camera target (`earth.camera.follow(anchor)`): the same object every call, rewritten in place.
   */
  get geographicPosition(): ElevatedTuple {
    const position = this.resolvedPosition

    position[0] = this.longitudeDegrees
    position[1] = this.latitudeDegrees
    position[2] = this.resolvedHeightMeters

    return position
  }

  /** The height setting: metres, or 'terrain'. */
  getHeight(): number | 'terrain' {
    return this.heightOption
  }

  /**
   * Moves the element. A missing height means `'terrain'`. `groundHeightMeters` is a terrain height you already
   * know at the place (a drag reads it from the pointer), used until the next read.
   */
  setPosition(position: GroundedTuple, groundHeightMeters?: number): this {
    const [longitudeDegrees, latitudeDegrees, heightMeters = 'terrain'] = position
    const moved = longitudeDegrees !== this.longitudeDegrees || latitudeDegrees !== this.latitudeDegrees
    const heightChanged = heightMeters !== this.heightOption

    this.longitudeDegrees = longitudeDegrees
    this.latitudeDegrees = latitudeDegrees
    this.heightOption = heightMeters
    if (groundHeightMeters !== undefined && this.earth !== null) {
      this.terrainHeightMeters = groundHeightMeters
      // Known now: the next read waits its interval.
      this.terrainHeightCheck.lastCheckMilliseconds = performance.now()
      this.terrainHeightCheck.lastCheckSceneVersion = -1
      this.occlusionCheck = staleTerrainCheck()
    } else if (moved || heightChanged) {
      // A new place needs its own terrain height and occlusion: on the next frame with budget.
      this.terrainHeightCheck = staleTerrainCheck()
      this.occlusionCheck = staleTerrainCheck()
    }

    return this.refresh()
  }

  setAnchor(anchor: ScreenAnchor): this {
    this.anchor = anchor
    this.element.style.transformOrigin = anchorTransformOrigin(anchor)

    return this.refresh()
  }

  setOffset(offsetPixels: ScreenOffset): this {
    this.offset = offsetPixels

    return this.refresh()
  }

  setRotation(rotationDegrees: number): this {
    this.rotationDegrees = rotationDegrees

    return this.refresh()
  }

  setRotationAlignment(alignment: AnchorAlignment): this {
    this.rotationAlignment = alignment

    return this.refresh()
  }

  setPitchAlignment(alignment: AnchorAlignment): this {
    this.pitchAlignment = alignment

    return this.refresh()
  }

  setOccludedOpacity(opacity: number): this {
    this.occludedOpacity = opacity

    return this.refresh()
  }

  /** The height the element is drawn at: its own, or the terrain's last read (0 before the first). */
  protected get resolvedHeightMeters(): number {
    return this.heightOption === 'terrain' ? (this.terrainHeightMeters ?? 0) : this.heightOption
  }

  /** Places the element for a frame. Called by `ScreenOverlay` at the end of every `earth.update`. */
  updateScreen(frame: ScreenOverlayFrame): void {
    const earth = this.earth

    if (earth === null) return

    let point = this.project(frame)
    // Behind the horizon or the camera: no terrain work for an element nobody sees, except a first read of its
    // height, which may lift it above the horizon (a far summit seen from low down).
    const neverRead = this.heightOption === 'terrain' && this.terrainHeightMeters === null

    if (point === null && !neverRead) {
      this.setVisibility('hidden')

      return
    }

    point = this.refreshTerrainHeight(frame, earth, point)

    if (point === null) {
      this.setVisibility('hidden')

      return
    }

    if (startTerrainCheck(frame, this.occlusionCheck, this.terrainCheckIntervalMilliseconds)) {
      const distanceMeters = point.distanceTo(frame.cameraPosition)

      // The element's own ground, read at the level of detail loaded, must not hide it.
      this.occludedByTerrain = isBehindTerrain(frame, point, Math.max(5, distanceMeters * 0.002))
    }

    this.setVisibility(this.occludedByTerrain ? 'occluded' : 'visible')

    this.applyTransform(frame)
  }

  /** Reads the terrain under a terrain-height element when its check is due, and projects it again if the height changed. */
  protected refreshTerrainHeight(frame: ScreenOverlayFrame, earth: Earth, point: Vector3 | null): Vector3 | null {
    if (this.heightOption !== 'terrain' || (earth.terrain === null && (earth.tilesets?.size ?? 0) === 0)) return point

    if (!startTerrainCheck(frame, this.terrainHeightCheck, this.terrainCheckIntervalMilliseconds)) return point

    // Where no tile is loaded yet, keep the last height rather than dropping to the ellipsoid.
    const heightMeters = earth.camera.queryTerrainElevation([this.longitudeDegrees, this.latitudeDegrees]) ?? this.terrainHeightMeters

    if (heightMeters === this.terrainHeightMeters) return point

    this.terrainHeightMeters = heightMeters

    return this.project(frame)
  }

  /** Writes the element's CSS transform from its screen position, anchor, offset and alignment. */
  protected applyTransform(frame: ScreenOverlayFrame): void {
    let rotation = this.rotationDegrees
    let tilt = 0

    if (this.rotationAlignment === 'map' || this.pitchAlignment === 'map') {
      const { headingDegrees, pitchDegrees } = localHeadingAndPitch(frame, this.longitudeDegrees, this.latitudeDegrees)

      alignment.rotationDegrees = this.rotationDegrees
      alignment.rotationAlignment = this.rotationAlignment
      alignment.pitchAlignment = this.pitchAlignment
      ;({ rotationDegrees: rotation, tiltDegrees: tilt } = anchorRotation(alignment, headingDegrees, pitchDegrees))
    }

    placement.anchor = this.anchor
    placement.offset = this.offset
    placement.rotationDegrees = rotation
    placement.tiltDegrees = tilt
    const transform = anchoredTransform(this.screenPosition, placement)

    if (transform !== this.lastTransform) {
      this.element.style.transform = transform
      this.lastTransform = transform
    }
  }

  /** The scene point of the element (screen position written), or null behind the camera or the globe's horizon. */
  protected project(frame: ScreenOverlayFrame): Vector3 | null {
    const point = frame.earth.camera.toScenePosition(this.geographicPosition, scenePoint)
    const inFront = sceneToScreen(frame, point, this.screenPosition)

    return !inFront || isBehindHorizon(frame, point) ? null : point
  }

  protected setVisibility(visibility: ScreenVisibility): void {
    if (visibility !== this.visibility) {
      this.visibility = visibility
      this.element.dataset.visibility = visibility
      this.element.style.visibility = visibility === 'hidden' ? 'hidden' : ''
    }

    const opacity = visibility === 'occluded' ? String(this.occludedOpacity) : ''

    if (opacity !== this.lastOpacity) {
      this.element.style.opacity = opacity
      this.lastOpacity = opacity
    }
  }

  /** Re-places the element now from the last frame's camera, and asks for a frame. */
  protected refresh(): this {
    if (this.earth === null) return this

    ScreenOverlay.of(this.earth).refresh(this)
    this.earth.requestFrame()

    return this
  }
}
