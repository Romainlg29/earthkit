import { createContext } from 'react'

import type { Scatter } from '../Scatter.js'

/** The `Scatter` of the nearest `<Scatter>`, for its parts and sources. */
export const ScatterContext = createContext<Scatter | null>(null)
