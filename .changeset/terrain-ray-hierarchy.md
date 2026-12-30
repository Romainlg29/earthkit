---
'@earthkit/globe': patch
---

Terrain raycasts (the view's centre, `unproject`, `queryTerrainElevation`, the scale bar) no longer test every triangle of each tile the ray crosses: a tile met by a second ray gets a bounding volume hierarchy over its triangles, built again when terrain edits move its heights, and rays walk it nearest first. They find the same hit, to the last bit, in a few microseconds where a 5,000-triangle tile took over 100.
