import type { FlowMapPlace } from './FlowMapLevel.js'
import type { InlandWaterFeature, InlandWaterSource } from './inlandWaterFeatures.js'

const TO_DEGREES = 180 / Math.PI
const DEFAULT_MAXIMUM_ZOOM = 14
/** How long a reading may wait (for the style, for an `Imagery` layer), in milliseconds. */
const READ_TIMEOUT_MILLISECONDS = 15_000

/** The deepest zoom whose tiles cover the place about four a side. */
const zoomFor = (place: FlowMapPlace, maximumZoom: number): number => {
  return Math.min(Math.max(Math.floor(Math.log2((Math.PI * 4) / place.halfLongitude)), 0), maximumZoom)
}

/** A promise, or a rejection once the time is up or `signal` aborts. */
const settleWithin = async <Result>(promise: Promise<Result>, signal: AbortSignal, sourceId: string): Promise<Result> => {
  let reject!: (reason: Error) => void
  const given = new Promise<never>((_resolve, fail) => {
    reject = fail
  })
  const timer = setTimeout(
    () => reject(new Error(`no answer from "${sourceId}"; put its MapStyleSource in an <Imagery> (its worker reads the tiles) and check that its style loads`)),
    READ_TIMEOUT_MILLISECONDS,
  )
  const onAbort = () => reject(new Error('the water changed'))

  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([promise, given])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * The water's polygons and lines a map style's source holds around a place.
 *
 * @internal
 */
export const readInlandWaterSource = async (source: InlandWaterSource, place: FlowMapPlace, signal: AbortSignal): Promise<readonly InlandWaterFeature[]> => {
  const { mapStyleSource, sourceId, waterLayer = 'water', flowLayer = 'waterway', waterFilter, flowFilter, maximumZoom = DEFAULT_MAXIMUM_ZOOM } = source
  const bounds = {
    westDegrees: (place.longitude - place.halfLongitude) * TO_DEGREES,
    southDegrees: (place.latitude - place.halfLatitude) * TO_DEGREES,
    eastDegrees: (place.longitude + place.halfLongitude) * TO_DEGREES,
    northDegrees: (place.latitude + place.halfLatitude) * TO_DEGREES,
  }
  const read = (sourceLayer: string | null, filter: unknown) => {
    if (sourceLayer === null) return []

    return mapStyleSource.querySourceFeatures(sourceId, { sourceLayer, bounds, zoom: zoomFor(place, maximumZoom), ...(filter === undefined ? {} : { filter }) })
  }
  const [water, flow] = await settleWithin(Promise.all([read(waterLayer, waterFilter), read(flowLayer, flowFilter)]), signal, sourceId)

  return [...water, ...flow] as InlandWaterFeature[]
}
