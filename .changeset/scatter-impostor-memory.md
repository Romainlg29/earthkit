---
'@earthkit/scatter': patch
---

A `ScatterImpostor` takes 11 MB instead of 25 MB at the defaults: its colour atlas is 8-bit sRGB instead of half float, and its bake's depth buffers go once it is baked.
