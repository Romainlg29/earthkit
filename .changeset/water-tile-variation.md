---
'@earthkit/water': patch
---

The sea no longer shows its wave tiles as a grid from above: each cascade is read twice, as itself and as a copy
`WAVE_TILE_VARIATION_SCALE` times larger and shifted, mixed by a slow noise (`tileVariationWeights`), so no two tiles
look alike while the slope variance, the foam's share and the glint stay the same. The wave mesh, probes and caustics
read the same mixed sea.
