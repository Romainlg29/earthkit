---
'@earthkit/globe': patch
---

Fewer heap allocations in `Earth.update` when the camera is at rest: a bare `Earth` given `deltaSeconds` makes none of its own.

For subclasses of `Earth`: `lastUpdateTimestamp` is a number that starts at `NaN`, `prepareFrame` no longer takes the time, the camera's limits are applied in `applyCameraLimits`, and `updateAnchors` is gone.
