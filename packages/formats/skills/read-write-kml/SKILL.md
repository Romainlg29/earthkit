---
name: read-write-kml
description: >
  Use when a user drops a KML or KMZ file (Google Earth, My Maps), shows its placemarks on the map, keeps its folders and
  colours, or exports features as KML or KMZ. Covers descriptions and their HTML, network links, altitudes above sea
  level, tracks and warnings.
metadata:
  purpose: 'Read and write local KML and KMZ files with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/kml.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/parseKml.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/placemark.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/geometry.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/styles.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/kmz.ts'
  - 'Romainlg29/earthkit:packages/formats/src/kml/writeKml.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read and write KML and KMZ

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readKmlTable` from `@earthkit/formats/kml-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readKml` from `@earthkit/formats/kml` (works without a map) |

Both take `.kml` and `.kmz`, told apart by content.

## Core Patterns

### Show a file on the map

```ts
import { readKmlTable } from '@earthkit/formats/kml-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = async (file: File, signal: AbortSignal) => {
  const { data, layers, warnings } = await readKmlTable(file, { signal })

  return { source: new GeoJsonSource({ id: 'places', data }), folders: layers, warnings }
}
```

### What becomes what

- Each placemark is a feature: `name`, `description`, `folder` (a path such as `Sites/North`), `time` or `begin` and `end`,
  and its `ExtendedData` as properties (numbers where a Schema says so, else strings).
- Colours and widths become `stroke`, `stroke-opacity`, `stroke-width`, `fill`, `fill-opacity` and `marker-color`. Read
  them in a style layer with `['coalesce', ['get', 'stroke'], '#3388ff']`. Icons are not loaded.
- A `MultiGeometry` of one kind becomes its Multi geometry; a mixed one becomes a feature per kind.
- A `gx:Track` becomes a line, its times in `properties.coordinateProperties.times`.
- Network links are never followed, and overlays and 3D models are left out. Each is counted in a warning.

### Heights

Only `absolute` altitudes are kept; clamped and relative ones are left out (with a warning when they are not zero), so
the shape lies on the ground. KML's are
metres above sea level: pass `heightOffsetMeters` (the geoid's height there) when reading, and the same to `writeKml`.

### Export

```ts
import { writeKml } from '@earthkit/formats/kml'
import type { FeatureCollection, Geometry } from 'geojson'

export const toGoogleEarth = (data: FeatureCollection<Geometry>) => writeKml(data, { compressed: true })
```

`compressed` writes a `.kmz`; without it, a `.kml`. Names, descriptions, times and colours go back to their elements and
other properties, `folder` among them, to data. A `description` is written as text; pass `descriptionHtml: true` for HTML.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/kml-worker.js`, or
`kml-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Showing a description as HTML

Descriptions come as plain text: show them as text. With `keepDescriptionHtml: true` they are the file's own HTML, which
must be sanitised before it reaches `innerHTML`.

### Expecting linked data

A file that only holds a `NetworkLink` gives no features. Open the linked file yourself if the app trusts it.

## Completion

- Warnings are shown to the user, and altitudes have the intended reference.
- An export opens in Google Earth or the target program.
