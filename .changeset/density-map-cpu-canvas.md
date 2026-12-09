---
'@earthkit/scatter': minor
---

`ScatterDensityMap` reads a map's pixels from a canvas kept on the CPU (`willReadFrequently`), so loading a map no longer reads it back from the GPU in the frame: about 2 s less main-thread work for a map on a software renderer, a frame's stall on a GPU.
