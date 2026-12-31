---
name: read-flatgeobuf
description: >
  Use when a user drops a FlatGeobuf (.fgb) file, or an app shows a large vector dataset from one as a binary ShapeTable
  or reads its features. Covers column choice, ids, coordinate systems, geometry collections and warnings.
metadata:
  purpose: 'Read local FlatGeobuf files with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/flatgeobuf.ts'
  - 'Romainlg29/earthkit:packages/formats/src/flatgeobuf-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/fgb/parseFlatGeobuf.ts'
  - 'Romainlg29/earthkit:packages/formats/src/fgb/geometry.ts'
  - 'Romainlg29/earthkit:packages/formats/src/fgb/properties.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read FlatGeobuf

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readFlatGeobufTable` from `@earthkit/formats/flatgeobuf-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readFlatGeobuf` from `@earthkit/formats/flatgeobuf` (works without a map) |

## Core Patterns

### Show a file on the map

```ts
import { readFlatGeobufTable } from '@earthkit/formats/flatgeobuf-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const showFile = async (file: File, signal: AbortSignal) => {
  const { data, warnings } = await readFlatGeobufTable(file, { columns: ['name'], signal })

  return { source: new GeoJsonSource({ id: 'parcels', data }), warnings }
}
```

The file is read as a stream in a worker. `columns` keeps only what the map styles, which saves memory on wide files.

### What becomes what

- Columns become properties. Integers too long for JavaScript stay strings, JSON columns are parsed, dates stay strings.
  Binary columns are left out with a warning. A feature has no property for a column it holds no value in.
- FlatGeobuf has no feature ids: pass `idColumn` for a column that holds them.
- A geometry collection becomes a feature per member. Curved geometries are left out with a warning. M values are not read.
- Only WGS 84 (EPSG:4326) files are read. Reproject others first:
  `ogr2ogr -f FlatGeobuf -t_srs EPSG:4326 out.fgb in.fgb`.
- Heights are kept as they are. Heights above sea level need a conversion to the ellipsoid's.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/flatgeobuf-worker.js`, or
`flatgeobuf-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Giving it a URL

The readers take a `Blob`. A remote file is downloaded by the app; the spatial index is not used to read only an area yet.

## Completion

- Warnings are shown to the user.
- The columns the map needs are there, and heights have the intended reference.
