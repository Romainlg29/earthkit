---
name: read-shapefile
description: >
  Use when a user drops a shapefile (.zip, or .shp with .dbf and .prj), or an app shows one on the map as a binary
  ShapeTable or reads its features. Covers map grids with proj4, encodings, layers, column choice and warnings.
metadata:
  purpose: 'Read local shapefiles with @earthkit/formats.'
  type: framework
  framework: 'react'
  library: '@earthkit/formats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/formats/src/shapefile.ts'
  - 'Romainlg29/earthkit:packages/formats/src/shapefile-table.ts'
  - 'Romainlg29/earthkit:packages/formats/src/shp/parseShapefile.ts'
  - 'Romainlg29/earthkit:packages/formats/src/shp/dbf.ts'
  - 'Romainlg29/earthkit:packages/formats/src/crs/coordinateSystem.ts'
requires:
  - '@earthkit/globe#map-styles'
  - '@earthkit/globe#shape-tables'
---

# Read shapefiles

## Setup

```sh
pnpm add -E @earthkit/formats
```

| The app | Use |
| --- | --- |
| shows the file on the map | `readShapefileTable` from `@earthkit/formats/shapefile-table` (needs `@earthkit/globe`) |
| edits, measures or converts its features | `readShapefile` from `@earthkit/formats/shapefile` (works without a map) |

## Core Patterns

### Accept what users have

A shapefile is several files. Take a `.zip`, or let the user choose the files together:

```tsx
import { readShapefileTable } from '@earthkit/formats/shapefile-table'

export const Picker = () => (
  <input
    type="file"
    multiple
    accept=".zip,.shp,.shx,.dbf,.prj,.cpg"
    onChange={async event => {
      const { data, warnings } = await readShapefileTable(Array.from(event.target.files!))

      console.log(data.length, warnings)
    }}
  />
)
```

A zip may hold several shapefiles: all are read and listed in `layers`. Pass `layer` to read one.

### Files in a map grid

Longitude and latitude (on WGS 84, NAD83, ETRS89, RGF93, GDA, NZGD2000, SIRGAS, JGD and China 2000) and Web
Mercator are built in. Other grids,
UTM included, need a converter. proj4 reads the `.prj` text:

```ts no-check
import proj4 from 'proj4'
import { readShapefile } from '@earthkit/formats/shapefile'

export const readAnyGrid = (files: File[]) => readShapefile(files, { projection: ({ definition }) => proj4(definition!) })
```

A function is only called for systems that are not built in. A converter object, such as `proj4('EPSG:27700')`, applies
to every file, which is how to read a file with no `.prj`. A `.prj` seldom says how its datum relates to WGS 84, so
proj4 can be off by up to a few hundred meters for old datums (British, Dutch or Swiss grids): pass a definition with
`+towgs84` or a grid for those.

### What becomes what

- Attributes become properties: numbers, booleans, dates as `YYYY-MM-DD`. Blank values are null. Integers too long for
  JavaScript stay strings. Memo values are left out with a warning.
- The text encoding comes from `.cpg` or the `.dbf` header; pass `encoding` when both are missing or wrong.
- Shapefiles have no feature ids: pass `idColumn` for an attribute that holds them.
- Polygons with several outer rings become a `MultiPolygon`. Z values are kept as heights; M values are not read.
- Heights are kept in the file's unit: convert feet to meters yourself.
- A file of more than 5 million shapes is refused.
- Rows marked as deleted are skipped. 3D patches (MultiPatch) are left out with a warning.

### Cancel or change the worker

Pass `signal` to stop a read, `createWorker` for another bundler (emit `@earthkit/formats/shapefile-worker.js`, or
`shapefile-table-worker.js`, with its imports), or `createWorker: null` to read on the page.

## Common Mistakes

### Choosing only the `.shp`

It holds geometry alone: without the `.dbf` there are no attributes, and without the `.prj` the coordinates are taken
as longitude and latitude, and coordinates outside those ranges are an error.

## Completion

- Warnings are shown to the user.
- A file in a local grid shows where it should; check a known point.
