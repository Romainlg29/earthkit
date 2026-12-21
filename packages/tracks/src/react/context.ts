import { createContext } from 'react'

import type { Tracks } from '../Tracks.js'

/** The `Tracks` of the nearest `<Tracks>`, for the objects in it. */
export const TracksContext = createContext<Tracks | null>(null)
