---
'@earthkit/globe': patch
---

`GeoJsonSource` takes a `ShapeTable` as `data`: the worker cuts its tiles straight from the table, without building a GeoJSON
object per feature.
