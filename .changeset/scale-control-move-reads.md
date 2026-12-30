---
'@earthkit/globe': patch
---

`ScaleControl` reads the ground at most ten times a second while the camera moves, and always once it stops: each read cast a ray at the terrain, up to 1.6 ms a frame.
