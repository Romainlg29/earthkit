---
'@earthkit/globe': patch
---

`NavigationControl` follows a turn or a tilt from the view on the ellipsoid, without casting a ray at the terrain each frame, and reads the exact view when the camera stops.
