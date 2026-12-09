---
'@earthkit/globe': minor
---

The first fill, line, text, raster or heatmap layer of a map style (or one whose shader changed) no longer stalls a frame
while its shader compiles: the style's regions compile their shaders in the background and are drawn once they are ready,
keeping what they showed meanwhile. `ImageryCompositor` lets a custom composition wait for that with `COMPOSITION_DEFERRED`.
