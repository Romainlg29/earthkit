---
'@earthkit/scatter': patch
---

Fixed objects placed on a `surface` with overlapping triangles (or `topmost` meshes) sometimes standing a little off the surface, where a triangle that just missed the point overwrote the weights of the one found. Placement also does less repeated trigonometry per candidate.
