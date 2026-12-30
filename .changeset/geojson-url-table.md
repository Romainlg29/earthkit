---
'@earthkit/globe': patch
---

A `geojson` source given a URL keeps its data in the vector worker as a `ShapeTable`: much less memory, and faster to
load, with no change in apps. Positions are within 1 cm; the new `precision: 'full'` option keeps every digit. In query
results and cluster leaves, `properties` keys follow the order the file's features first name them, and at low zooms,
polygons simplified to no area are left out. Data a table cannot hold stays GeoJSON objects.
