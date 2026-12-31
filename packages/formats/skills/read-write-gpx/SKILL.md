---
name: read-write-gpx
description: >
  Use when a user drops a GPX file from a watch, phone or GPS, shows its tracks, routes and waypoints on the map, plays a
  recorded track back with its times, or exports drawn points and lines as GPX. Covers times, sensor values, segments,
  elevations above sea level and warnings.
metadata:
  purpose: 'Read and write local GPX files with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/gpx.ts'
  - 'Romainlg29/earthkit:packages/formats/src/gpx-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/gpx/parseGpx.ts'
  - 'Romainlg29/earthkit:packages/formats/src/gpx/writeGpx.ts'
  - 'Romainlg29/earthkit:packages/formats/src/xml/XmlTokenizer.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read and write GPX

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readGpxTable` from `@earthkit/formats/gpx-table` (needs `@earthkit/globe`) |
| plays, edits or measures its tracks | `readGpx` from `@earthkit/formats/gpx` (works without a map) |

## Core Patterns

### Show a file on the map

```ts
import { readGpxTable } from '@earthkit/formats/gpx-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = async (file: File, signal: AbortSignal) => {
  const { data, warnings } = await readGpxTable(file, { signal })

  return { source: new GeoJsonSource({ id: 'walk', data }), warnings }
}
```

One source holds everything: give line layers and circle layers the source `walk`, and filter on `gpxType`
(`waypoint`, `route` or `track`) where they should differ.

### Use a track's times

Waypoints become points, routes lines, and tracks lines (`MultiLineString` with several segments). `name`, `cmt`, `desc`,
`src`, `sym`, `type`, `number` and the first `link` become properties. Numbers beside a track point, such as `speed`,
`course` or `hdop`, are kept like sensor values; a route point's names and descriptions are not kept.
A point without a valid position is left out and counted in a warning. Times and sensor values such as `hr` are in
`properties.coordinateProperties`, as arrays parallel to the coordinates (one per segment in a `MultiLineString`), with
`null` where a point has none.

```ts
import { readGpx } from '@earthkit/formats/gpx'

export const samplesOf = async (file: File) => {
  const { data } = await readGpx(file)
  const track = data.features.find(feature => feature.geometry?.type === 'LineString' && feature.properties?.gpxType === 'track')

  if (track?.geometry?.type !== 'LineString') return []

  const times = (track.properties?.coordinateProperties as { times?: (string | null)[] } | undefined)?.times ?? []

  return track.geometry.coordinates.map((position, index) => ({ position, timeMilliseconds: Date.parse(times[index] ?? '') }))
}
```

Points without a time give `NaN`: drop them before playing the track, for example with `@earthkit/tracks`.

### Heights

GPX elevations are usually metres above sea level, and earthkit's heights are above the WGS 84 ellipsoid. The two differ
by up to about 100 m, depending on the place. Pass `heightOffsetMeters` (the geoid's height there) when reading, and the
same value to `writeGpx` to get sea level elevations back. Or clamp the line to the ground, which ignores heights.

### Export

```ts
import { writeGpx } from '@earthkit/formats/gpx'
import type { Feature, FeatureCollection, Geometry } from 'geojson'

export const exportDrawing = (drawn: FeatureCollection<Geometry>) => {
  const open: Feature<Geometry>[] = drawn.features.filter(feature => !feature.geometry.type.endsWith('Polygon'))

  return writeGpx({ type: 'FeatureCollection', features: open })
}
```

Points become waypoints and lines tracks, or routes with `properties.gpxType: 'route'`. Only `name`, `cmt`, `desc`, `src`,
`link`, `sym` (waypoints), `number` (lines), `type`, heights and times are written; other properties are left out.
Times are ISO 8601 strings or `Date`s.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/gpx-worker.js`, or
`gpx-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Exporting polygons

GPX has no areas, so `writeGpx` refuses them. Leave them out, or give their outline as a line.

### Treating descriptions as markup

`desc` and `cmt` come from the file. Show them as text, never as HTML.

## Completion

- Warnings are shown to the user, and elevations have the intended reference.
- An export opens in the target device or program.
