---
'@earthkit/globe': minor
'@earthkit/water': patch
---

The terrain under the sea's wave mesh is no longer shaded: the mesh draws first, and a terrain shading's `mask` ends the shader where it discards. New in `@earthkit/globe/nodes`: `endDiscardedFragments`, which does the same for a mask of your own (WebGPU runs a discarded fragment to the end otherwise).
