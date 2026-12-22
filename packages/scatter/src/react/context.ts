import { createContext } from 'react'

import type { Scatter } from '../Scatter.js'
import type { ScatterDensitySampler } from '../scatterTypes.js'

/** The `Scatter` of the nearest `<Scatter>`, for its parts and sources. */
export const ScatterContext = createContext<Scatter | null>(null)

/** What a source of densities (`<ScatterDensitySource>`, `<ScatterFeatureSource>`) feeds: the nearest `<Scatter>` or `<Grass>`. */
export interface DensityMapHost {
  readonly densityMap: ScatterDensitySampler | null
  setDensityMap(densityMap: ScatterDensitySampler | null): void
}

/** The nearest `<Scatter>` or `<Grass>`, for the sources of densities inside it. */
export const DensityMapContext = createContext<DensityMapHost | null>(null)
