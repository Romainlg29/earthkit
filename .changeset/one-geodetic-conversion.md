---
'@earthkit/globe': patch
'@earthkit/draw': patch
'@earthkit/controls': patch
'@earthkit/scatter': patch
'@earthkit/weather': patch
'@earthkit/physics': patch
---

One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code.
