---
'@earthkit/globe': patch
'@earthkit/water': patch
---

The sea rests while no water is in view: `Terrain.waterInView` says whether a tile on screen may show water, and `Water` runs no wave simulation and asks for no frame while none does. `Water.pausesOutOfView = false` keeps the waves going, for a mesh of your own that samples `waveSurface`.
