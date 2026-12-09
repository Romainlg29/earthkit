---
'@earthkit/globe': patch
---

A map style's labels and 3D buildings compile their shaders in the background the first time they draw: adding a style, a symbol layer, a symbol effect or a fill-extrusion layer at runtime no longer stalls a frame while the driver compiles them (they show a few frames later). A later change of their shader compiles at once, as before, so what is on screen never blinks out.
