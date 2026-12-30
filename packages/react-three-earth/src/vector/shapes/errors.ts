import type { Feature } from 'geojson'

/** A feature as an error message names it: its index, and its id when it has one. */
export const describeFeature = (features: readonly Feature[], index: number): string => {
  const id = features[index]?.id

  return typeof id === 'string' || typeof id === 'number' ? `feature ${index} (id ${JSON.stringify(id)})` : `feature ${index}`
}
