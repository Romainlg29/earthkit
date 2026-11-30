---
'@earthkit/globe': minor
---

`MapStyleSource.querySourceFeatures` reads any place: with `bounds` (and an optional `zoom`), it reads the source's tiles there, fetching those not loaded, rather than only the tiles drawn now, so a source no layer draws (GeoJSON, PMTiles, vector tiles) can be queried for data such as forests to scatter trees in. `createFeatureFilter` compiles a MapLibre filter expression into a test for the app's own GeoJSON features.
