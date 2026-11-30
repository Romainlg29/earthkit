---
'@earthkit/water': patch
---

The wave mesh's depth cache scrolls with the mesh like a clipmap: when the camera travels, only the strips the move uncovers are drawn from above (about 2 % of the map for a move along one axis) instead of the whole map at every snap. `WaveDepthCache`'s textures (`ground`, `shore`, the new `seafloor`) now wrap around the plane, read through `sample`, `sampleShore` and `sampleSeafloor`; `bathymetryTarget` gives way to `seafloor`.
