---
'@earthkit/scatter': patch
---

Refactor for the strict lint rules; placement output is unchanged. Changed public signatures:

- `startLevelForRegion(region, spacingMeters, maximumCount)`: the region is one `ScatterRegion` tuple (west, south, east, north in radians) in place of four numbers.
- `regionCandidates(region, spacingMeters, level, seed)`: the region is one `ScatterRegion` tuple.
- `patchWeight(longitudeRadians, latitudeRadians, patches)`: `coverage`, `patchSizeMeters` and `seed` move into a `ScatterPatches` object.
- `zoomForRegion(region, zoom, minimumZoom)`: the region is one `ScatterRegion` tuple.
- `fillPolygon(grid, polygon)`: takes a `ScatterFillGrid` (`weights`, `size`, `westDegrees`, `southDegrees`, `eastDegrees`, `northDegrees`, optional `properties`) and a `ScatterFillPolygon` (`rings`, `weight`, optional `values`).
- New exported types: `ScatterRegion`, `ScatterPatches` (`@earthkit/scatter/placement`), `ScatterFillGrid`, `ScatterFillPolygon` (and `ScatterRegion`) from `@earthkit/scatter`.
