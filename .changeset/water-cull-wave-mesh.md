---
'@earthkit/water': minor
---

The wave mesh draws only the blocks of its rings that can be in the camera's view, about a third fewer triangles. Breaking: `WaveMesh.mesh.material` is now a one-element array; read the material from `WaveMesh.material` instead.
