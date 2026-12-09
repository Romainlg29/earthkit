---
'@earthkit/scatter': minor
---

Impostors: the last of `levelsOfDetail` can be `impostor: true` (or bake options, or a shared `ScatterImpostor`), drawing each far object as one camera-facing quad from views baked from every direction above the ground (hemi-octahedral, 8 × 8 views of 128 px by default), the four nearest blended and reprojected, lit from baked normals, in each object's own frame. The bake compiles in the background; the level before stands in until it is done (`inspect().impostorsBaking`).
