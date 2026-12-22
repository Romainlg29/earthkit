---
'@earthkit/globe': patch
---

Labels and 3D buildings near the camera keep their detail in large windows: past 128 tiles, the view's tile choice left whole those under the camera too (from about 1440x900 on, 600 m above a city drew zoom 13 labels and buildings). It now splits the largest tiles on screen first, so only far ones stay whole.
