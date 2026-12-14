import type { Anchor, Earth as EarthImpl } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'
import { ScatterDensityMap, type Scatter as ScatterImpl } from '@earthkit/scatter'
import { useEffect, useMemo, useState } from 'react'

import { rasterBasemapStyle } from './data'
import { LANDUSE, MASK, createMaskUrl, createModel } from './scatterData'

/**
 * The land use is a source of the style from the start, so turning on map features finds it loaded; its layer shows
 * the forests faintly only then (a hidden layer still loads the source).
 */
export const useLanduseStyle = (fromFeatures: boolean): StyleSpecification =>
  useMemo((): StyleSpecification => {
    const base = rasterBasemapStyle()

    return {
      ...base,
      sources: { ...base.sources, landuse: { type: 'geojson', data: LANDUSE } },
      layers: [
        ...base.layers,
        {
          id: 'landuse',
          type: 'fill',
          source: 'landuse',
          layout: { visibility: fromFeatures ? 'visible' : 'none' },
          paint: { 'fill-color': ['match', ['get', 'landuse'], 'forest', '#2f7d32', '#d9b44a'], 'fill-opacity': 0.25 },
        },
      ],
    }
  }, [fromFeatures])

/**
 * One map shared by both kinds of trees, so the image is decoded once (a <ScatterDensitySource> inside each would read it
 * twice). Left to the garbage collector: it holds no fetch once the image is read.
 */
export const useDensityMap = (fromMap: boolean): ScatterDensityMap | null => {
  const [densityMap, setDensityMap] = useState<ScatterDensityMap | null>(null)

  useEffect(() => {
    if (!fromMap) return setDensityMap(null)

    let current = true

    createMaskUrl().then(
      url => current && setDensityMap(new ScatterDensityMap({ url, bounds: MASK })),
      (error: unknown) => console.error('Scatter example: could not paint the forest mask', error),
    )

    return () => void (current = false)
  }, [fromMap])

  return densityMap
}

/** The app's own model, anchored while "On a model" is on; the scatters take it as their `surface`. */
export const useTerraceModel = (earth: EarthImpl | null, onModel: boolean): Anchor | null => {
  const [model, setModel] = useState<Anchor | null>(null)

  useEffect(() => {
    if (earth === null || !onModel) return

    const anchor = createModel(earth)

    earth.add(anchor)
    setModel(anchor)

    return () => {
      setModel(null)
      earth.remove(anchor)
      anchor.dispose()
    }
  }, [earth, onModel])

  useEffect(() => {
    window.scatterModel = model
  }, [model])

  return model
}

/** The browser checks read and drive the scatters and the example's data. */
export const useScatterWindow = (conifers: ScatterImpl | null, broadleaves: ScatterImpl | null, rocks: ScatterImpl | null): void => {
  useEffect(() => {
    window.scatterMask = MASK
    window.scatterLanduse = LANDUSE
    window.scatters = Object.fromEntries(Object.entries({ conifers, broadleaves, rocks }).filter(([, scatter]) => scatter !== null)) as Record<
      string,
      ScatterImpl
    >
  }, [conifers, broadleaves, rocks])
}
