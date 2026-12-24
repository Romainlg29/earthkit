---
'@earthkit/globe': patch
---

Less garbage per frame: writing a matrix or a shader uniform no longer boxes its numbers on WebGPU. Raster layers and the terrain's imagery layers made V8 store every three.js matrix and uniform array on the page with boxed numbers.
