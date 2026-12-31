---
name: read-write-csv
description: >
  Use when a user drops a CSV or TSV file of places, points with longitude and latitude columns or a WKT column, shows
  one on the map as a binary ShapeTable, or exports features as CSV for a spreadsheet. Covers column names, delimiters,
  decimal commas, encodings, types, warnings and heights.
metadata:
  purpose: 'Read and write local CSV and TSV files with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/csv.ts'
  - 'Romainlg29/earthkit:packages/formats/src/csv-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/csv/parseCsv.ts'
  - 'Romainlg29/earthkit:packages/formats/src/csv/tokenizer.ts'
  - 'Romainlg29/earthkit:packages/formats/src/csv/wkt.ts'
  - 'Romainlg29/earthkit:packages/formats/src/csv/writeCsv.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read and write CSV

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readCsvTable` from `@earthkit/formats/csv-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readCsv` from `@earthkit/formats/csv` (works without a map) |

## Core Patterns

### Show a file on the map

```ts
import { readCsvTable } from '@earthkit/formats/csv-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = async (file: File, signal: AbortSignal) => {
  const { data, warnings } = await readCsvTable(file, { signal })

  return { source: new GeoJsonSource({ id: 'sites', data }), warnings }
}
```

A worker reads the file and builds the table, so the page stays free. Draw it with style layers of source `sites`.

### Say which columns hold what

The first row names the columns. Without options, geometries come from a `wkt`, `geometry`, `geom` or `the_geom`
column (unless its value in the first row is not WKT and there are coordinate columns), and otherwise points from `longitude`, `lon`, `lng`, `long` or `x` with `latitude`, `lat` or `y`.

```ts
import { readCsv } from '@earthkit/formats/csv'

export const readSurvey = (file: File) =>
  readCsv(file, { longitudeColumn: 'Easting WGS84', latitudeColumn: 'Northing WGS84', heightColumn: 'Altitude', idColumn: 'Code' })
```

- Coordinates are decimal degrees in WGS 84. Projected values are refused: reproject the file first.
- `geometryColumn` takes WKT or EWKT (`SRID=4326;…`): points, line strings, polygons and their multi forms, with Z.
  Measures (M) are dropped. A `GEOMETRYCOLLECTION` is refused.
- A row without coordinates keeps its properties with a null geometry, counted in one warning.
- The delimiter is comma, semicolon or tab, whichever the header uses most, or what a `sep=` first line says. With
  semicolons, `48,85` is read as 48.85 in coordinate columns only.
- A coordinate that is not a number, such as `N/A`, fails the whole read and names its line. Leave the cell empty instead.
- Cells such as `12.5` become numbers, so `1.10` becomes 1.1 and `12E3` 12000. `007`, `+5` and integers too long for
  JavaScript stay strings. Pass `parseNumbers: false` to keep every cell as text. Empty cells are `null`. An id stays a
  string unless it writes back the same as a number.
- Files are read as UTF-8. Excel often saves `windows-1252`: pass `{ encoding: 'windows-1252' }`. The export is UTF-8
  without a byte order mark, so import it in Excel as UTF-8.
- Heights are metres above the WGS 84 ellipsoid on the map. A column of heights above sea level needs a conversion.

### Export

```ts
import { writeCsv } from '@earthkit/formats/csv'
import type { Draw } from '@earthkit/draw'

export const exportDrawing = (draw: Draw) => writeCsv(draw.getFeatures(), { delimiter: ';' })
```

Points only give `longitude`, `latitude` and, when one has it, `height`; any other geometry gives a `wkt` column. `id` and
the properties follow. Objects and arrays are written as JSON and read back as text.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/csv-worker.js`, or
`csv-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Opening untrusted exports in a spreadsheet

A cell that starts with `=`, `+`, `-` or `@` may run as a formula. Check values that users or other files supplied.

### Reading objects only to show them

`readCsv` builds an object per row on the page, which the map then copies to its worker. Use `readCsvTable`.

## Completion

- The columns are found or named, and warnings are shown to the user.
- Coordinates are longitude and latitude in degrees, and heights have the intended reference.
