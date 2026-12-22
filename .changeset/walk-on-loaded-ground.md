---
"@earthkit/controls": patch
"@earthkit/globe": minor
---

`FirstPersonController` no longer sinks under the ground while terrain loads: over coarse tiles it stays above them by as much as they may be wrong, and comes down as finer ones arrive. New: `terrain.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)` says how much the ground there may still move as finer tiles load.
