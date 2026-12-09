---
'@earthkit/globe': patch
---

A large GeoJSON source (more than 4096 features, in a style, `addSource`, `<GeoJsonSource>` or `setGeoJsonSourceData`) no
longer holds the main thread while it is handed to the vector tile worker: its features are sent in pieces, a few
milliseconds per task, instead of one structured clone (about 90 ms for 100 000 points).
