---
'@earthkit/globe': patch
---

Terrain tiles and 3D Tiles no longer stutter the first time they swap level of detail: the shader they fade with compiles in the background once the first tiles are on screen, instead of in the frame of the swap. Until it is ready, and after a change of terrain shading or imagery layer count compiles it again, tiles swap without a fade. `load` and `idle` do not wait for it. A textured tileset whose `material` callback adds nodes still compiles its fading shader in the first swap.
