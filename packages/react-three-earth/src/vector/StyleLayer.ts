import type { MapStyle } from './MapStyle.js'
import type { StyleDocumentLayer } from './worker/styleDocument.js'
import type { StylePropertyBag, CustomStyleProperties, StyleFilter, StyleLayerLayout, StyleLayerPaint, StyleLayerType } from './styleTypes.js'

/** What every layer type shares, with the library's names for the zoom range and the source layer. */
interface StyleLayerCommon {
  id: string
  /** The layer inside the vector tiles (`source-layer`). */
  sourceLayer?: string
  /** Lowest zoom it draws at (inclusive). */
  minimumZoom?: number
  /** Zoom from which it stops drawing (exclusive). */
  maximumZoom?: number
  /** The layer it sits below; on top without it. */
  beforeId?: string
}

/** The options of one built-in layer type, `paint` and `layout` typed from the MapLibre style-spec. */
type BuiltInStyleLayerOptions<Type extends StyleLayerType> = StyleLayerCommon & {
  /** `fill`, `line`, `circle`, `symbol`, `background`, `heatmap`, `raster`, `hillshade`, `color-relief` or `fill-extrusion` (3D buildings, see `MapStyleSource` `extrusions`). */
  type: Type
  /** MapLibre paint properties. @example const paint = { 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#f80', '#888'] } */
  paint?: StyleLayerPaint<Type>
  /** MapLibre layout properties. */
  layout?: StyleLayerLayout<Type>
} & (Type extends 'background' ? { source?: never; filter?: never } : { source?: string; filter?: StyleFilter })

/**
 * The options of a layer type the app registered with `StyleLayerTypeRegistry`; name it as the generic argument.
 *
 * @example
 * ```ts
 * import type { CustomStyleLayerOptions } from '@earthkit/globe/vector'
 *
 * const stripes: CustomStyleLayerOptions<'striped-fill'> = { id: 'lake', type: 'striped-fill', source: 'map', paint: { 'striped-fill-color': '#2f7fd8' } }
 * ```
 */
export type CustomStyleLayerOptions<Type extends string> = StyleLayerCommon & {
  type: Type
  source?: string
  paint?: CustomStyleProperties
  layout?: CustomStyleProperties
  filter?: StyleFilter
}

type DistributeBuiltIn<Type extends StyleLayerType> = Type extends StyleLayerType ? BuiltInStyleLayerOptions<Type> : never

/**
 * A style layer, in MapLibre's terms with the library's names for the zoom range and source layer: a union on `type`,
 * so `paint` and `layout` take the properties of that type only. Pass the names of your custom layer types as `Custom`.
 *
 * @example
 * ```ts
 * import type { StyleLayerOptions } from '@earthkit/globe/vector'
 *
 * const hover: StyleLayerOptions = { id: 'hover', type: 'fill', source: 'base', sourceLayer: 'buildings', paint: { 'fill-color': '#f80' } }
 * ```
 */
export type StyleLayerOptions<Custom extends string = never> =
  | DistributeBuiltIn<StyleLayerType>
  | ([Custom] extends [never] ? never : string extends Custom ? never : CustomStyleLayerOptions<Exclude<Custom, StyleLayerType>>)

/** Any layer, built-in or custom, as the class stores it once the type checks are done. */
export type AnyStyleLayerOptions = StyleLayerOptions | CustomStyleLayerOptions<string>

/** What a `StyleLayer` is added to: a `MapStyleSource`. */
export interface StyleLayerHost {
  getMapStyle(): MapStyle
}

const same = (left: unknown, right: unknown): boolean => {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

/**
 * One style layer the app owns, added to a `MapStyleSource` and updated by diffing: `update(options)` sends only the
 * properties that changed (`setPaintProperty`…), and a new type or source replaces the layer in place. It survives
 * `setStyle`. `<StyleLayer>` in React wraps it.
 *
 * @example
 * ```ts
 * import { StyleLayer } from '@earthkit/globe/vector'
 *
 * declare const source: Parameters<StyleLayer['addTo']>[0]
 *
 * // A layer the app owns: only the properties that changed are sent when it is updated.
 * const highlight = new StyleLayer({ id: 'highlight', type: 'fill', source: 'base', sourceLayer: 'buildings', paint: { 'fill-color': '#f80' } })
 * highlight.addTo(source)
 * highlight.update({ id: 'highlight', type: 'fill', source: 'base', sourceLayer: 'buildings', paint: { 'fill-color': '#08f' } })
 * highlight.remove()
 * ```
 */
export class StyleLayer<Custom extends string = never> {
  readonly id: string
  protected options: AnyStyleLayerOptions
  protected style: MapStyle | null = null

  constructor(options: StyleLayerOptions<NoInfer<Custom>>) {
    this.id = options.id
    this.options = { ...options } as AnyStyleLayerOptions
  }

  /** Where `setStyle` puts the layer back. */
  get beforeId(): string | undefined {
    return this.options.beforeId
  }

  /** The MapLibre layer object. */
  toSpecification(): StyleDocumentLayer {
    const { id, type, source, sourceLayer, paint, layout, filter, minimumZoom, maximumZoom } = this.options

    return {
      id,
      type,
      ...(source !== undefined ? { source } : {}),
      ...(sourceLayer !== undefined ? { 'source-layer': sourceLayer } : {}),
      ...(paint !== undefined ? { paint } : {}),
      ...(layout !== undefined ? { layout } : {}),
      ...(filter !== undefined ? { filter } : {}),
      ...(minimumZoom !== undefined ? { minzoom: minimumZoom } : {}),
      ...(maximumZoom !== undefined ? { maxzoom: maximumZoom } : {}),
    }
  }

  /** Adds the layer to a source's style, below `beforeId` (default: the option). */
  addTo(host: StyleLayerHost, beforeId: string | undefined = this.options.beforeId): this {
    if (this.style !== null) throw new Error(`StyleLayer "${this.id}" is already added; remove() it first.`)

    const style = host.getMapStyle()

    this.options = { ...this.options, ...(beforeId !== undefined ? { beforeId } : {}) }
    style.addLayer(this.toSpecification(), beforeId)
    style.manageLayer(this)
    this.style = style

    return this
  }

  /** Removes the layer from its style (if it is still there). */
  remove(): void {
    const style = this.style

    if (style === null) return

    this.style = null
    style.unmanageLayer(this)
    if (style.isSettled && !style.getLayerIds().includes(this.id)) return // already removed (by setStyle, say)

    style.removeLayer(this.id)
  }

  /** Applies new options, sending only what changed. The id cannot change: make another layer. */
  update(next: StyleLayerOptions<NoInfer<Custom>>): void {
    if (next.id !== this.id) throw new Error(`StyleLayer.update: the id cannot change ("${this.id}" to "${next.id}"); create another StyleLayer.`)

    const previous = this.options

    this.options = { ...next } as AnyStyleLayerOptions
    const style = this.style

    if (style === null) return

    if (previous.type !== next.type || previous.source !== next.source || previous.sourceLayer !== next.sourceLayer) {
      // Replaced where it is: below the layer that follows it now
      const ids = style.getLayerIds()
      const position = ids.indexOf(this.id)
      const following = position === -1 ? next.beforeId : ids[position + 1]

      style.removeLayer(this.id)
      style.addLayer(this.toSpecification(), following)

      return
    }

    for (const kind of ['paint', 'layout'] as const) this.sendChangedProperties(style, kind, previous[kind] ?? {}, next[kind] ?? {})

    if (!same(previous.filter, next.filter)) style.setFilter(this.id, next.filter)

    if (previous.minimumZoom !== next.minimumZoom || previous.maximumZoom !== next.maximumZoom) {
      style.setLayerZoomRange(this.id, next.minimumZoom, next.maximumZoom)
    }

    if (previous.beforeId !== next.beforeId) style.moveLayer(this.id, next.beforeId)
  }

  protected sendChangedProperties(style: MapStyle, kind: 'paint' | 'layout', before: StylePropertyBag, after: StylePropertyBag): void {
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[name], after[name])) continue

      if (kind === 'paint') style.setPaintProperty(this.id, name, after[name])
      else style.setLayoutProperty(this.id, name, after[name])
    }
  }
}
