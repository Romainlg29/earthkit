import type { Vector3 } from 'three'

import { collectAttributions, type AttributionProvider } from './attribution.js'
import { screenClipPlane, validateScreenClip, type ScreenClip } from './screenClip.js'
import type { ImagerySource } from './sources.js'

/**
 * What an `Imagery` layer is made of: its sources, opacity and the part of the canvas it covers.
 */
export interface ImageryOptions {
  /** Sources stacked bottom to top. */
  sources: ImagerySource[]
  /** 0 to 1. Default: 1. */
  opacity?: number
  /** Keeps the layer to one part of the canvas (see `ScreenClip`). Default: null, the whole canvas. */
  screenClip?: ScreenClip | null
  /** Shows the layer as the ground's lights at night (see `Imagery.nightLights`): how brightly. Default: null, an ordinary layer. */
  nightLights?: number | null
}

interface OverlayLike {
  opacity: number
  /** Read by the terrain shader, and by a map style's labels and buildings, every frame. */
  screenClipPlane?: Vector3
  nightLights?: number | null
  dispose?(): void
}

/**
 * A raster layer draped on the terrain. Several `Imagery` layers stack in the order they are added.
 *
 * @example
 * ```ts
 * import { Imagery, RasterTileSource, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const imagery = new Imagery({
 *   sources: [new RasterTileSource({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors' })],
 *   opacity: 0.8,
 * })
 * earth.addImagery(imagery)
 * ```
 */
export class Imagery implements AttributionProvider {
  readonly sources: readonly ImagerySource[]
  /** The 3DTilesRenderer overlays, one per source. */
  readonly overlays: readonly OverlayLike[]
  protected _opacity: number
  protected _screenClip: ScreenClip | null = null
  protected _nightLights: number | null = null
  /** `screenClip` as a half-plane, shared by every overlay of the layer. */
  protected readonly screenClipPlane = screenClipPlane(null)

  constructor({ sources, opacity = 1, screenClip = null, nightLights = null }: ImageryOptions) {
    // Before any overlay exists: an invalid clip throws here, and an overlay (a map style's worker) would leak.
    validateScreenClip(screenClip, 'Imagery')
    validateNightLights(nightLights)
    this.sources = sources
    this._opacity = opacity
    this.overlays = sources.map(source => source.createOverlay({ opacity }) as OverlayLike)
    for (const overlay of this.overlays) overlay.screenClipPlane = this.screenClipPlane

    this.screenClip = screenClip
    this.nightLights = nightLights
  }

  get nightLights(): number | null {
    return this._nightLights
  }

  /**
   * Shows the layer as light the ground gives off at night instead of a colour: an image of the city lights seen from
   * orbit, or a map style whose roads are drawn as rows of street lights. By day it draws nothing; it comes on as the sun
   * sets over each place, times this number (1 for a photograph's own brightness). It needs an `Atmosphere`, which
   * makes the night, and shows on the globe only. Null makes it an ordinary layer again. Changing the number costs nothing;
   * the first such layer on an earth builds the terrain's shaders again, in the background.
   */
  set nightLights(value: number | null) {
    validateNightLights(value)
    this._nightLights = value
    for (const overlay of this.overlays) overlay.nightLights = value
  }

  get screenClip(): ScreenClip | null {
    return this._screenClip
  }

  /**
   * Keeps the layer to one side of a line across the canvas: its imagery, and a map style's labels and 3D buildings.
   * Null shows it everywhere. Takes effect on the next frame, with no shader rebuild, so it can change every frame
   * (a swipe slider). The value is copied: assign a new object to change it. Ask for a frame
   * (`earth.requestFrame()`) when rendering on demand.
   */
  set screenClip(value: ScreenClip | null) {
    validateScreenClip(value, 'Imagery')
    this._screenClip = value === null ? null : { side: value.side, positionFraction: value.positionFraction }
    screenClipPlane(value, this.screenClipPlane)
  }

  get opacity(): number {
    return this._opacity
  }

  /** Takes effect on the next frame, with no shader rebuild. */
  set opacity(value: number) {
    this._opacity = value
    for (const overlay of this.overlays) overlay.opacity = value
  }

  /** The credits of the layer's sources, in source order, de-duplicated. */
  getAttributions(): readonly string[] {
    return collectAttributions(this.sources.map(source => ({ getAttributions: () => source.getAttributions?.() ?? [] })))
  }

  /** Calls `listener` when `getAttributions()` changes. Returns a function that removes it. */
  addAttributionListener(listener: () => void): () => void {
    const removers = this.sources.map(source => source.addAttributionListener?.(listener))

    return () => {
      for (const remove of removers) remove?.()
    }
  }

  /** Frees what the sources hold (workers, caches). Call after removing the layer from the earth. */
  dispose(): void {
    for (const overlay of this.overlays) overlay.dispose?.()
  }
}

const validateNightLights = (value: number | null): void => {
  if (value !== null && !(value >= 0 && Number.isFinite(value))) {
    throw new Error(`Imagery: nightLights must be 0 or more (1 for the image's own brightness), or null for an ordinary layer, got ${String(value)}.`)
  }
}
