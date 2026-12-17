---
'@earthkit/globe': patch
---

Avoid per-frame heap allocations in `Earth.update` when the camera is at rest.
