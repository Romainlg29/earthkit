---
'@earthkit/water': patch
---

The sea no longer shows its wave tiles as a grid from above: each cascade but the smallest is read twice, as itself
and as a copy `WAVE_TILE_VARIATION_SCALE` times larger and shifted, mixed by a slow noise (`tileVariationWeights`), so no
two tiles look alike. The wave height stays the sea state's; where the copy shows, its slopes are a little gentler and
the roughness takes the rest. The wave mesh, probes and caustics read the same mixed sea.
