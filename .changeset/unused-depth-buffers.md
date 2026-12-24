---
'@earthkit/globe': patch
'@earthkit/clouds': patch
'@earthkit/postprocessing': patch
'@earthkit/weather': patch
---

Full-screen passes (FXAA, clouds, `Bloom`, `LensDroplets`) no longer allocate, clear and store a depth buffer nothing reads.
