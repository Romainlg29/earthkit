---
'@earthkit/globe': minor
---

`MapStyleSource.querySourceFeatures` reads any place: with `bounds` (and an optional `zoom`), it reads the source's tiles there, fetching those not loaded, rather than only the tiles drawn now, so any place of a vector, PMTiles or GeoJSON source can be queried, for data such as forests to scatter trees in. A tile that fails to load no longer fails the whole query. `createFeatureFilter` compiles a MapLibre filter expression into a test for the app's own GeoJSON features.
