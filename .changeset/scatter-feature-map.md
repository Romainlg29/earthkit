---
'@earthkit/scatter': minor
---

Scatter inside tagged map features: `ScatterFeatureMap` and `<ScatterFeatureSource>` weigh the polygons a MapLibre filter expression picks, from a map style's source (vector tiles, PMTiles or GeoJSON, read near the camera through the map's vector tile worker) or from the app's own GeoJSON, such as trees inside `landuse=forest`. `weight` per feature (a number or a function) and `outsideWeight` (0 inside and 1 outside keeps objects out of lakes). `densityMap` takes any `ScatterDensitySampler`.
