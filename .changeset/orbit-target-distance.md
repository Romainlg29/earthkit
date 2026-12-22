---
'@earthkit/controls': patch
---

`OrbitTargetController.distanceMeters` can be set at run time: it was overwritten by the camera's current distance on the next frame.
