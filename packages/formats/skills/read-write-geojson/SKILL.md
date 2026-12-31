---
name: read-write-geojson
description: >
  Use when a user drops a local GeoJSON file, converts newline-delimited GeoJSON (NDJSON, JSON Lines or RFC 8142),
  needs features to edit or measure, shows a large local file on the map as a binary ShapeTable, or downloads features
  from Draw. Covers streaming reads, tables, workers, cancellation, coordinate systems, heights, warnings and Blob exports.
metadata:
  purpose: 'Read and write local GeoJSON and newline-delimited GeoJSON with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/geojson.ts'
  - 'Romainlg29/earthkit:packages/formats/src/splitRecords.ts'
  - 'Romainlg29/earthkit:packages/formats/src/RecordReader.ts'
  - 'Romainlg29/earthkit:packages/formats/src/batchSender.ts'
  - 'Romainlg29/earthkit:packages/formats/src/geojson-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/buildTable.ts'
  - 'Romainlg29/earthkit:packages/formats/src/validate.ts'
  - 'Romainlg29/earthkit:packages/formats/src/writeGeoJson.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/GeoJsonSource.ts'
  - 'Romainlg29/earthkit:apps/playground/src/examples/GeoJsonFilesExample.tsx'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read and write GeoJSON

## Setup

```sh
pnpm add -E @earthkit/formats
```

A `File` from a drop or file input is already a `Blob`. Choose the reader by what the app does with the file:

| The app | Use |
| --- | --- |
| shows it on the map | `readGeoJsonTable` from `@earthkit/formats/geojson-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readGeoJson` from `@earthkit/formats/geojson` (works without a map) |

## Core Patterns

### Show a file on the map

`readGeoJsonTable` gives a `ShapeTable`, the map's binary format. A worker parses the file and builds the table, and its
arrays move to the page without a copy: the page parses nothing, and a table takes several times less memory than objects.

```ts
import { readGeoJsonTable } from '@earthkit/formats/geojson-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = async (file: File, host: Parameters<GeoJsonSource['addTo']>[0], signal: AbortSignal) => {
  const { data, warnings } = await readGeoJsonTable(file, { signal })
  const source = new GeoJsonSource({ id: 'survey', data })

  source.addTo(host)

  return { source, bounds: data.bounds, warnings }
}
```

- Draw it with one or more style layers with source `survey`. In React, pass the table to `<GeoJsonSource>` as `data`.
- `data.getFeature(row)` and `data.getProperty(row, name)` read single features. See `@earthkit/globe#shape-tables`.
- A table keeps ids, properties and heights. It leaves out `bbox` and other extra members, and rounds positions to 1 cm.
  Pass `precision: 'full'` to keep every digit: heights above about 16 km (satellites) and longitudes past ±214.7° need it.
- It refuses a GeometryCollection and positions of more than three numbers, naming the feature: use `readGeoJson` there.
- While it works, the worker holds the parsed features, several times the file's size. It ends with the read.

A plain GeoJSON file that the app never reads itself can also go to `GeoJsonSource` as `URL.createObjectURL(file)`. Keep
that URL until the source is removed, then revoke it. It gives no warnings and takes no line-delimited files.

### Get the features for editing, measurement or conversion

```ts
import { readGeoJson } from '@earthkit/formats/geojson'
import type { Feature } from 'geojson'

export const openSurvey = async (file: File, signal: AbortSignal) => {
  const { data, layers, warnings } = await readGeoJson(file, { signal })
  const features = data.features.filter((feature): feature is Feature => feature.geometry !== null)
  const visible = { type: 'FeatureCollection' as const, features }

  return { data, visible, layers, warnings }
}
```

- To show edited features, pass `visible` to `GeoJsonSource` and keep `data` for export. GeoJSON has no named layers, so `layers` is empty.
  A lone geometry or Feature becomes a FeatureCollection. Features without a geometry remain in `data`, with one
  warning giving the count; an empty geometry such as `"coordinates": []` counts too and stays as it is. Missing geometry
  and properties become `null`, and a null id is dropped.
- The UTF-8 reader recognises content regardless of extension. It accepts a byte order mark, Windows line endings,
  blank lines and the RFC 8142 record separator. An error names the line where the
  record or feature starts and, when a feature is wrong, its index in the whole file. Combining collections gives a warning and discards their individual
  metadata. Read each collection separately to keep it.
- The reader checks geometry types, coordinate nesting and finite ordinates. Check minimum line or ring lengths,
  ring closure, coordinate ranges and topology separately if the application needs those guarantees.
- Supply WGS 84 in longitude, latitude order. Files without `crs`, with CRS84 or with EPSG:4326 use this order.
  Reproject other systems first. For example, use `ogr2ogr -f GeoJSON -t_srs EPSG:4326 output.geojson input.geojson`
  for a file with its source system declared.
- Use string ids for exact identifiers such as `"9007199254740993"`. Reading and writing reject integer ids outside
  JavaScript's safe integer range. Other numbers, including properties and coordinates, have the usual JSON.parse precision.
- Features retain their properties, foreign members and heights. Earthkit uses metres above the WGS 84 ellipsoid.
  For heights relative to sea level, apply a vertical conversion in the app before using them as ellipsoid heights.
- Draw edits Point, LineString, Polygon and MultiPolygon. Split MultiPoint, MultiLineString and GeometryCollection
  before editing. See `@earthkit/draw#edit-geojson-sources`.

### Stop a read or change how the worker starts

```ts
import { readGeoJson } from '@earthkit/formats/geojson'

export const startRead = (file: File) => {
  const controller = new AbortController()
  const result = readGeoJson(file, { signal: controller.signal })

  return { result, cancel: () => controller.abort() }
}
```

Await `result` and handle its rejection. Calling `cancel()` rejects it with an `AbortError`.
By default, `readGeoJson` keeps files up to 2 KiB on the page to avoid worker startup. A supplied factory runs for any size.
For larger files a dedicated worker streams the file and cuts it into pieces of about 128 KB between features. The page
parses one piece per task, so it can paint in between, and at most four pieces wait at a time. `JSON.parse` cannot be
interrupted: a single feature of many megabytes, or a lone geometry, still holds the page while it parses. Both workers
stop on success, cancellation or failure.

By default the bundler follows `new Worker(new URL(…, import.meta.url))`. For another bundler, have it emit
`@earthkit/formats/geojson-worker.js` (`geojson-table-worker.js` for tables) with its imports and pass a factory for a **fresh module worker** per read.

```ts
import { readGeoJson } from '@earthkit/formats/geojson'

export const importFile = (file: File, workerUrl: URL) =>
  readGeoJson(file, { createWorker: () => new Worker(workerUrl, { type: 'module' }) })
```

Use `{ createWorker: null }` to do all the work on the page when a worker is unavailable. It pauses between pieces too, but
building a table there holds the page.

### Download a collection

```ts
import { writeGeoJson } from '@earthkit/formats/geojson'
import type { Draw } from '@earthkit/draw'

export const exportDrawing = async (draw: Draw, link: HTMLAnchorElement, signal: AbortSignal) => {
  const blob = await writeGeoJson(draw.getFeatures(), { signal })
  const url = URL.createObjectURL(blob)

  link.download = 'drawing.geojson'
  link.href = url

  return () => URL.revokeObjectURL(url)
}
```

Call the returned cleanup when the link is removed or replaced. For one Feature per line, pass
`{ newlineDelimited: true, signal }` and name the file `drawing.ndjson`. Only a plain GeoJSON export retains
collection-level metadata such as `bbox`. Both formats keep the features' own members and use UTF-8.
Both writers check the CRS on collections, features and geometries, including nested geometries. A property
called `crs` inside `properties` remains ordinary user data. The writer builds Blob parts over multiple tasks.
Leave the input unchanged until the promise settles.

## Common Mistakes

### Sending a line sequence directly to the map

An object URL requires one GeoJSON object. For a sequence, use `readGeoJsonTable`.

### Reading objects only to show them

`readGeoJson` builds an object per feature on the page, which the map then copies to its worker. Use `readGeoJsonTable`.

### Losing invalid coordinates

Use finite numbers throughout the data. A non-finite value such as an unknown height would turn into `null`
under ordinary JSON serialisation, so the writer rejects it. Omit an unknown height.

### Treating properties as markup

The reader preserves properties as data. Use text content or escaped React children when displaying untrusted
labels and descriptions.

## Completion

- Files that are only shown are read as a table. The app handles warnings and errors.
- Coordinates are longitude first, heights have the intended reference and the export opens in the target tool.
- Replacing or closing a file cancels outstanding work and releases any object URL.
