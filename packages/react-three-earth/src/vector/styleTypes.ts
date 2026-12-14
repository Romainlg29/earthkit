import type {
  AllLayoutProperties,
  AllPaintProperties,
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  RasterDEMSourceSpecification,
  RasterSourceSpecification,
  SourceSpecification,
  StyleSpecification,
  VectorSourceSpecification,
} from '@maplibre/maplibre-gl-style-spec'

export type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  RasterDEMSourceSpecification,
  RasterSourceSpecification,
  SourceSpecification,
  StyleSpecification,
  VectorSourceSpecification,
}

/**
 * The `type` of every built-in MapLibre layer.
 *
 * @example
 * ```ts
 * import type { StyleLayerType } from '@earthkit/globe/vector'
 *
 * const type: StyleLayerType = 'fill-extrusion'
 * ```
 */
export type StyleLayerType = LayerSpecification['type']

/**
 * A MapLibre filter, legacy or expression, typed from the style-spec.
 *
 * @example
 * ```ts
 * import type { StyleFilter } from '@earthkit/globe/vector'
 *
 * const hasName: StyleFilter = ['has', 'name']
 * const cities: StyleFilter = ['==', ['get', 'class'], 'city']
 * ```
 */
export type StyleFilter = FilterSpecification

/**
 * The `paint` of a layer type, with the style-spec's names and value types, so `'fill-colour'` is an error and `'fill-opacity'` takes a number or an expression.
 *
 * @example
 * ```ts
 * import type { StyleLayerPaint } from '@earthkit/globe/vector'
 *
 * const paint: StyleLayerPaint<'fill'> = { 'fill-color': '#f80', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0, 8, 1] }
 * ```
 */
export type StyleLayerPaint<Type extends StyleLayerType> = NonNullable<
  Extract<LayerSpecification, { type: Type }> extends { paint?: infer Paint } ? Paint : never
>

/**
 * The `layout` of a layer type, with the style-spec's names and value types.
 *
 * @example
 * ```ts
 * import type { StyleLayerLayout } from '@earthkit/globe/vector'
 *
 * const layout: StyleLayerLayout<'line'> = { 'line-join': 'round', 'line-cap': 'round' }
 * ```
 */
export type StyleLayerLayout<Type extends StyleLayerType> = NonNullable<
  Extract<LayerSpecification, { type: Type }> extends { layout?: infer Layout } ? Layout : never
>

/**
 * A value of a custom layer's property: a literal or an expression.
 *
 * @example
 * ```ts
 * import type { CustomStyleValue } from '@earthkit/globe/vector'
 *
 * const width: CustomStyleValue = ['interpolate', ['linear'], ['zoom'], 4, 2, 12, 8]
 * ```
 */
export type CustomStyleValue = DataDrivenPropertyValueSpecification<string | number | boolean | number[] | string[]>

/**
 * The properties of a layer type the app registered (`StyleLayerTypeRegistry`), by their full names.
 *
 * @example
 * ```ts
 * import type { CustomStyleProperties } from '@earthkit/globe/vector'
 *
 * const paint: CustomStyleProperties = { 'striped-fill-color': '#3b82f6', 'striped-fill-stripe-width-pixels': 6 }
 * ```
 */
export type CustomStyleProperties = { [property: string]: CustomStyleValue | undefined }

/**
 * Any value a paint or layout property takes: what `setPaintProperty` and `setLayoutProperty` accept and
 * `getPaintProperty` returns. For a typed value of one property, index `StyleLayerPaint<'fill'>`.
 *
 * @example
 * ```ts
 * import type { StylePropertyValue } from '@earthkit/globe/vector'
 *
 * const color: StylePropertyValue = ['get', 'color']
 * ```
 */
export type StylePropertyValue = NonNullable<AllPaintProperties[keyof AllPaintProperties] | AllLayoutProperties[keyof AllLayoutProperties] | CustomStyleValue>

/**
 * Property names and values as a bag, for code that diffs two layers whatever their type.
 *
 * @example
 * ```ts no-check
 * const bag: StylePropertyBag = { 'fill-color': '#f80' }
 * ```
 */
export type StylePropertyBag = { [property: string]: StylePropertyValue | undefined }
