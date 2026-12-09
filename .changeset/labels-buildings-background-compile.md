---
'@earthkit/globe': patch
---

A map style's labels and 3D buildings compile their shaders in the background the first time they draw: adding a style, or a style's first symbol or fill-extrusion layer, at runtime no longer stalls a frame while the driver compiles them (they show a few frames later, and `load` and `idle` wait for them). Once they have been drawn, a new shader (buildings turning translucent, a symbol effect, a change of lights) compiles at once, as before, so what is on screen never blinks out.
