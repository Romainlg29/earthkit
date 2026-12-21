---
'@earthkit/globe': patch
---

A terrain that reads `terrainWaterMask` (a sea) no longer compiles its shader twice, once for tiles with a water mask and once for tiles without: the texture that stands in for a missing mask has the masks' format and filters.
