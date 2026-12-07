---
'@earthkit/globe': patch
---

Fix `fitBounds` and `cameraForBounds` copying a camera's child objects into their scratch camera on every call, which grew it without end for a camera that has children.
