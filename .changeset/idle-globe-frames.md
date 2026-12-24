---
'@earthkit/globe': patch
---

Avoid per-frame heap allocations in `Earth.update` when the camera is at rest.

For subclasses of `Earth`: `lastUpdateTimestamp` is a number that starts at `NaN`, `prepareFrame` no longer takes the time, and `updateAnchors` is gone.
