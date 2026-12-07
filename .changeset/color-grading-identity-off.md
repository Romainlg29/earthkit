---
'@earthkit/postprocessing': patch
---

`ColorGrading` drops its render pass at a brightness, contrast and saturation of 1 (the picture as it is, its defaults), as `Bloom` and `Vignette` do at a strength of 0.
