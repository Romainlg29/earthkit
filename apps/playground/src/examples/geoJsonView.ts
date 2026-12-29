import type { GeoJsonResult } from '@earthkit/formats/geojson'
import { geographicBoundsOf, type Earth, type GeographicBounds } from '@earthkit/globe'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { MathUtils } from 'three'

// A null or empty shape still counts towards the work done this frame.
const positions = function* (part: unknown): Generator<Position | null> {
  if (part === null || (Array.isArray(part) && part.length === 0)) yield null
  else if (Array.isArray(part)) {
    if (typeof part[0] === 'number') yield part as Position
    else for (const child of part) yield* positions(child)
  } else {
    const geometry = part as Geometry

    yield* positions(geometry.type === 'GeometryCollection' ? geometry.geometries : geometry.coordinates)
  }
}

// Keep the extremes of each degree of longitude. The largest gap between them frames the data across
// the antimeridian too. If the gap could be inside one degree, show the whole world.
const boundsOf = (ranges: [number, number][], south: number, north: number) => {
  const limits: Position[] = []

  for (const [west, east] of ranges) {
    if (west !== Infinity) limits.push([west, south], [east, north])
  }

  const bounds = geographicBoundsOf(limits)

  if (bounds === null) return null

  if (MathUtils.euclideanModulo(bounds.eastDegrees - bounds.westDegrees, 360) > 359) return { ...bounds, westDegrees: -180, eastDegrees: 180 }

  return bounds
}

export const prepareFileView = async ({ data, warnings }: GeoJsonResult, signal: AbortSignal) => {
  const ranges = Array.from({ length: 360 }, (): [number, number] => [Infinity, -Infinity])
  const filtered: Feature[] | undefined = warnings.length > 0 ? [] : undefined
  let south = Infinity
  let north = -Infinity
  let count = 0
  let start = performance.now()

  for (const feature of data.features) {
    if (feature.geometry !== null) filtered?.push(feature as Feature)

    for (const position of positions(feature.geometry)) {
      if (position !== null) {
        const longitude = MathUtils.euclideanModulo(position[0]! + 180, 360) - 180
        const range = ranges[Math.floor(longitude) + 180]!

        range[0] = Math.min(range[0], longitude)
        range[1] = Math.max(range[1], longitude)
        south = Math.min(south, position[1]!)
        north = Math.max(north, position[1]!)
      }

      if (++count % 512 !== 0 || performance.now() - start < 3) continue

      await new Promise<number>(resolve => {
        requestAnimationFrame(resolve)
      })
      signal.throwIfAborted()
      start = performance.now()
    }
  }

  const visible: FeatureCollection = { type: 'FeatureCollection', features: filtered ?? (data.features as Feature[]) }

  return { data, visible, bounds: boundsOf(ranges, south, north) }
}

// Leave space for the example sidebar. On a phone it covers the lower part of the map instead.
const filePadding = ({ viewportWidthPixels: width, viewportHeightPixels: height }: Earth['camera']) => {
  const gap = Math.min(60, width / 6, height / 6)

  return width > 600
    ? { leftPixels: 352 + gap, rightPixels: gap, topPixels: gap, bottomPixels: gap * 1.5 }
    : { leftPixels: gap, rightPixels: gap, topPixels: gap, bottomPixels: height / 2 }
}

export const frameFile = (earth: Earth, bounds: GeographicBounds) => {
  const { camera } = earth
  const frame = () => {
    if (!camera.ready || earth.view.transitioning) return

    earth.removeEventListener('update', frame)
    const view = camera.cameraForBounds(bounds, { paddingPixels: filePadding(camera), maximumZoom: 15 })

    if (view?.center === undefined) return

    // Fit on the map plane. A flight that follows coarse terrain can end too close when finer tiles arrive.
    const [longitude, latitude] = view.center

    void camera.flyTo({ ...view, center: [longitude, latitude, 0] })
  }

  earth.addEventListener('update', frame)
  frame()

  return () => earth.removeEventListener('update', frame)
}
