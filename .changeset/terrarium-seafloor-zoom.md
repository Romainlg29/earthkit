---
'@earthkit/globe': minor
'@earthkit/water': patch
---

`RasterDemSource` takes `seafloorMaximumZoom`: with `flattenBelowSeaLevel`, a tile deeper than that zoom keeps the seafloor of its ancestor there in `terrainElevationMeters` wherever it holds only sea level. Terrarium on AWS stops holding the seafloor past zoom 10 near most coasts, so `seafloorMaximumZoom={10}` keeps `@earthkit/water`'s shallows from turning to deep water as the camera comes close. The water skill says so.
