import type { Position } from 'geojson'

import { distanceMeters as distanceBetween } from '../../src/geometry/positions.js'

/** The geodesic distance between two positions, in meters, ignoring any altitude. */
export const distanceMeters = (from: Position, to: Position): number => distanceBetween([from[0]!, from[1]!], [to[0]!, to[1]!])

/** The longitude and latitude the draw tests build around (near Lausanne). */
export const CENTER: [number, number] = [6.6, 46.45]
