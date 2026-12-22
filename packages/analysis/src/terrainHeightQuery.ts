import type { Earth } from '@earthkit/globe'

import type { HeightQuery } from './ElevationGrid.js'

const DEGREES = Math.PI / 180

/**
 * The heights of the terrain on the screen, as a `HeightQuery`: true heights, whatever the terrain's `exaggeration`, at the
 * level of detail loaded; null where no tile is in view. For the finest detail, bring the camera down to the area first.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { createTerrainHeightQuery } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const heightAt = createTerrainHeightQuery(earth)
 * console.log(heightAt(6.86, 45.83)) // about 4800, or null
 * ```
 */
export const createTerrainHeightQuery =
  (earth: Earth): HeightQuery =>
  (longitudeDegrees, latitudeDegrees) => {
    const { terrain } = earth

    if (terrain === null || terrain.exaggeration === 0) return null

    const height = terrain.sampleElevation(longitudeDegrees * DEGREES, latitudeDegrees * DEGREES)

    return height === null ? null : height / terrain.exaggeration
  }
