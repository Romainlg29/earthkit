---
'@earthkit/scatter': minor
---

New package `@earthkit/scatter`: the app's object (any `BufferGeometry`) scattered over the terrain as a plugin (`new Scatter({ geometry })`, `<Scatter>` from `@earthkit/scatter/react`). No data needed: placement follows procedural patches, slope and elevation, from presets of rules (`forest`, `woodland`, `boulders`); the package ships no objects. Objects are hashed from a seeded grid over the globe, so a place keeps the same ones at every zoom; each terrain tile places its own in a worker and draws them in one instanced call, culled with the tile, thinned with distance (`fullDensityDistanceMeters`, `maximumDistanceMeters`, `thinningCompensation`), and following the terrain's exaggeration.
