import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import type { MapStyleSource, MapStyleSourceOptions } from '../core/sources.js'
import type { WindowLights } from '../vector/extrusions/windowLights.js'

/** What `<MapStyleSource>` hands its vanilla source besides its props: the stable functions it made. @internal */
export interface MapStyleSourceCallbacks {
  createWorker: MapStyleSourceOptions['createWorker']
  transformRequest: MapStyleSourceOptions['transformRequest']
  onStyleImageMissing: NonNullable<MapStyleSourceOptions['onStyleImageMissing']>
}

/** The vanilla source's options from the props, leaving out those not given and `windowLights` (`useWindowLights`). @internal */
export const mapStyleSourceOptions = (options: MapStyleSourceOptions, callbacks: MapStyleSourceCallbacks): MapStyleSourceOptions => {
  const {
    url,
    style,
    baseUrl,
    requestHeaders,
    localFontFamily,
    maximumZoom,
    attribution,
    protocols,
    spritePixelRatio,
    symbols,
    symbolFadeDurationSeconds,
    extrusions,
  } = options
  const { createWorker, transformRequest, onStyleImageMissing } = callbacks

  return {
    ...(url !== undefined ? { url } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(requestHeaders !== undefined ? { requestHeaders } : {}),
    ...(localFontFamily !== undefined ? { localFontFamily } : {}),
    ...(maximumZoom !== undefined ? { maximumZoom } : {}),
    ...(createWorker !== undefined ? { createWorker } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
    ...(transformRequest !== undefined ? { transformRequest } : {}),
    ...(protocols !== undefined ? { protocols } : {}),
    ...(spritePixelRatio !== undefined ? { spritePixelRatio } : {}),
    ...(symbols !== undefined ? { symbols } : {}),
    ...(symbolFadeDurationSeconds !== undefined ? { symbolFadeDurationSeconds } : {}),
    ...(extrusions !== undefined ? { extrusions } : {}),
    onStyleImageMissing,
  }
}

/**
 * Applies a new `url` or `style` with `setStyle` (diffed); when the first style never loaded, starts over with the new one.
 * @internal
 */
export const useStyleUpdates = (
  source: MapStyleSource,
  styleInput: MapStyleSourceOptions['style'] | string | undefined,
  setRetries: Dispatch<SetStateAction<number>>,
): void => {
  const applied = useRef<{ source: MapStyleSource; style: unknown } | null>(null)

  useEffect(() => {
    const previous = applied.current

    applied.current = { source, style: styleInput }
    if (previous === null || previous.source !== source || previous.style === styleInput || styleInput === undefined) return

    // The first style never loaded (a wrong URL, say): start over with the new one.
    if (source.getMapStyle().loadFailed) {
      setRetries(count => count + 1)

      return
    }

    source.setStyle(styleInput).catch((error: unknown) => {
      if (applied.current?.source !== source) return // a newer source took over meanwhile

      // The first style failed while this one waited for it: start over with this one.
      if (source.getMapStyle().loadFailed) {
        setRetries(count => count + 1)

        return
      }

      console.warn(`MapStyleSource: the new style could not be applied. ${(error as Error).message}`)
    })
  }, [source, styleInput, setRetries])
}

/**
 * Applies the `windowLights` prop in place, compared by value: an inline object sets nothing again.
 * @internal
 */
export const useWindowLights = (source: MapStyleSource, windowLights: MapStyleSourceOptions['windowLights']): void => {
  const lights = JSON.stringify(windowLights ?? false)

  useEffect(() => {
    source.setWindowLights(JSON.parse(lights) as boolean | Partial<WindowLights>)
  }, [source, lights])
}
