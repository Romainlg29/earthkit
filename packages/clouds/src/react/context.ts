import { createContext } from 'react'

import type { Clouds } from '../Clouds.js'

/** The `Clouds` of the nearest `<Clouds>`, for its parts and sources. */
export const CloudsContext = createContext<Clouds | null>(null)
