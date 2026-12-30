---
'@earthkit/globe': patch
---

GeoJSON objects given to a `geojson` source draw sooner and take less memory in the vector worker from 1,000 features
with up to 16 properties each on average: the worker turns them into a `ShapeTable`, as it does a URL's data. Positions
in query results are then within 1 cm; the source's `precision: 'full'` keeps every digit. `source.data` stays the
objects the app passed.
