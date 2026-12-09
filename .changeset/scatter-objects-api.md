---
'@earthkit/scatter': minor
---

Reading objects back and a foliage preset: `scatter.objectsWithin(center, radiusMeters, limit?)` returns the placed objects near a world point, nearest first, with variant and scale; `onTilePlaced` and `onTileRemoved` tell when a tile's objects are placed or go; `scatterRandom(salt?)` is a per-object number from 0 to 1 for materials (0.5 in impostor bakes); `createFoliageMaterial` makes a matte leaf material with per-object colour variation and a darker base. New skill `scatter-objects`.
