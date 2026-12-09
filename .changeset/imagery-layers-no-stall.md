---
'@earthkit/globe': minor
---

Adding or removing an imagery layer (or a draped layer) once the terrain is on screen no longer compiles the ground's shader in the middle of a frame. The terrain's tiles share one shader built for a layer count: a layer past it compiles in the background, as a terrain shading change does, and the new layer shows once its shader is ready; a layer taken away leaves its slot empty, skipped by the shader at no measurable cost, so nothing compiles. Tiles loaded afterwards take the same shader instead of one of their own.
