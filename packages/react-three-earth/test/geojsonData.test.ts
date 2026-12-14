import type { Feature } from 'geojson'
import { describe, expect, it } from 'vitest'

import { applyGeoJsonDiff, featureRectangles, geoJsonBounds } from '../src/vector/worker/geoJsonData.js'
import type { MercatorRectangle } from '../src/vector/worker/rectangles.js'
import { tileOverlapsWithMargin } from '../src/vector/worker/rectangles.js'
import { point, route, square } from './helpers/geojsonFixtures.js'

describe('GeoJSON data helpers, applying diffs', () => {
  it('applies a diff in MapLibre order: removeAll, remove, add, update', () => {
    const features = [point(1, 0, 0, { name: 'a' }), point(2, 1, 1, { name: 'b', speed: 3 })]
    const applied = applyGeoJsonDiff(
      features,
      {
        remove: [1],
        add: [point(3, 2, 2)],
        update: [
          { id: 2, newGeometry: { type: 'Point', coordinates: [5, 5] }, removeProperties: ['speed'], addOrUpdateProperties: [{ key: 'name', value: 'c' }] },
        ],
      },
      undefined,
      'test',
    )

    expect(applied.features.map(feature => feature.id)).toEqual([2, 3])
    expect(applied.features[0]!.properties).toEqual({ name: 'c' })
    expect((applied.features[0]!.geometry as { coordinates: number[] }).coordinates).toEqual([5, 5])
    expect(applied.before.map(feature => feature.id)).toEqual([1, 2])
    expect(applied.after.map(feature => feature.id)).toEqual([3, 2])
    // The input is not changed
    expect(features[1]!.properties).toEqual({ name: 'b', speed: 3 })
  })

  it('removes a very large list of features at once', () => {
    const features = Array.from({ length: 200_000 }, (_value, index) => point(index, 0, 0))
    const applied = applyGeoJsonDiff(features, { removeAll: true, add: [point('new', 1, 1)] }, undefined, 'test')

    expect(applied.before).toHaveLength(200_000)
    expect(applied.features.map(feature => feature.id)).toEqual(['new'])
  })

  it('chains diffs through the id index of the previous result without changing earlier lists', () => {
    const first = applyGeoJsonDiff([point(1, 0, 0)], { add: [point(2, 1, 1)] }, undefined, 'points').features
    const second = applyGeoJsonDiff(first, { remove: [1] }, undefined, 'points').features

    expect(first.map(feature => feature.id)).toEqual([1, 2])
    expect(second.map(feature => feature.id)).toEqual([2])
    // The first list's index went to the second diff: a diff on the first list again starts from its own features
    expect(applyGeoJsonDiff(first, { remove: [2] }, undefined, 'points').features.map(feature => feature.id)).toEqual([1])
    expect(applyGeoJsonDiff(second, { add: [point(3, 2, 2)] }, undefined, 'points').features.map(feature => feature.id)).toEqual([2, 3])
    // A list changed in place is indexed again
    const third = applyGeoJsonDiff([point(1, 0, 0)], { add: [point(2, 1, 1)] }, undefined, 'points').features

    third.push(point(4, 3, 3))
    expect(applyGeoJsonDiff(third, { remove: [1] }, undefined, 'points').features.map(feature => feature.id)).toEqual([2, 4])
  })

  it('matches features by the promoted property and states the fix for a missing id', () => {
    const features = [point('x', 0, 0, { code: 'A' })]

    expect(applyGeoJsonDiff(features, { remove: ['A'] }, 'code', 'test').features).toEqual([])
    expect(() => applyGeoJsonDiff([{ ...square, id: undefined }], { remove: [1] }, undefined, 'parks')).toThrow(/give every feature an `id`/)
    expect(() => applyGeoJsonDiff(features, { update: [{ id: 'nope' }] }, undefined, 'test')).toThrow(/no feature with id "nope"/)
  })
})

describe('GeoJSON data helpers, bounds and changed areas', () => {
  it('bounds features, and splits rectangles at the antimeridian', () => {
    expect(geoJsonBounds([square, route])).toEqual([-100, -20, 100, 20])
    const crossing: Feature = {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [170, 0],
          [190, 0],
        ],
      },
      properties: {},
    }
    const rectangles = featureRectangles([crossing])

    expect(rectangles).toHaveLength(2)
    expect(rectangles[0]!.maximumX).toBe(1)
    expect(rectangles[1]!.minimumX).toBe(0)
  })

  it('widens tiles by their buffer when matching changed areas, across the antimeridian too', () => {
    // A point just east of tile (1, 0, 1)'s west edge (x = 0.5) matches tile (0, 0, 1) only with a margin
    const area: MercatorRectangle[] = [{ minimumX: 0.501, minimumY: 0.75, maximumX: 0.501, maximumY: 0.75 }]

    expect(tileOverlapsWithMargin({ x: 0, y: 0, z: 1 }, area, 0)).toBe(false)
    expect(tileOverlapsWithMargin({ x: 0, y: 0, z: 1 }, area, 0.25)).toBe(true)
    const nearAntimeridian: MercatorRectangle[] = [{ minimumX: 0.999, minimumY: 0.75, maximumX: 1, maximumY: 0.751 }]

    expect(tileOverlapsWithMargin({ x: 0, y: 0, z: 1 }, nearAntimeridian, 0.25)).toBe(true)
  })
})
