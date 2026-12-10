import { Color } from 'three'

import type { DrawFeature, DrawStyle, DrawStyleInput, DrawStyleState } from './types.js'

/**
 * The style a feature has before any `style` option changes it: blue fills, lines and points, white vertex handles.
 *
 * @example
 * ```ts
 * import { type DrawStyleInput, DEFAULT_DRAW_STYLE } from '@earthkit/draw'
 * const style: DrawStyleInput = { ...DEFAULT_DRAW_STYLE, lineWidthPixels: 4 }
 * ```
 */
export const DEFAULT_DRAW_STYLE: Readonly<DrawStyle> = {
  fillColor: '#3b82f6',
  fillOpacity: 0.25,
  lineColor: '#3b82f6',
  lineOpacity: 1,
  lineWidthPixels: 3,
  pointColor: '#3b82f6',
  pointRadiusPixels: 6,
  pointOutlineColor: '#ffffff',
  pointOutlineWidthPixels: 2,
  solidOpacity: 0.85,
  vertexColor: '#ffffff',
  vertexRadiusPixels: 5,
  vertexOutlineColor: '#3b82f6',
  vertexOutlineWidthPixels: 2,
}

/**
 * What changes on a selected feature by default: amber lines, points and handle rings.
 *
 * @example
 * ```ts
 * import { type DrawStyleInput, DEFAULT_SELECTED_STYLE } from '@earthkit/draw'
 * const style: DrawStyleInput = (_feature, { selected }) => ({ ...(selected ? DEFAULT_SELECTED_STYLE : {}), lineWidthPixels: 4 })
 * ```
 */
export const DEFAULT_SELECTED_STYLE: Readonly<Partial<DrawStyle>> = {
  fillColor: '#f59e0b',
  lineColor: '#f59e0b',
  pointColor: '#f59e0b',
  vertexOutlineColor: '#f59e0b',
}

const DEFAULT_SELECTED_DRAW_STYLE: Readonly<DrawStyle> = { ...DEFAULT_DRAW_STYLE, ...DEFAULT_SELECTED_STYLE }

/**
 * The full style of a feature: the input's values over the defaults (amber when selected).
 *
 * @example
 * ```ts
 * import { createCircle } from '@earthkit/draw/geometry'
 * import { resolveStyle } from '@earthkit/draw'
 * const circle = { ...createCircle([6.14, 46.2], 100), id: 'circle' }
 * const style = resolveStyle({ lineColor: '#38bdf8' }, circle, { selected: true, drawing: false })
 * console.log(style.lineColor)
 * ```
 */
export const resolveStyle = (input: DrawStyleInput | undefined, feature: DrawFeature, state: DrawStyleState): DrawStyle => {
  const defaults = state.selected ? DEFAULT_SELECTED_DRAW_STYLE : DEFAULT_DRAW_STYLE

  if (input === undefined) return defaults

  const values = typeof input === 'function' ? input(feature, state) : input

  return { ...defaults, ...values }
}

const colors = new Map<string, readonly [number, number, number]>()
const scratch = new Color()

/**
 * A CSS colour in the renderer's linear working space, cached.
 *
 * @internal
 */
export const linearColor = (css: string): readonly [number, number, number] => {
  let color = colors.get(css)

  if (color === undefined) {
    scratch.set(css)
    color = [scratch.r, scratch.g, scratch.b]
    if (colors.size > 256) colors.clear()

    colors.set(css, color)
  }

  return color
}
