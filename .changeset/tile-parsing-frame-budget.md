---
'@earthkit/globe': patch
---

Turning or panning the camera drops fewer frames while terrain loads: parsing tiles takes a few milliseconds of a frame at most, where up to five tiles could start in one.
