---
'@earthkit/scatter': patch
---

Scatter does less work on the main thread: tiles of a surface are no longer copied into an array every frame, disposing a tile builds its shared-attribute set once, and density maps hoist their per-pixel constants and visit each polygon vertex's row once.
