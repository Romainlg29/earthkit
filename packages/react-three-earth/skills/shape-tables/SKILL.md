---
name: shape-tables
description: >
  Use when GeoJSON data on an earthkit map is large (tens of thousands of features, or heavy properties) and takes too
  long or too much memory to show: build a ShapeTable from it, pass it as the data of a GeoJsonSource (vanilla or
  React), choose its precision, hand it from your own worker, and know what still turns it back into GeoJSON.
metadata:
  purpose: 'Covers ShapeTable as GeoJsonSource data: when it pays, how to build and pass it, and its limits.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/ShapeTable.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/GeoJsonSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/geoJsonSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/table/tableSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/table/tableClusters.ts'
requires:
  - map-styles
---

# Shape tables

Read `map-styles` first: a `ShapeTable` is one more kind of `data` for a `<GeoJsonSource>`.

A `ShapeTable` keeps shapes and properties in typed arrays. The worker copies the arrays in one go and cuts each tile
from them, so there is no object per feature, no tile pyramid, and only the properties the style reads are built.

## Setup

```tsx
import { GeoJsonSource, Imagery, MapStyleSource } from '@earthkit/globe/react'
import { ShapeTable } from '@earthkit/globe/vector'
import type { FeatureCollection } from 'geojson'

declare const roads: FeatureCollection

// Once, outside render: building reads the whole collection
const table = ShapeTable.fromGeoJson(roads)

export const Roads = () => (
  <Imagery>
    <MapStyleSource url="https://example.com/style.json">
      <GeoJsonSource id="roads" data={table} />
    </MapStyleSource>
  </Imagery>
)
```

Vanilla code passes the table the same way: the `data` option of `GeoJsonSource`, or `setData(table)`.

## Core Patterns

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

## Common Mistakes

- **Building the table on every render.** Make it once, where the data is loaded.
- **`updateData` on a large table.** It turns the table back into GeoJSON objects in the worker: it works, but the gain
  is lost, and the source holds GeoJSON from then on.
- **Sending the table through JSON** (a saved style, a `structuredClone` of the app's state): a `ShapeTable` is not
  JSON. Keep it out of serialised state.
- **Expecting the page's copy to go away.** The source keeps the table as `data`, and the worker holds its own copy.
- **Expecting a gain on tiny data.** A few hundred features load as fast as objects.

## Completion

The source draws, the app holds no reference to the parsed GeoJSON, and `queryRenderedFeatures` answers the properties
you expect.
