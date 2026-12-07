---
'@earthkit/postprocessing': patch
---

`Bloom` and `Vignette` at a strength of 0 now register no render pass, so they cost nothing while they change nothing (`Bloom` no longer allocates its half-float target and blur levels for zero glow).
