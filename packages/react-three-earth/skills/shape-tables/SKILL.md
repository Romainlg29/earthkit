---
name: shape-tables
description: >
  Use when GeoJSON data on an earthkit map is large (tens of thousands of features, or heavy properties) and takes too
  long or too much memory to show: build a ShapeTable from a GeoJSON file in a worker or from parsed objects, pass it as the data of a GeoJsonSource (vanilla or
  React), choose its precision, hand it from your own worker, change it with updateData, and read it back.
metadata:
  purpose: 'Covers ShapeTable as GeoJsonSource data: when it pays, how to build and pass it, and its limits.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/ShapeTable.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/shapes/buildShapeTable.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/shapes/ShapeTableWorkerHost.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/GeoJsonSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/geoJsonSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/table/tableSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/table/tableClusters.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/shapes/editedTable.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/shapes/foldTable.ts'
requires:
  - map-styles
---

# Shape tables

Read `map-styles` first: a `ShapeTable` is one more kind of `data` for a `<GeoJsonSource>`.

A `ShapeTable` keeps shapes and properties in typed arrays. The worker copies the arrays in one go and cuts each tile
from them, so there is no object per feature, no tile pyramid, and only the properties the style reads are built.

## Setup

For a GeoJSON file, fetch it yourself and hand its bytes to `buildShapeTable`: a worker decodes, parses and builds, so
the page parses nothing.

```tsx
import { GeoJsonSource, Imagery, MapStyleSource } from '@earthkit/globe/react'
import { buildShapeTable, type ShapeTable } from '@earthkit/globe/vector'
import { useEffect, useState } from 'react'

const loadRoads = async (signal: AbortSignal): Promise<ShapeTable> => {
  const response = await fetch('https://example.com/roads.geojson', { signal })

  if (!response.ok) throw new Error(`roads: ${response.status}`)

  // A Blob, not `response.json()`: nothing is parsed or copied on the page
  return buildShapeTable(await response.blob(), { signal })
}

export const Roads = () => {
  const [table, setTable] = useState<ShapeTable>()

  useEffect(() => {
    const controller = new AbortController()

    loadRoads(controller.signal).then(setTable, error => {
      if (!controller.signal.aborted) console.error(error)
    })

    return () => controller.abort()
  }, [])

  if (table === undefined) return null

  return (
    <Imagery>
      <MapStyleSource url="https://example.com/style.json">
        <GeoJsonSource id="roads" data={table} />
      </MapStyleSource>
    </Imagery>
  )
}
```

Passing the file's URL as `data` needs none of this: the vector worker fetches it (through `transformRequest`) and keeps
a table by itself. Build one in the app when the app also reads the features, or fetches them its own way.

Already holding parsed objects? Pass them: from 1,000 features with up to 16 properties each on average, the worker
turns them into a table by itself. `ShapeTable.fromGeoJson(data)` builds one on the page instead (once, outside render),
to let go of the objects there or for features with more properties.

Vanilla code passes the table the same way: the `data` option of `GeoJsonSource`, or `setData(table)`.

## Core Patterns

### A URL as data

```tsx
import { GeoJsonSource } from '@earthkit/globe/react'

export const Parcels = () => <GeoJsonSource id="parcels" data="/parcels.geojson" />
```

Put it inside `<MapStyleSource>`. Nothing else changes: `source.data` and `getStyle()` still give the URL, and clusters,
filters, ids, feature-state and queries work as with objects.

- `precision` on the source (`'centimeter'` by default, or `'full'`) sets the table's; a style's `geojson` source takes
  the same key. It also applies to objects the worker turns into a table.
- Data a table cannot hold (a `GeometryCollection`, more than three numbers per position, longitudes past ±214.7° at
  `'centimeter'`) is kept as objects, with no error.
- Property values are kept as JSON holds them: a `Date` becomes its text, a key set to `undefined` is dropped.
- For URLs and large collections, queries and cluster leaves give the table's positions (within 1 cm), and
  `properties` keys in the order the features first name them. At low zooms, polygons simplified to no area are left
  out.

### Building in the worker

`buildShapeTable(source, options)` takes a `Blob`, an `ArrayBuffer`, a `Uint8Array` or a string, and gives the table
`ShapeTable.fromGeoJson` would, with the same `precision` and errors.

- The bytes stay yours: a buffer is copied to the worker (a few tens of milliseconds for 50 MB), so do not change it
  before the table resolves. `transfer: true` moves it instead, and leaves it empty. A `Blob` costs nothing either way.
- `signal` aborts the build. A parse cannot be interrupted: the worker is ended once nothing else waits for it.
- The worker starts on the first build, is shared by builds running together, and ends after a second without one,
  which gives its memory back. While building it holds the parsed file, several times the file's size.
- A worker that cannot start or load is warned about once, and tables are built on the page. A bundler that does not
  follow `new Worker(new URL(…, import.meta.url))` passes its own factory as `createWorker`; `createWorker: null`
  always builds on the page. One that loads but never answers is warned about after 10 seconds; its builds keep waiting.
- Declare that factory once, outside components: each new function starts a worker of its own.
- A worker that crashes after loading (most likely out of memory) rejects the builds waiting for it, which are not
  retried on the page. Split the file or use vector tiles, then call again: the next build starts a new worker.
- Text past about 512 MB does not fit one JavaScript string and cannot be read: split the file or use vector tiles.

### Precision

The default, `'centimeter'`, takes 8 bytes per position and is within 1 cm. `ShapeTable.fromGeoJson(data, { precision:
'full' })` takes 16 and keeps every digit.

### Let go of the objects

The memory is saved only once the app drops the parsed GeoJSON. Build the table, keep the table, and release the
collection (do not hold it in React state or a module constant).

### Read a feature back

`table.getFeature(row)` and `table.getProperty(row, name)` read from the table; `table.toGeoJson()` rebuilds the whole
collection and costs as much memory as the original.

Filters, `promoteId`, `generateId`, `hiddenFeatureIds`, feature-state and feature queries work as with GeoJSON.

### Clusters and line gradients

`cluster` (with `clusterProperties` and the cluster queries) and `lineMetrics` (for `line-gradient`) work from the
table too, with the same clusters and line progress as from GeoJSON. Clustering builds no object per point and reads
only the properties that `clusterProperties` and the style name. At the default precision, positions are the table's
(within 1 cm), so a point exactly at a cluster radius may fall on the other side.

### Changes

`source.updateData(diff)` works as on GeoJSON data, with the same order, ids and redrawn regions, and the table stays a
table: the changes are held beside it, so an edit costs what the edit and the earlier ones cost, not what the table
holds. The first edit also indexes the ids (about 10 ms for 100 000 features, on each thread).

```ts
import type { GeoJsonSource } from '@earthkit/globe/vector'

declare const parcels: GeoJsonSource

parcels.updateData({ remove: [12], update: [{ id: 7, addOrUpdateProperties: [{ key: 'class', value: 'sold' }] }] })
```

- Every row needs an id (`id`, or the `promoteId` property), as `updateData` needs on GeoJSON, unless `removeAll` is set.
- Once changed features pass an eighth of the table (or 256), the worker makes a new table of both; tiles wait for it, a
  few hundred milliseconds for 100 000 polygons. A clustered source does this on every edit, as it clusters again.
- At the default precision, changed features are rounded to 1 cm once folded into the table.
- A change the table cannot hold (a `GeometryCollection`, or a position past its range) turns the worker's copy back into
  GeoJSON objects at the next fold.
- Reading `source.data` or `getStyle()` after a change builds the whole GeoJSON, once per change.

## Common Mistakes

- **Building the table on every render.** Make it once, where the data is loaded.
- **`await response.json()` before building.** It parses on the page, the longer half of the work. Pass the `Blob`.
- **Reading `source.data` after each `updateData`.** It builds every feature as an object, the cost the table avoids.
  Keep what the app needs about its edits, or read one feature with `table.getFeature(row)` before editing.
- **Sending the table through JSON** (a saved style, a `structuredClone` of the app's state): a `ShapeTable` is not
  JSON. Keep it out of serialised state.
- **Expecting the page's copy to go away.** The source keeps the table as `data`, and the worker holds its own copy.
- **Expecting a gain on tiny data.** Under about a thousand features, a table is no faster than objects.
- **Fetching a file only to pass the objects on.** Pass the URL: the worker keeps a table, and the page parses nothing.

## Completion

The source draws, the app holds no reference to the parsed GeoJSON, and `queryRenderedFeatures` answers the properties
you expect.
