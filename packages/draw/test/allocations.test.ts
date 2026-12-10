import type { LineString, MultiPolygon, Point, Polygon } from 'geojson'
import { describe, it } from 'vitest'

import { expectNoAllocations } from '../../react-three-earth/test/helpers/expectNoAllocations.js'
import { hitFeature, type HitTestInput } from '../src/editing.js'
import type { DrawFeature } from '../src/types.js'

const feature = <Geometry extends Point | LineString | Polygon | MultiPolygon>(geometry: Geometry): DrawFeature<Geometry> => ({
  type: 'Feature',
  id: 'f',
  properties: {},
  geometry,
})
const ring = (altitude?: number) =>
  [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ].map(position => (altitude === undefined ? position : [...position, altitude]))

/** A tap that misses (a hover over empty map, the common case): a hit returns its distance, a number the engine boxes on the heap. */
const input = (): HitTestInput => {
  const projected = { x: 0, y: 0 }

  return {
    ground: [50, 50],
    screen: { x: 500, y: 500 },
    tolerancePixels: 8,
    // Reuses one result, as an app's does on every pointer move.
    project: position => {
      projected.x = position[0]! * 10
      projected.y = position[1]! * 10

      return projected
    },
  }
}

describe('draw hit test allocates nothing', () => {
  const tap = input()
  const features: Array<[string, DrawFeature]> = [
    ['a point', feature({ type: 'Point', coordinates: [5, 5] })],
    [
      'a line',
      feature({
        type: 'LineString',
        coordinates: [
          [0, 0],
          [10, 10],
          [20, 0],
        ],
      }),
    ],
    [
      'a polygon on the ground',
      feature({
        type: 'Polygon',
        coordinates: [
          ring(),
          ring()
            .reverse()
            .map(position => [position[0]! / 2 + 2, position[1]! / 2 + 2]),
        ],
      }),
    ],
    ['a polygon at an altitude', feature({ type: 'Polygon', coordinates: [ring(100)] })],
    ['a multipolygon', feature({ type: 'MultiPolygon', coordinates: [[ring()], [ring()]] })],
  ]

  it.each(features)('%s', (_name, subject) => {
    expectNoAllocations(() => void hitFeature(subject, tap), 5_000)
  })
})
