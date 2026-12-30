---
'@earthkit/globe': patch
---

New `ShapeTable` in `@earthkit/globe/vector`: GeoJSON shapes and properties as compact typed arrays that move to a
worker without a copy. Coordinates are kept to about 1 cm by default, or exactly with `precision: 'full'`.
