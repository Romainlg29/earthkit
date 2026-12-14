---
'@earthkit/globe': minor
---

Terrain edits: `TerrainEditSet` describes ground flattened inside a polygon, with a blend band, or raised and lowered by a
grid of height deltas, in a local east-north frame. `Terrain.setTerrainEdits` and `<Terrain edits>` move the vertices of
the loaded tiles they touch, so drawing, raycasts, `sampleElevation`, markers, terrain shading and the flat map all follow
the edited ground. `sampleEditedHeightMeters` computes the same heights without three.js, for workers and servers. New
skill: `edit-terrain`.
