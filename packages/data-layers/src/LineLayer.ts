import { GeographicLines, type Earth, type GeographicLineVertex, type GeographicLinesOptions } from '@earthkit/globe'
import type { ScreenPosition } from '@earthkit/globe/geodesy'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'

import { GroundWatch } from './GroundWatch.js'

/** A position: `[longitudeDegrees, latitudeDegrees, heightMeters]`. The height defaults to 0. */
export type LayerPosition = readonly [longitudeDegrees: number, latitudeDegrees: number, heightMeters?: number]

/** Pixels from a point to a segment on the screen. */
const segmentDistance = (point: ScreenPosition, from: ScreenPosition, to: ScreenPosition): number => {
  const x = to.xPixels - from.xPixels
  const y = to.yPixels - from.yPixels
  const squared = x * x + y * y
  const share = squared === 0 ? 0 : Math.min(Math.max(((point.xPixels - from.xPixels) * x + (point.yPixels - from.yPixels) * y) / squared, 0), 1)

  return Math.hypot(from.xPixels + x * share - point.xPixels, from.yPixels + y * share - point.yPixels)
}

/**
 * What `Arcs` and `FlowLines` share: items each drawn as one line, laid again when the data, the settings or the ground
 * under them change.
 *
 * @internal
 */
export abstract class LineLayer<Item> implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected readonly lines: GeographicLines
  protected items: readonly Item[] = []
  protected earth: Earth | null = null
  protected readonly ground = new GroundWatch()
  protected stale = false

  constructor(name: string, lineOptions: GeographicLinesOptions) {
    this.name = name
    this.lines = new GeographicLines(lineOptions)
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

  /** The item drawn nearest a screen point (CSS pixels from the canvas's corner), within `radiusPixels`: its index, or null. */
  pick(screen: ScreenPosition, radiusPixels = 8): number | null {
    const camera = this.earth?.camera

    if (camera === undefined) return null

    let nearest: number | null = null
    let nearestPixels = radiusPixels

    for (const [index, item] of this.items.entries()) {
      let last: (ScreenPosition & { visible: boolean }) | null = null

      for (const { longitudeDegrees, latitudeDegrees, heightMeters } of this.vertices(item)) {
        const projected = camera.project([longitudeDegrees, latitudeDegrees, heightMeters])
        const distance = last?.visible === true && projected.visible ? segmentDistance(screen, last, projected) : Infinity

        if (distance <= nearestPixels) {
          nearest = index
          nearestPixels = distance
        }

        last = projected
      }
    }

    return nearest
  }

  /** The vertices of an item's line. */
  protected abstract vertices(item: Item): GeographicLineVertex[]
  /** Gives the lines the item's look: called before its vertices, with the share of the way for each vertex after. */
  protected abstract drawItem(item: Item, index: number, vertices: readonly GeographicLineVertex[]): void
  /** Whether the lines' heights are read from the terrain. */
  protected abstract get followsGround(): boolean

  protected setItems(items: Iterable<Item>): void {
    this.items = [...items]
    this.redraw()
  }

  /** Has every line laid again on the next frame. */
  protected redraw(): void {
    this.stale = true
    this.earth?.requestFrame()
  }

  protected update(frame: PluginFrame): boolean {
    if (this.followsGround && this.ground.hasChanged(frame.earth, frame.deltaSeconds)) this.stale = true

    if (this.stale) {
      this.stale = false
      this.lines.clear()
      for (const [index, item] of this.items.entries()) {
        const vertices = this.vertices(item)

        if (vertices.length > 1) this.drawItem(item, index, vertices)
      }
    }

    return this.lines.update(frame)
  }
}
