---
name: read-geoparquet
description: >
  Use when a user drops a GeoParquet (.parquet) file, or an app shows a large vector dataset from one as a binary
  ShapeTable or reads its features. Covers column and area selection, codecs, coordinate systems and warnings.
metadata:
  purpose: 'Read local GeoParquet files with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/geoparquet.ts'
  - 'Romainlg29/earthkit:packages/formats/src/geoparquet-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/parquet/parseGeoParquet.ts'
  - 'Romainlg29/earthkit:packages/formats/src/parquet/geoMetadata.ts'
  - 'Romainlg29/earthkit:packages/formats/src/parquet/compressors.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read GeoParquet

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readGeoParquetTable` from `@earthkit/formats/geoparquet-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readGeoParquet` from `@earthkit/formats/geoparquet` (works without a map) |

## Core Patterns

### Read only what the map needs

GeoParquet files are often huge. Name the columns the style uses, and the area:

```ts
import { readGeoParquetTable } from '@earthkit/formats/geoparquet-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showArea = async (file: File, signal: AbortSignal) => {
  const { data, warnings } = await readGeoParquetTable(file, { columns: ['height'], bounds: [2.2, 48.8, 2.5, 48.9], signal })

  return { source: new GeoJsonSource({ id: 'buildings', data }), warnings }
}
```

Only the named columns are read. With `bounds`, a file that has a `bbox` covering column (GDAL and Overture write one)
is read only in the row groups near the area; other files are read whole and filtered.

### Files in a map grid

Longitude and latitude (CRS84, WGS 84 and datums within a few meters of it) and Web Mercator are built in. Other grids
need a converter. proj4 reads the file's PROJJSON:

```ts no-check
import proj4 from 'proj4'
import { readGeoParquet } from '@earthkit/formats/geoparquet'

export const readAnyGrid = (file: File) => readGeoParquet(file, { projection: ({ definition }) => proj4(definition as string) })
```

### What becomes what

- Columns become properties. Integers too long for JavaScript become strings, timestamps ISO strings, dates
  `YYYY-MM-DD`, lists and structs stay arrays, maps become objects. Decimals become numbers, so very precise ones lose
  digits. Binary columns are left out with a warning.
- GeoParquet has no feature ids: pass `idColumn` for a column that holds them.
- A geometry collection becomes a feature per member. Z values are kept as heights; M values are not read.
- Only WKB geometry is read, not the GeoArrow encodings.
- ZSTD, Snappy, gzip and uncompressed files are read. Brotli and LZ4 are not.
- A read of more than 5 million rows is refused: pass `bounds` if the file has a `bbox` column.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/geoparquet-worker.js`, or
`geoparquet-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Reading an untrusted file on the page

Damaged page headers are refused before decoding, but a damaged file may still stall the decoder. Keep the default worker, and give the read a `signal`
with a timeout (`AbortSignal.timeout(60_000)`), which ends the worker.

### Reading every column of a large file

Each one is decompressed and copied into properties. Name the ones the map uses in `columns`.

## Completion

- Warnings are shown to the user.
- A file in a local grid shows where it should; check a known point.
