---
'@earthkit/globe': patch
---

Map style tiles reach the GPU without main-thread work on their vertices: shape and draped text positions are used as the worker sends them (two components, read as vec3 with z = 0 by the shader) instead of being padded to three on the main thread, and tile meshes carry their bounds instead of three computing them from every vertex to sort them. With dense data (100,000 points), a batch of tiles took 80 to 230 ms on the main thread for this.
