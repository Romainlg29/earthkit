---
'@earthkit/scatter': patch
---

The far-object impostors take the atmosphere's light per pixel: their own varyings leave too few interpolants for the per-vertex light, whose pipelines failed to compile on WebGPU.
