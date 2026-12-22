import type { Earth } from '../core/Earth.js'
import { MapControl } from './Controls.js'
import { resolveLocale, type ControlsLocale } from './locale.js'
import {
  fitMinimapView,
  footprintPolygon,
  MAXIMUM_ANCESTOR_LEVELS,
  minimapTiles,
  projectOnMinimap,
  unprojectOnMinimap,
  type MinimapTile,
  type MinimapView,
} from './minimapView.js'

const CACHED_TILES = 128
/** A press that moves less than this is a click. */
const CLICK_TOLERANCE_PIXELS = 4
/** What the camera shows is drawn at least this large, so it stays visible when the overview is far out. */
const MINIMUM_FOOTPRINT_PIXELS = 8
const CAMERA_EVENTS = ['move', 'zoom', 'moveend', 'zoomend'] as const

/**
 * What a `MinimapControl` needs: the earth, the tiles of its overview map, and optionally how it looks and moves.
 */
export interface MinimapControlOptions {
  earth: Earth
  /**
   * Raster tiles of the overview, a Web Mercator URL template with `{z}`, `{x}` and `{y}`. Give their credit in your
   * attribution when the map itself does not use them.
   * @example 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
   */
  url: string
  /** The last zoom level the tiles have. Default: 18. */
  maximumTileLevel?: number
  /** Tile size in pixels. Default: 256. */
  tileDimensionPixels?: number
  /** How many zoom levels the overview is behind the map. Default: 4. */
  zoomOffset?: number
  /** Whether a press moves the map: a click goes there, a drag pulls it along. Default: true. */
  interactive?: boolean
  /** Length of the move after a click. Default: 1. */
  durationSeconds?: number
  /** Colour of what the camera shows, any CSS one: its outline, and its inside at a fifth of the opacity. Default: '#e4572e'. */
  footprintColor?: string
  locale?: Partial<ControlsLocale>
}

/**
 * Where the overview is.
 */
export interface MinimapControlState {
  /** False before the camera has a view: hide the overview. */
  visible: boolean
  /** Its centre, which is the map's except near the poles. */
  longitudeDegrees: number
  latitudeDegrees: number
  /** Its own zoom, behind the map's by `zoomOffset`. */
  zoom: number
  /** The accessible name of the overview (give the canvas `role="img"`). */
  accessibleLabel: string
}

/** A press on the overview, from where it began. */
interface MinimapDrag {
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  moved: boolean
}

/**
 * An overview map in a corner: a small flat map around the same place, further out, with the part the camera shows outlined on
 * it. It draws on a `<canvas>` of yours with the 2D API, only when the camera moves or a tile arrives; size the canvas with CSS.
 *
 * @example
 * ```ts
 * import { MinimapControl, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const canvas: HTMLCanvasElement
 *
 * const minimap = new MinimapControl({ earth, url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' })
 * const detach = minimap.attachCanvas(canvas)
 * // Later:
 * detach()
 * minimap.dispose()
 * ```
 */
export class MinimapControl extends MapControl<MinimapControlState> {
  protected readonly options: Required<Omit<MinimapControlOptions, 'earth' | 'locale'>>
  protected readonly locale: ControlsLocale
  /** By `level/x/y`, the least recently drawn first. */
  protected readonly tiles = new Map<string, HTMLImageElement>()
  protected canvas: HTMLCanvasElement | null = null
  protected detachCanvas: (() => void) | null = null
  protected frame: number | null = null
  protected drag: MinimapDrag | null = null

  constructor({ earth, locale, ...options }: MinimapControlOptions) {
    super(earth)
    if (!['{z}', '{x}', '{y}'].every(placeholder => options.url.includes(placeholder))) {
      throw new Error(`MinimapControl: the url needs {z}, {x} and {y} placeholders, got "${options.url}".`)
    }

    this.options = {
      url: options.url,
      maximumTileLevel: options.maximumTileLevel ?? 18,
      tileDimensionPixels: options.tileDimensionPixels ?? 256,
      zoomOffset: options.zoomOffset ?? 4,
      interactive: options.interactive ?? true,
      durationSeconds: options.durationSeconds ?? 1,
      footprintColor: options.footprintColor ?? '#e4572e',
    }
    this.locale = resolveLocale(locale)
    this.initializeState()
  }

  /** Draws on the canvas, and takes its presses, until the function it returns is called. */
  attachCanvas(canvas: HTMLCanvasElement): () => void {
    this.detachCanvas?.()
    this.canvas = canvas
    const unsubscribe = this.subscribe(this.requestDraw)
    // The camera can turn or tilt with the overview's own centre and zoom unchanged.
    const cameraEvents = ['rotate', 'pitch'] as const
    const resize = new ResizeObserver(() => {
      this.update()
      this.requestDraw()
    })
    const listeners = new AbortController()

    for (const type of cameraEvents) this.earth.addEventListener(type, this.requestDraw)

    resize.observe(canvas)
    if (this.options.interactive) this.listenToPointer(canvas, listeners.signal)

    this.requestDraw()

    const detach = (): void => {
      for (const type of cameraEvents) this.earth.removeEventListener(type, this.requestDraw)

      resize.disconnect()
      listeners.abort()
      unsubscribe()
      if (this.canvas !== canvas) return

      this.canvas = null
      this.drag = null
      if (this.frame !== null) cancelAnimationFrame(this.frame)

      this.frame = null
      this.detachCanvas = null
    }

    this.detachCanvas = detach

    return detach
  }

  override dispose(): void {
    this.detachCanvas?.()
    super.dispose()
    for (const image of this.tiles.values()) image.onload = null

    this.tiles.clear()
  }

  protected attach(): void {
    for (const type of CAMERA_EVENTS) this.earth.addEventListener(type, this.update)

    if (!this.earth.camera.ready) this.earth.addEventListener('update', this.onFirstView)
  }

  protected detach(): void {
    for (const type of CAMERA_EVENTS) this.earth.removeEventListener(type, this.update)

    this.earth.removeEventListener('update', this.onFirstView)
  }

  /** The camera got its view, which is no move: nothing else would tell. */
  protected onFirstView = (): void => {
    if (!this.earth.camera.ready) return

    this.earth.removeEventListener('update', this.onFirstView)
    this.update()
  }

  protected computeState(): MinimapControlState {
    const { camera } = this.earth
    const accessibleLabel = this.locale.minimap

    if (!camera.ready) return { visible: false, longitudeDegrees: 0, latitudeDegrees: 0, zoom: 0, accessibleLabel }

    const { center, zoom } = camera.readEllipsoidView()
    const view = fitMinimapView({
      longitudeDegrees: center[0],
      latitudeDegrees: center[1],
      zoom: zoom - this.options.zoomOffset,
      widthPixels: this.canvas?.clientWidth ?? 0,
      heightPixels: this.canvas?.clientHeight ?? 0,
    })

    return { visible: true, longitudeDegrees: view.longitudeDegrees, latitudeDegrees: view.latitudeDegrees, zoom: view.zoom, accessibleLabel }
  }

  /** Several events in a frame draw once. */
  protected requestDraw = (): void => {
    if (this.canvas === null || this.frame !== null) return

    this.frame = requestAnimationFrame(() => {
      this.frame = null
      this.draw()
    })
  }

  protected view(canvas: HTMLCanvasElement): MinimapView {
    const { longitudeDegrees, latitudeDegrees, zoom } = this.state

    return { longitudeDegrees, latitudeDegrees, zoom, widthPixels: canvas.clientWidth, heightPixels: canvas.clientHeight }
  }

  protected draw(): void {
    const canvas = this.canvas
    const context = canvas?.getContext('2d') ?? null

    if (canvas === null || context === null || !this.state.visible) return

    const view = this.view(canvas)
    const pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2)
    const width = Math.round(view.widthPixels * pixelRatio)
    const height = Math.round(view.heightPixels * pixelRatio)

    // Setting a size, even the same one, clears the canvas and allocates it again.
    if (canvas.width !== width) canvas.width = width

    if (canvas.height !== height) canvas.height = height

    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.clearRect(0, 0, view.widthPixels, view.heightPixels)
    for (const tile of minimapTiles(view, this.options.tileDimensionPixels, pixelRatio, this.options.maximumTileLevel)) this.drawTile(context, tile)

    this.trimTiles()
    this.drawFootprint(context, view)
  }

  /** The tile, or the part of a loaded one above it while it downloads. */
  protected drawTile(context: CanvasRenderingContext2D, { x, y, level, left, top, size }: MinimapTile): void {
    this.requestTile(x, y, level)

    for (let above = 0; above <= Math.min(level, MAXIMUM_ANCESTOR_LEVELS); above++) {
      const span = 2 ** above
      const image = this.tiles.get(`${level - above}/${Math.floor(x / span)}/${Math.floor(y / span)}`)

      if (image === undefined || !image.complete || image.naturalWidth === 0) continue

      const part = image.naturalWidth / span

      context.drawImage(image, (x % span) * part, (y % span) * part, part, part, left, top, size, size)

      return
    }
  }

  protected requestTile(x: number, y: number, level: number): void {
    const key = `${level}/${x}/${y}`
    const known = this.tiles.get(key)

    if (known !== undefined) {
      this.tiles.delete(key)
      this.tiles.set(key, known)

      return
    }

    const image = new Image()

    image.decoding = 'async'
    image.onload = this.requestDraw
    image.src = this.options.url.replace('{z}', String(level)).replace('{x}', String(x)).replace('{y}', String(y))
    this.tiles.set(key, image)
  }

  protected trimTiles(): void {
    for (const [key, image] of this.tiles) {
      if (this.tiles.size <= CACHED_TILES) return

      image.onload = null
      this.tiles.delete(key)
    }
  }

  protected drawFootprint(context: CanvasRenderingContext2D, view: MinimapView): void {
    const points = footprintPolygon(view, this.earth.camera.getFootprint())
    const xs = points.map(([x]) => x)
    const ys = points.map(([, y]) => y)
    const width = Math.max(...xs) - Math.min(...xs)
    const height = Math.max(...ys) - Math.min(...ys)

    context.beginPath()
    if (points.length === 0 || (width < MINIMUM_FOOTPRINT_PIXELS && height < MINIMUM_FOOTPRINT_PIXELS)) {
      const [x, y] = projectOnMinimap(view, view.longitudeDegrees, this.earth.camera.readEllipsoidView().center[1])

      context.rect(x - MINIMUM_FOOTPRINT_PIXELS / 2, y - MINIMUM_FOOTPRINT_PIXELS / 2, MINIMUM_FOOTPRINT_PIXELS, MINIMUM_FOOTPRINT_PIXELS)
    } else {
      const worldPixels = projectOnMinimap(view, view.longitudeDegrees + 360, 0)[0] - view.widthPixels / 2

      // The world repeats sideways on a wide overview.
      for (const shift of [-worldPixels, 0, worldPixels]) {
        for (const [index, [x, y]] of points.entries()) context[index === 0 ? 'moveTo' : 'lineTo'](x + shift, y)

        context.closePath()
      }
    }

    context.fillStyle = this.options.footprintColor
    context.strokeStyle = this.options.footprintColor
    context.globalAlpha = 0.2
    context.fill()
    context.globalAlpha = 1
    context.lineWidth = 1.5
    context.stroke()
  }

  protected listenToPointer(canvas: HTMLCanvasElement, signal: AbortSignal): void {
    // A finger drags the overview, not the page.
    canvas.style.touchAction = 'none'
    canvas.addEventListener('pointerdown', this.onPointerDown, { signal })
    canvas.addEventListener('pointermove', this.onPointerMove, { signal })
    canvas.addEventListener('pointerup', this.onPointerUp, { signal })
    canvas.addEventListener('pointercancel', () => (this.drag = null), { signal })
  }

  protected onPointerDown = (event: PointerEvent): void => {
    if (this.canvas === null || event.button !== 0 || this.drag !== null || !this.state.visible) return

    // The press is the overview's: the map under it must not turn as well.
    event.stopPropagation()
    this.canvas.setPointerCapture(event.pointerId)
    this.drag = {
      pointerId: event.pointerId,
      startX: event.offsetX,
      startY: event.offsetY,
      lastX: event.offsetX,
      lastY: event.offsetY,
      moved: false,
    }
  }

  protected onPointerMove = ({ pointerId, offsetX, offsetY }: PointerEvent): void => {
    const { canvas, drag } = this

    if (canvas === null || drag === null || drag.pointerId !== pointerId) return

    if (!drag.moved && Math.hypot(offsetX - drag.startX, offsetY - drag.startY) < CLICK_TOLERANCE_PIXELS) return

    drag.moved = true
    const view = this.view(canvas)
    const center = unprojectOnMinimap(view, view.widthPixels / 2 + drag.lastX - offsetX, view.heightPixels / 2 + drag.lastY - offsetY)

    drag.lastX = offsetX
    drag.lastY = offsetY
    this.earth.camera.jumpTo({ center })
    this.earth.requestFrame()
  }

  protected onPointerUp = ({ pointerId, offsetX, offsetY }: PointerEvent): void => {
    const { canvas, drag } = this

    if (canvas === null || drag === null || drag.pointerId !== pointerId) return

    this.drag = null
    if (drag.moved) return

    void this.earth.camera.easeTo({ center: unprojectOnMinimap(this.view(canvas), offsetX, offsetY) }, { durationSeconds: this.options.durationSeconds })
    this.earth.requestFrame()
  }
}
