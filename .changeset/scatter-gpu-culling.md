---
'@earthkit/scatter': minor
---

GPU culling: on WebGPU, `gpuCulling` (on by default) tests each object against the view and its own fade distance in one compute pass a frame, and the tiles draw only those left, with indirect draws from pooled per-variant buffers (the same draw calls, no vertices for off-screen objects). Skipped when neither the camera nor any tile changed. WebGL2, a GPU without `indirect-first-instance`, or `gpuCulling: false` keep culling by tile. `inspect().culling` says which way it runs.
