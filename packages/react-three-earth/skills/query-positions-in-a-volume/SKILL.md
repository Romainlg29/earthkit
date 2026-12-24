---
name: query-positions-in-a-volume
description: >
  Use when an earthkit app must find which positions lie in a region or volume, fast and for many positions at once: aircraft over a
  country between two heights, points within a radius, objects in an airspace or geofence, which sector each one is in. Covers
  `@earthkit/globe/query`: queryVolume, PositionGrid, VolumeTest, and box, sphere and GeoJSON polygon volumes.
metadata:
  purpose: 'Documents @earthkit/globe/query: searching typed arrays of positions in a box, a sphere or a polygon between two heights, one volume or many.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/query/queryVolume.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/query/polygonTest.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/query/PositionGrid.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/query/VolumeTest.ts'
---

# Query positions in a volume

`@earthkit/globe/query` searches positions the app holds itself, up to millions. It needs no `Earth` and draws nothing, so it
runs in a worker or in Node too. For objects drawn by `@earthkit/tracks`, use `tracks.queryVolume(volume)` and
`tracks.queryVolumes(volumes)`: they take the same volumes and work out where each object is at the clock's time.

## Setup

Positions are one typed array per coordinate (`PositionColumns`), `Float64Array` or `Float32Array`. Longitudes go from -180 to 180 or from
0 to 360, and heights are in metres. In arrays longer than what they hold, `count` says how many positions to search:

```ts
import type { PositionColumns } from '@earthkit/globe/query'

const CAPACITY = 100_000

export const positions = {
  longitudesDegrees: new Float64Array(CAPACITY),
  latitudesDegrees: new Float64Array(CAPACITY),
  heightsMeters: new Float64Array(CAPACITY),
  count: 0,
} satisfies PositionColumns
/** For the results of the queries. */
export const found = new Uint32Array(CAPACITY)

export const add = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): void => {
  const index = positions.count++

  positions.longitudesDegrees[index] = longitudeDegrees
  positions.latitudesDegrees[index] = latitudeDegrees
  positions.heightsMeters[index] = heightMeters
}
```

`queryVolume` writes the indices of those in the volume, in order,
into an array as long as the positions, and returns how many:

```ts
import { queryVolume, type PositionColumns } from '@earthkit/globe/query'

const france = { westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51 }

export const countCruisingOverFrance = (positions: PositionColumns, found: Uint32Array): number =>
  queryVolume({ ...france, minimumHeightMeters: 8000 }, positions, found)
```

It tests every position, so there is no index to update as they move: some 0.3 ms per 100,000 positions for a box on the machine
it was measured on. A position with a NaN is in no volume.

## Core Patterns

### The volumes

| Volume | Is |
|---|---|
| `{ westDegrees, southDegrees, eastDegrees, northDegrees }` | A longitude-latitude box. West greater than east crosses the antimeridian |
| `{ center: [longitude, latitude, height], radiusMeters }` | A sphere, its radius in a straight line |
| `{ polygon }` | A GeoJSON `Polygon` or `MultiPolygon` geometry, such as an airspace. Holes are outside |

A box and a polygon also take `minimumHeightMeters` and `maximumHeightMeters`.

A polygon's sides run straight in longitude and latitude, not along great circles, and the short way round: put points along a side of
more than 180° (a four-cornered box from -180 to 180 needs none; in one with points along it, put them on both long sides).

```ts
import { queryVolume, type PolygonGeometry, type PositionColumns } from '@earthkit/globe/query'

export const findInAirspace = (positions: PositionColumns, polygon: PolygonGeometry, found: Uint32Array): Uint32Array =>
  found.subarray(0, queryVolume({ polygon, minimumHeightMeters: 3000, maximumHeightMeters: 6000 }, positions, found))
```

### Many volumes at once

A `PositionGrid` sorts the positions into cells first, to know which sector each aircraft is in or watch hundreds of geofences. It
pays from about 6 volumes per update of the positions (a dozen with 10,000 positions, ninety with 1000); below that `queryVolume`
is faster:

```ts
import { PositionGrid, type GeographicVolume, type PositionColumns } from '@earthkit/globe/query'

const grid = new PositionGrid({ cellDegrees: 2 })

export const countPerSector = (positions: PositionColumns, sectors: GeographicVolume[], found: Uint32Array): number[] => {
  grid.update(positions)

  return sectors.map(sector => grid.query(sector, found))
}
```

In the repository, `pnpm --filter @earthkit/globe bench` measures one against the other.

### Positions that are not in typed arrays

A `VolumeTest` tests one position at a time:

```ts
import { VolumeTest, type GeographicVolume } from '@earthkit/globe/query'

interface Ship {
  longitudeDegrees: number
  latitudeDegrees: number
}

const test = new VolumeTest()

export const keepInside = (ships: Ship[], volume: GeographicVolume): Ship[] => {
  test.set(volume)

  return ships.filter(ship => test.contains(ship.longitudeDegrees, ship.latitudeDegrees, 0))
}
```

## Common Mistakes

- **Expecting ids.** `queryVolume` and `PositionGrid.query` give indices into the arrays: keep the ids in an array of the same order.
- **Reading all of `found`.** Only the first `count` values belong to this query, the rest is left from before.
- **Not calling `grid.update` after the positions change.** The grid then looks in the cells where they were.
- **Mixing height references.** The heights of the positions and of the volume must be measured from the same surface (the ellipsoid or
  the ground). With heights above the ground, a sphere measures as if the terrain were flat.
- **Using it for map features.** Buildings, labels and roads are found with `query-features-and-layer-events`.

## Completion

The types check, positions just inside and just outside a limit give what the app expects, and a region across the antimeridian finds
those on both sides.
