---
'@earthkit/globe': patch
'@earthkit/draw': patch
---

Per-frame paths no longer allocate: the imagery compositor's frame tasks and `prioritize`, label placement (its collision grid, sort, fades and distances), the camera's unplaced check, and the draw hit test's own work (the app's `project` callback still allocates per vertex).
