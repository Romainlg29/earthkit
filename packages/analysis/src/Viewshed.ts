import { Color, type ColorRepresentation } from 'three'

import type { ElevationGrid } from './ElevationGrid.js'
import { GridAnalysis, type AnalysisArea } from './GridAnalysis.js'
import { DEFAULT_REFRACTION } from './computeLineOfSight.js'
import { VIEWSHED_UNKNOWN, VIEWSHED_VISIBLE, viewshedSteps, type ViewshedResult } from './computeViewshed.js'

/** The settings of `Viewshed`, all of which can change while it runs. */
export interface ViewshedSettings {
  /** Where the observer stands: `[longitudeDegrees, latitudeDegrees]`. Null: nothing is shown. Default: null. */
  observer?: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]] | null
  /** The observer's eyes above the ground. Default: 1.7. */
  observerHeightMeters?: number
  /** How tall what is looked for stands. Default: 0, the ground itself. */
  targetHeightMeters?: number
  /** Default: 5000. */
  radiusMeters?: number
  /** Points along each side of the square around the observer. Default: 256. */
  resolution?: number
  /** Default: 0.13, light. About 0.25 for radio. */
  refraction?: number
  /** The colour of what is seen. Null: none. Default: `'#51cf66'`. */
  visibleColor?: ColorRepresentation | null
  /** The colour of what is hidden. Null: none. Default: `'#ff6b6b'`. */
  hiddenColor?: ColorRepresentation | null
  /** Default: 0.45. */
  opacity?: number
}

/** @internal */
export const VIEWSHED_DEFAULTS: Required<ViewshedSettings> = {
  observer: null,
  observerHeightMeters: 1.7,
  targetHeightMeters: 0,
  radiusMeters: 5000,
  resolution: 256,
  refraction: DEFAULT_REFRACTION,
  visibleColor: '#51cf66',
  hiddenColor: '#ff6b6b',
  opacity: 0.45,
}

const LOOK_SETTINGS = new Set(['visibleColor', 'hiddenColor', 'opacity'])

/** An sRGB colour as bytes with its alpha; clear for none. */
const colorBytes = (color: ColorRepresentation | null): [number, number, number, number] => {
  if (color === null) return [0, 0, 0, 0]

  const hex = new Color(color).getHex()

  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255]
}

/**
 * What can be seen from a place, painted on the terrain: a view point, a watchtower, an antenna. It follows the observer
 * as it moves, spread over frames, and sharpens as terrain loads. Its state holds the share and the area in view. A
 * plugin: install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Viewshed } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const viewshed = new Viewshed({ observerHeightMeters: 30, radiusMeters: 8000 })
 *
 * earth.addPlugin(viewshed)
 * earth.addEventListener('click', ({ geographic }) => {
 *   if (position !== null) viewshed.setSettings({ observer: position })
 * })
 * viewshed.subscribe(({ result }) => console.log(result?.visibleShare))
 * ```
 */
export class Viewshed extends GridAnalysis<ViewshedResult> {
  readonly settings: Required<ViewshedSettings> = { ...VIEWSHED_DEFAULTS }

  constructor({ name = 'viewshed', ...settings }: ViewshedSettings & { name?: string } = {}) {
    super(name)
    this.setSettings(settings)
  }

  /** Changes some settings; the others stay. Colours and opacity alone work nothing out again. */
  setSettings(settings: ViewshedSettings): void {
    const changed = Object.entries(settings).filter(([key, value]) => value !== undefined && value !== this.settings[key as keyof ViewshedSettings])

    if (changed.length === 0) return

    Object.assign(this.settings, Object.fromEntries(changed))
    this.raster.opacity.value = this.settings.opacity
    if (changed.every(([key]) => LOOK_SETTINGS.has(key))) this.repaint()
    else this.restart()
  }

  protected readArea(): AnalysisArea | null {
    const { observer, radiusMeters, resolution } = this.settings

    return observer === null ? null : { center: observer, radiusMeters, resolution }
  }

  protected analyse(grid: ElevationGrid): Generator<number, ViewshedResult> | null {
    const { observer, observerHeightMeters, targetHeightMeters, radiusMeters, refraction } = this.settings

    if (observer === null || grid.heightAt(observer[0], observer[1]) === null) return null

    return viewshedSteps(grid, { observer, observerHeightMeters, targetHeightMeters, radiusMeters, refraction })
  }

  protected paint(_grid: ElevationGrid, { cells }: ViewshedResult, pixels: Uint8Array): void {
    const visible = colorBytes(this.settings.visibleColor)
    const hidden = colorBytes(this.settings.hiddenColor)

    for (let index = 0; index < cells.length; index++) {
      if (cells[index] !== VIEWSHED_UNKNOWN) pixels.set(cells[index] === VIEWSHED_VISIBLE ? visible : hidden, index * 4)
    }
  }
}
