---
'@earthkit/globe': minor
'@earthkit/controls': minor
---

`<Tileset url>` (vanilla `Tileset`, `earth.addTileset`) draws a 3D Tiles tileset (1.0 and 1.1, implicit tiling included): photogrammetry, buildings, point clouds and Gaussian splats, lit and hazed by the atmosphere, on the globe and the flat map. It counts as ground: the camera stays above it, and the pointer, drawing, measuring, anchors and the cameras of `@earthkit/controls` meet it as they meet the terrain (`earth.sampleGroundElevation`). `earth.pickTileset(screen)` reads the feature under a point with its properties. Cesium ion and other sign-ins go through `createPlugins`, and `inspect().tilesets` reports what loaded.
