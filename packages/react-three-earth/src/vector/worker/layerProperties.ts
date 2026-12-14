import type { LineCap, LineJoin } from './ShapeBuilder.js'
import type { TextAnchor } from './labels.js'
import type { CompiledStyleLayer, Rgba, StyleEvaluation, StyleFeature } from './styleLayers.js'

/** A colour property at a feature-state, times the opacity `opacity` gives at the same state. */
export const colorWithOpacity = (layer: CompiledStyleLayer, name: string, at: StyleEvaluation, opacity: (at: StyleEvaluation) => number): Rgba => {
  return layer.evaluateColor(name, at, opacity(at))
}

/** The line layer's offset (in tile units), cap, join and miter limit for a feature. */
export const lineGeometryOptions = (layer: CompiledStyleLayer, evaluation: StyleEvaluation, unitsPerPixel: number) => ({
  offset: layer.evaluate<number>('paint', 'line-offset', evaluation) * unitsPerPixel,
  cap: layer.evaluate<LineCap>('layout', 'line-cap', evaluation),
  join: layer.evaluate<LineJoin>('layout', 'line-join', evaluation),
  miterLimit: layer.evaluate<number>('layout', 'line-miter-limit', evaluation),
})

/** The image a `*-pattern` property names, or null when it is not set or empty. */
export const patternName = (layer: CompiledStyleLayer, property: string, evaluation: StyleEvaluation): string | null => {
  if (!layer.has('paint', property)) return null

  const value = layer.evaluate<{ name: string } | string | undefined | null>('paint', property, evaluation)
  const name = typeof value === 'string' ? value : value?.name

  return name === undefined || name === '' ? null : name
}

/** Replaces `{name}` with the feature's `name` property (empty when missing). */
export const resolveTokens = (text: string, properties: Record<string, unknown>): string => {
  return text.replaceAll(/{([^{}]+)}/g, (_match, key: string) => {
    const value = properties[key]

    return value === undefined || value === null ? '' : String(value)
  })
}

/** A symbol's `icon-image` id, or null without one. Legacy `{token}` strings substitute feature properties. */
export const symbolIcon = (layer: CompiledStyleLayer, feature: StyleFeature, zoom: number): string | null => {
  if (!layer.has('layout', 'icon-image')) return null

  const value = layer.evaluate<{ name: string } | string | undefined | null>('layout', 'icon-image', { zoom, feature })
  let name = typeof value === 'string' ? value : value?.name

  if (name !== undefined && typeof layer.raw('layout', 'icon-image') === 'string') name = resolveTokens(name, feature.properties)

  return name === undefined || name === '' ? null : name
}

/** `icon-padding` as one width in pixels: the widest of its sides (a `Padding`, or a number in older specs). */
export type IconPadding = number | { values: number[] }

export const iconPaddingPixels = (padding: IconPadding): number => {
  return typeof padding === 'number' ? padding : Math.max(0, ...padding.values)
}

/** The first anchor a point label tries: the first `text-variable-anchor`, else `text-anchor`. */
export const firstAnchor = (layer: CompiledStyleLayer, zoom: number, feature: StyleFeature): TextAnchor => {
  const evaluation: StyleEvaluation = { zoom, feature }

  if (layer.has('layout', 'text-variable-anchor')) {
    const anchors = layer.evaluate<TextAnchor[] | undefined>('layout', 'text-variable-anchor', evaluation)

    if (anchors !== undefined && anchors.length > 0) return anchors[0]!
  }

  return layer.evaluate<TextAnchor>('layout', 'text-anchor', evaluation)
}

/**
 * Whether a point label lays its text out vertically: `text-writing-mode` lists `vertical` first. MapLibre falls back
 * to the next mode when the first collides; here the first mode is used.
 */
export const prefersVerticalText = (layer: CompiledStyleLayer, zoom: number, feature: StyleFeature): boolean => {
  if (!layer.has('layout', 'text-writing-mode')) return false

  const modes = layer.evaluate<string[] | undefined>('layout', 'text-writing-mode', { zoom, feature })

  return modes?.[0] === 'vertical'
}

/** The layout property that orders a shape layer's features (`fill-sort-key`…), or null when the layer has none. */
export const shapeSortKeyProperty = (layer: CompiledStyleLayer): string | null => {
  if (layer.type !== 'fill' && layer.type !== 'line' && layer.type !== 'circle') return null

  const property = `${layer.type}-sort-key`

  return layer.has('layout', property) ? property : null
}

/**
 * A shape layer's `fill-translate`, `line-translate` or `circle-translate` at a zoom, in pixels right and down: [0, 0]
 * without one. Not data-driven in the style spec, so one value holds for every feature of the layer.
 */
export const shapeTranslatePixels = (layer: CompiledStyleLayer, zoom: number): [number, number] => {
  if (layer.type !== 'fill' && layer.type !== 'line' && layer.type !== 'circle') return [0, 0]

  const property = `${layer.type}-translate`

  if (!layer.has('paint', property)) return [0, 0]

  const [rightPixels = 0, downPixels = 0] = layer.evaluate<number[]>('paint', property, { zoom })

  return [rightPixels, downPixels]
}
