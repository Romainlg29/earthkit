---
'@earthkit/globe': minor
'@earthkit/clouds': patch
---

New shared shader helpers for render passes, the same ones the atmosphere, the translucent pass and `@earthkit/clouds` now use: `createScreenCameraNodes(camera)` (the scene camera's matrices and clip planes as uniforms), `screenViewDirection` and `viewToWorldDirection` (the ray through a pixel), `viewZFromDepth` (the depth buffer read in the renderer's depth mode, the counterpart of `depthFromViewZ`), `interleavedGradientNoise` and `henyeyGreenstein`. Rendering is unchanged.
