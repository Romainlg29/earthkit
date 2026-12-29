---
name: read-write-geojson
description: >
  Use when a user drops a local GeoJSON file, converts newline-delimited GeoJSON (NDJSON, JSON Lines or RFC 8142),
  needs features to edit or measure, or downloads features from Draw. Covers the display-only object URL,
  streaming reads, workers, cancellation, coordinate systems, heights, warnings and Blob exports.
metadata:
  purpose: 'Read and write local GeoJSON and newline-delimited GeoJSON with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/geojson.ts'
  - 'Romainlg29/earthkit:packages/formats/src/parseGeoJson.ts'
  - 'Romainlg29/earthkit:packages/formats/src/readMessages.ts'
  - 'Romainlg29/earthkit:packages/formats/src/largeMessage.ts'
  - 'Romainlg29/earthkit:packages/formats/src/validate.ts'
  - 'Romainlg29/earthkit:packages/formats/src/writeGeoJson.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/GeoJsonSource.ts'
  - 'Romainlg29/earthkit:apps/playground/src/examples/GeoJsonFilesExample.tsx'
requires:
  - '@earthkit/globe#map-styles'
---

# Read and write GeoJSON

## Setup

```sh
pnpm add -E @earthkit/formats
```

Import `@earthkit/formats/geojson` in a browser. It works without a map. A `File` from a drop or file input is already a `Blob`.

## Core Patterns

### Display a plain file without keeping the features on the page

For a single WGS 84 GeoJSON object and a map that only displays it, `GeoJsonSource` can load the file in the
globe's vector tile worker. Pass an object URL directly. You can skip the formats package for this case.

```ts
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = (file: File, host: Parameters<GeoJsonSource['addTo']>[0]) => {
  const url = URL.createObjectURL(file)
  const source = new GeoJsonSource({ id: 'survey', data: url })

  source.addTo(host)

  return () => {
    source.remove()
    URL.revokeObjectURL(url)
  }
}
```

Draw one or more style layers with source `survey`. See `@earthkit/globe#map-styles`. Keep the URL alive for
as long as the source can load or reload. Run the returned cleanup after removing the layers. In React, give
`<GeoJsonSource>` the same URL as `data` and revoke it on teardown.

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

- Pass `visible` to `GeoJsonSource` and keep `data` for export. GeoJSON has no named layers, so `layers` is empty.
  A lone geometry or Feature becomes a FeatureCollection. Features without a geometry remain in `data`, with one
  warning giving the count. Missing geometry and properties become `null`.
- The UTF-8 reader recognises content regardless of extension. It accepts a byte order mark, Windows line endings,
  blank lines and the RFC 8142 record separator. A malformed record throws with its starting line. Invalid UTF-8
  reports the line containing the invalid bytes. Combining collections gives a warning and discards their individual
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
By default, files up to 2 KiB stay on the page to avoid worker startup. A supplied factory runs for any size.
For larger files the default reader starts a dedicated worker that stops on success, cancellation or failure.
It streams one feature at a time and sends pieces to the page,
waiting for each to arrive. Allow memory for the complete result on the page. The reader needs space for
the largest feature, collection metadata and the current buffer supplied by the Blob stream. A browser may
supply much more than the reader decodes in one pass.

By default the bundler follows `new Worker(new URL(…, import.meta.url))`. For another bundler, have it emit
`@earthkit/formats/geojson-worker.js` with its imports and pass a factory for a **fresh module worker** per read.

```ts
import { readGeoJson } from '@earthkit/formats/geojson'

export const importFile = (file: File, workerUrl: URL) =>
  readGeoJson(file, { createWorker: () => new Worker(workerUrl, { type: 'module' }) })
```

Use `{ createWorker: null }` to parse locally when a worker is unavailable. Local mode yields between pieces.
Joining, parsing and checking a single large feature or the collection metadata can still interrupt interaction.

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

The display shortcut requires one GeoJSON object. For a sequence, use `readGeoJson` first.

### Losing invalid coordinates

Use finite numbers throughout the data. A non-finite value such as an unknown height would turn into `null`
under ordinary JSON serialisation, so the writer rejects it. Omit an unknown height.

### Treating properties as markup

The reader preserves properties as data. Use text content or escaped React children when displaying untrusted
labels and descriptions.

## Completion

- Display-only files use an object URL with cleanup. Apps that need the features handle warnings and errors.
- Coordinates are longitude first, heights have the intended reference and the export opens in the target tool.
- Replacing or closing a file cancels outstanding work and releases any object URL.
