import type { Vector2 } from 'three'

import type { MercatorPoint, RenderedSourceFeature } from '../../vector/worker/types.js'
import type { EarthCamera } from '../EarthCamera.js'
import { screenToMercatorQuery, type RenderedFeature, type RenderedFeatureQueryOptions, type ScreenQueryGeometry } from '../featureQuery.js'
import type { Imagery } from '../Imagery.js'
import { screenClipKeeps } from '../screenClip.js'
import type { MapStyleSource } from '../sources.js'

/** An imagery overlay that can answer feature queries (`MapStyleOverlay`). */
interface QueryableOverlay {
  queryRenderedFeatures(
    geometry: readonly MercatorPoint[],
    options: RenderedFeatureQueryOptions,
    screenBox?: readonly [number, number, number, number],
  ): Promise<RenderedSourceFeature[]>
}

type ScreenBox = readonly [number, number, number, number]

/** What a feature query reads of its `Earth`. */
export interface RenderedFeatureQueryContext {
  camera: EarthCamera
  imagery: ReadonlySet<Imagery>
  /** The canvas's size in CSS pixels, as of the last `update`. */
  viewportSize: Vector2
}

/**
 * `Earth.queryRenderedFeatures`: asks every `MapStyleSource` drawn for the features at a screen point or in a box.
 *
 * @internal
 */
export class RenderedFeatureQuery {
  /** Layer ids `query` warned about, so each is reported once. */
  protected readonly unknownQueryLayers = new Set<string>()

  constructor(protected readonly context: RenderedFeatureQueryContext) {}

  async query(geometry: ScreenQueryGeometry | undefined, options: RenderedFeatureQueryOptions): Promise<RenderedFeature[]> {
    const { camera, viewportSize } = this.context

    if (!camera.ready) return []

    const screen =
      geometry ??
      ([
        { xPixels: 0, yPixels: 0 },
        { xPixels: viewportSize.x, yPixels: viewportSize.y },
      ] as const)
    const mercator = screenToMercatorQuery(screen, position => camera.unproject(position))

    if (mercator === null) return []

    // Where the query lies on the screen: labels facing the viewer are hit there.
    const corners = 'xPixels' in screen ? [screen, screen] : screen
    const screenBox = [
      Math.min(corners[0].xPixels, corners[1].xPixels),
      Math.min(corners[0].yPixels, corners[1].yPixels),
      Math.max(corners[0].xPixels, corners[1].xPixels),
      Math.max(corners[0].yPixels, corners[1].yPixels),
    ] as const
    const queries: Array<Promise<RenderedFeature[]>> = []
    const styles: MapStyleSource[] = []

    // Top-most first: imagery layers stack in the order they were added, and sources within a layer bottom to top.
    for (const imagery of [...this.context.imagery].reverse()) this.queryImagery({ imagery, mercator, options, screenBox, queries, styles })

    this.warnUnknownQueryLayers(options.layers, styles)

    return (await Promise.all(queries)).flat()
  }

  /** Queries the map style sources of one imagery layer, top source first, into `queries`; lists them in `styles`. */
  protected queryImagery({ imagery, mercator, options, screenBox, queries, styles }: ImageryQuery): void {
    for (let index = imagery.sources.length - 1; index >= 0; index--) {
      const overlay = imagery.overlays[index] as Partial<QueryableOverlay> | undefined

      if (typeof overlay?.queryRenderedFeatures !== 'function') continue

      const source = imagery.sources[index] as MapStyleSource

      styles.push(source)
      if (imagery.opacity <= 0 || imagery.nightLights !== null) continue // not drawn, or only as light

      if (!this.screenBoxOverlapsClip(imagery, screenBox)) continue // clipped away there (`screenClip`)

      const answer = overlay
        .queryRenderedFeatures(mercator, options, screenBox)
        .then(features => features.map(feature => Object.assign(feature, { mapStyleSource: source })))

      // A source disposed meanwhile (its layer unmounted, a style swap) answers nothing rather than failing the rest.
      queries.push(
        answer.catch((error: unknown) => {
          if ((error as Error)?.name === 'AbortError') return []

          throw error
        }),
      )
    }
  }

  /** Whether any corner of the query box (CSS pixels) is in the part of the canvas the layer keeps: a half-plane holds a box's part iff it holds a corner. */
  protected screenBoxOverlapsClip(imagery: Imagery, [left, top, right, bottom]: ScreenBox): boolean {
    const clip = imagery.screenClip
    const { x: width, y: height } = this.context.viewportSize

    if (clip === null || width <= 0 || height <= 0) return true

    return [left, right].some(x => [top, bottom].some(y => screenClipKeeps(clip, x / width, y / height)))
  }

  /** Warns once per id that no loaded style has, as MapLibre reports layers it cannot query. */
  protected warnUnknownQueryLayers(layers: readonly string[] | undefined, styles: readonly MapStyleSource[]): void {
    if (layers === undefined || styles.length === 0 || styles.some(style => !style.getMapStyle().isLoaded)) return

    for (const id of layers) {
      if (this.unknownQueryLayers.has(id) || styles.some(style => style.getLayer(id) !== undefined)) continue

      this.unknownQueryLayers.add(id)
      console.warn(`Earth.queryRenderedFeatures: no style has a layer "${id}"; check the id against source.getLayerIds().`)
    }
  }
}

/** One imagery layer's part of a query, and where its answers and styles go. */
interface ImageryQuery {
  imagery: Imagery
  mercator: readonly MercatorPoint[]
  options: RenderedFeatureQueryOptions
  screenBox: ScreenBox
  queries: Array<Promise<RenderedFeature[]>>
  styles: MapStyleSource[]
}
