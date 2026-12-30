---
'@earthkit/globe': patch
---

A `GeoJsonSource` over a `ShapeTable` now clusters its points (`cluster`) and draws line gradients (`lineMetrics`)
straight from the table, without turning it back into GeoJSON, in less time and memory. Tiles over very long outlines
are also cut faster.
