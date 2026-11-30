---
'@earthkit/scatter': minor
---

Scatter from the app's data: `<ScatterDensitySource>` inside `<Scatter>` (or `new ScatterDensityMap(options)` as `densityMap` / `scatter.setDensityMap`) weighs where objects stand, in place of the procedural patches, from one plate carrée image over `bounds` or raster XYZ tiles (`tiles: { url, zoom, minimumZoom }`), by a channel (`channel`, `lowValue`, `highValue`) or by land cover class colours (`colors`, `colorTolerance`). Each terrain tile reads it once before it is placed; slope, elevation and thinning still apply.
