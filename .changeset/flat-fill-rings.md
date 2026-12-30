---
'@earthkit/globe': patch
---

Fills of GeoJSON and `ShapeTable` sources are tessellated from flat arrays, without an object per point: tiles build faster and leave less for the garbage collector.
